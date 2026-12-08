'use strict'

/**
 * The house agent as a service Glassy already knows how to reach: the same small HTTP surface as a
 * Hermes gateway, so it connects on the Agents page as a Hermes-type connection with no change to
 * the app.
 *
 *   GET  /health                 is it up, which model, can it reach Glassy
 *   POST /v1/chat/completions    one request; X-Hermes-Session-Key continues a session
 *   GET  /v1/responses           the sessions you can come back to
 *
 * Every call needs the bearer token set in HOUSE_AGENT_TOKEN (the connection's token in Glassy).
 * A request may carry a member's pass in X-Glassy-Asker; it is passed through to Glassy unchanged.
 */

const http = require('http')
const crypto = require('crypto')
const { createGlassyClient } = require('./mcp')
const { createModel } = require('./model')
const { toModelTools, runTask } = require('./agent')
const { createSessionStore } = require('./sessions')

const VERSION = require('../package.json').version
const MAX_BODY = 256 * 1024

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', c => {
      size += c.length
      if (size > MAX_BODY) { reject(new Error('too large')); req.destroy() } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sameToken(a, b) {
  const x = Buffer.from(String(a || ''))
  const y = Buffer.from(String(b || ''))
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y)
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

function createApp(cfg, deps = {}) {
  const glassy = deps.glassy || createGlassyClient({ url: cfg.glassyMcpUrl, key: cfg.glassyKey })
  const model = deps.model || createModel({ provider: cfg.provider, model: cfg.model, baseUrl: cfg.baseUrl, apiKey: cfg.apiKey })
  const sessions = deps.sessions || createSessionStore({ file: cfg.sessionsFile })
  let toolsCache = null
  const busy = new Map() // one request at a time per session

  async function tools() {
    if (!toolsCache) toolsCache = toModelTools(await glassy.listTools(), cfg.tools)
    return toolsCache
  }

  async function handleTask(req, res) {
    let body
    try { body = JSON.parse(await readBody(req) || '{}') } catch { return send(res, 400, { error: 'The request was not JSON.' }) }
    const msgs = Array.isArray(body.messages) ? body.messages : []
    const last = [...msgs].reverse().find(m => m.role === 'user')
    const task = typeof last?.content === 'string' ? last.content.trim() : ''
    if (!task) return send(res, 400, { error: 'There was no request in the message.' })
    const key = String(req.headers['x-hermes-session-key'] || `house_${Date.now()}`).slice(0, 120)
    const asker = req.headers['x-glassy-asker'] ? String(req.headers['x-glassy-asker']) : null
    if (busy.get(key)) return send(res, 409, { error: 'This session is still working on the last request.' })
    busy.set(key, true)
    try {
      const out = await runTask({
        task,
        history: sessions.history(key),
        tools: await tools(),
        model,
        callTool: (name, args) => glassy.callTool(name, args, { asker }),
        prompt: { name: cfg.displayName },
        maxSteps: cfg.maxSteps,
      })
      sessions.record(key, task, out.reply)
      // Opt-in, for whoever runs it: which tools ran and whether they worked. Never the arguments or
      // the reply, which are a member's words.
      if (cfg.logSteps) console.log(`[house-agent] steps: ${out.steps.map(x => `${x.tool}:${x.ok ? 'ok' : `failed${x.code ? `(${x.code})` : ''}`}`).join(' ') || 'none'}${out.stoppedEarly ? ' (stopped early)' : ''}`)
      send(res, 200, {
        id: `chatcmpl_${crypto.randomUUID()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: cfg.model,
        choices: [{ index: 0, message: { role: 'assistant', content: out.reply }, finish_reason: 'stop' }],
        house_agent: { steps: out.steps, stopped_early: out.stoppedEarly },
      }, { 'X-Hermes-Session-Id': key })
    } catch (err) {
      const status = err.status === 401 ? 401 : 502
      send(res, status, { error: status === 401 ? err.message : `The house agent could not finish: ${err.message}` })
    } finally {
      busy.delete(key)
    }
  }

  return async function app(req, res) {
    const url = new URL(req.url, 'http://local')
    if (!sameToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), cfg.token)) {
      return send(res, 401, { error: 'This house agent needs its token.' })
    }
    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        return send(res, 200, { status: 'ok', version: VERSION, provider: cfg.provider, model: cfg.model, glassy: await glassy.ping(), api_server_enabled: true })
      }
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') return await handleTask(req, res)
      if (req.method === 'GET' && url.pathname === '/v1/responses') return send(res, 200, { data: sessions.list() })
      return send(res, 404, { error: 'Not here.' })
    } catch (err) {
      return send(res, 500, { error: err.message })
    }
  }
}

function configFromEnv(env = process.env) {
  const cfg = {
    port: Number(env.HOUSE_AGENT_PORT || 8650),
    token: env.HOUSE_AGENT_TOKEN,
    glassyMcpUrl: env.GLASSY_MCP_URL,
    glassyKey: env.GLASSY_AGENT_KEY,
    provider: env.HOUSE_AGENT_PROVIDER || 'ollama',
    model: env.HOUSE_AGENT_MODEL,
    // The group's own model address and key. OLLAMA_BASE_URL still works for Ollama.
    baseUrl: env.HOUSE_AGENT_BASE_URL || env.OLLAMA_BASE_URL || null,
    apiKey: env.HOUSE_AGENT_API_KEY || null,
    displayName: env.HOUSE_AGENT_NAME || 'House agent',
    logSteps: env.HOUSE_AGENT_LOG_STEPS === 'true',
    maxSteps: Number(env.HOUSE_AGENT_MAX_STEPS || 8),
    sessionsFile: env.HOUSE_AGENT_DATA ? `${env.HOUSE_AGENT_DATA.replace(/\/$/, '')}/sessions.json` : null,
  }
  const missing = ['token', 'glassyMcpUrl', 'glassyKey', 'model'].filter(k => !cfg[k])
  if (missing.length) throw new Error(`Missing settings: ${missing.join(', ')}. See README.md.`)
  return cfg
}

if (require.main === module) {
  const cfg = configFromEnv()
  http.createServer(createApp(cfg)).listen(cfg.port, () => {
    console.log(`[house-agent] ${VERSION} on :${cfg.port}, model ${cfg.model}`)
  })
}

module.exports = { createApp, configFromEnv }
