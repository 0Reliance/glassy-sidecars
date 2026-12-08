'use strict'

/**
 * A small client for Glassy's MCP endpoint (stateless Streamable HTTP: every call is one POST).
 *
 * The house agent signs in with its own named key, so everything it writes carries its own name.
 * When a member asked for the work, the request carries that member's pass (X-Glassy-Asker): Glassy
 * then runs the call with the member's rights only (Glassy migration 0174).
 */

let nextId = 1

/** Read a JSON-RPC reply that came back either as JSON or as a server-sent event stream. */
async function readReply(res) {
  const type = res.headers.get('content-type') || ''
  const text = await res.text()
  if (type.includes('text/event-stream')) {
    const datas = text.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).filter(Boolean)
    for (let i = datas.length - 1; i >= 0; i--) {
      try {
        const msg = JSON.parse(datas[i])
        if (msg.result !== undefined || msg.error) return msg
      } catch { /* not JSON, keep looking */ }
    }
    throw new Error('Glassy answered with an event stream that had no result in it')
  }
  return JSON.parse(text)
}

function createGlassyClient({ url, key, fetchImpl = fetch, timeoutMs = 60000 }) {
  if (!url || !key) throw new Error('The house agent needs GLASSY_MCP_URL and GLASSY_AGENT_KEY')

  async function rpc(method, params, { asker } = {}) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${key}`,
    }
    if (asker) headers['X-Glassy-Asker'] = asker
    const res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (res.status === 401) {
      const body = await res.json().catch(() => ({}))
      const err = new Error(body.error || 'Glassy refused the agent key or the pass')
      err.status = 401
      throw err
    }
    if (!res.ok) throw new Error(`Glassy answered ${res.status}`)
    const msg = await readReply(res)
    if (msg.error) throw new Error(msg.error.message || 'Glassy returned an error')
    return msg.result
  }

  return {
    async listTools() {
      const r = await rpc('tools/list', {})
      return r.tools || []
    },
    /** Call a tool. Returns { text, isError }: what the agent reads back. */
    async callTool(name, args, opts) {
      const r = await rpc('tools/call', { name, arguments: args || {} }, opts)
      const text = (r.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n')
      return { text: text || JSON.stringify(r.structuredContent || {}), isError: !!r.isError }
    },
    async ping() {
      try { await rpc('tools/list', {}); return true } catch { return false }
    },
  }
}

module.exports = { createGlassyClient, readReply }
