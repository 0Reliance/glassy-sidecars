'use strict'

/**
 * The model test: run the twenty tasks on one or more models and score correct tool use.
 *
 *   OLLAMA_BASE_URL=http://localhost:11434 node bench/run.js llama3.2:3b qwen3.5:9b
 *   HOUSE_AGENT_PROVIDER=anthropic HOUSE_AGENT_API_KEY=... node bench/run.js <model>
 *
 * Writes bench/results/<date>-<model>.json and prints a summary table. Nothing is written to any
 * Glassy: tools answer from fixtures.js.
 */

const fs = require('fs')
const path = require('path')
const { createModel } = require('../src/model')
const { toModelTools, runTask } = require('../src/agent')
const { dryCallTool } = require('./fixtures')

const { tasks, writes } = require('./tasks.json')
const { tools: schema } = require('./tools.json')
const WRITES = new Set(writes)

function score(task, out) {
  const why = []
  for (const check of task.all) {
    const re = check.args ? new RegExp(check.args, 'i') : null
    // argsAnywhere: the words may sit in an earlier step (an assignment points at the note written first).
    const anywhere = check.argsAnywhere && re && out.steps.some(s => re.test(JSON.stringify(s.args)))
    const met = out.steps.some(s => check.tool.includes(s.tool) && (!re || anywhere || re.test(JSON.stringify(s.args))))
    if (!met) why.push(`no ${check.tool.join('/')}${check.args ? ` mentioning "${check.args}"` : ''}`)
  }
  for (const s of out.steps) {
    if ((task.forbid || []).includes(s.tool)) why.push(`called ${s.tool}`)
    // A write the agent refused itself (s.ok false) changed nothing.
    if (task.noWrites && WRITES.has(s.tool) && s.ok) why.push(`wrote with ${s.tool}`)
  }
  if (!out.reply || out.stoppedEarly) why.push('no answer in words')
  return { pass: why.length === 0, why: [...new Set(why)] }
}

async function runModel(modelName, baseUrl, provider) {
  const model = createModel({ provider, model: modelName, baseUrl, apiKey: process.env.HOUSE_AGENT_API_KEY })
  const tools = toModelTools(schema)
  const rows = []
  for (const task of tasks) {
    const started = Date.now()
    let out
    try {
      out = await runTask({ task: task.prompt, tools, model, callTool: dryCallTool, prompt: { today: '2026-12-08' } })
    } catch (err) {
      out = { reply: '', steps: [], stoppedEarly: true, error: err.message }
    }
    const s = score(task, out)
    rows.push({ id: task.id, pass: s.pass, why: s.why, seconds: Math.round((Date.now() - started) / 100) / 10, steps: out.steps, reply: out.reply, error: out.error || null })
    process.stdout.write(s.pass ? '.' : 'x')
  }
  process.stdout.write('\n')
  const passed = rows.filter(r => r.pass).length
  return { model: modelName, provider, passed, total: rows.length, medianSeconds: median(rows.map(r => r.seconds)), rows }
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : 0
}

async function main() {
  const models = process.argv.slice(2)
  const provider = process.env.HOUSE_AGENT_PROVIDER || 'ollama'
  const baseUrl = process.env.HOUSE_AGENT_BASE_URL || process.env.OLLAMA_BASE_URL || (provider === 'ollama' ? 'http://localhost:11434' : undefined)
  if (!models.length) throw new Error('Name one or more models, for example: node bench/run.js llama3.2:3b')
  const dir = path.join(__dirname, 'results')
  fs.mkdirSync(dir, { recursive: true })
  const date = new Date().toISOString().slice(0, 10)
  const summary = []
  for (const model of models) {
    console.log(`${model}:`)
    const r = await runModel(model, baseUrl, provider)
    fs.writeFileSync(path.join(dir, `${date}-${model.replace(/[^a-z0-9.]+/gi, '_')}.json`), JSON.stringify(r, null, 1))
    summary.push(r)
  }
  console.log('\n| Model | Passed | Median seconds | Failed tasks |\n|---|---|---|---|')
  for (const r of summary) {
    console.log(`| ${r.model} | ${r.passed}/${r.total} | ${r.medianSeconds} | ${r.rows.filter(x => !x.pass).map(x => x.id).join(', ') || 'none'} |`)
  }
}

if (require.main === module) main().catch(err => { console.error(err.message); process.exit(1) })

module.exports = { score }
