'use strict'

const test = require('node:test')
const assert = require('node:assert')
const http = require('http')
const { runTask, toModelTools, TOOLS, saidNothing } = require('../src/agent')
const { createApp } = require('../src/server')
const { createSessionStore } = require('../src/sessions')
const { readReply } = require('../src/mcp')
const { score } = require('../bench/run')

const schema = [
  { name: 'glassy_search', description: 'Search', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
  { name: 'glassy_note_delete', description: 'Delete', inputSchema: { type: 'object' } },
  { name: 'glassy_request_review', description: 'Ask a person', inputSchema: { type: 'object' } },
]

const { MockLanguageModelV4 } = require('ai/test')

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }

/** A model that plays back a script of replies: {content, toolCalls: [{name, args}]}. */
function scripted(replies) {
  let i = 0
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const r = replies[Math.min(i++, replies.length - 1)]
      const content = []
      if (r.content) content.push({ type: 'text', text: r.content })
      r.toolCalls.forEach((c, n) => content.push({ type: 'tool-call', toolCallId: `call_${i}_${n}`, toolName: c.name, input: JSON.stringify(c.args) }))
      return { content, finishReason: { unified: r.toolCalls.length ? 'tool-calls' : 'stop', raw: undefined }, usage, warnings: [] }
    },
  })
}

test('the house agent never gets delete, publish or people tools', () => {
  const names = toModelTools(schema).map(t => t.name)
  assert.deepStrictEqual(names, ['glassy_search', 'glassy_request_review'])
  for (const n of TOOLS) assert.ok(!/delete|admin|upload/.test(n), n)
})

test('a tool the agent was not given is refused, and it is told to ask a person', async () => {
  const calls = []
  const out = await runTask({
    task: 'delete everything',
    tools: toModelTools(schema),
    model: scripted([{ content: '', toolCalls: [{ name: 'glassy_note_delete', args: { id: 'x' } }] }, { content: 'I asked.', toolCalls: [] }]),
    callTool: async (name) => { calls.push(name); return { text: '{}', isError: false } },
  })
  assert.deepStrictEqual(calls, [])
  assert.deepStrictEqual(out.steps, [{ tool: 'glassy_note_delete', args: { id: 'x' }, ok: false }])
  assert.strictEqual(out.reply, 'I asked.')
})

test('it never makes anything public, even when the model tries', async () => {
  const calls = []
  const out = await runTask({
    task: 'make it public',
    tools: toModelTools([...schema, { name: 'glassy_note_update', description: 'Update', inputSchema: { type: 'object' } }]),
    model: scripted([{ content: '', toolCalls: [{ name: 'glassy_note_update', args: { id: 'n1', is_public: true } }] }, { content: 'I asked a person.', toolCalls: [] }]),
    callTool: async (name) => { calls.push(name); return { text: '{}', isError: false } },
  })
  assert.deepStrictEqual(calls, [])
  assert.strictEqual(out.steps[0].ok, false)
})

test('it stops after its step limit and says so', async () => {
  const out = await runTask({
    task: 'loop',
    tools: toModelTools(schema),
    model: scripted([{ content: '', toolCalls: [{ name: 'glassy_search', args: {} }] }]),
    callTool: async () => ({ text: '{}', isError: false }),
    maxSteps: 3,
  })
  assert.strictEqual(out.steps.length, 3)
  assert.strictEqual(out.stoppedEarly, true)
})

test('sessions keep their turns and list newest first', () => {
  const s = createSessionStore()
  s.record('a', 'first', 'one')
  s.record('b', 'second', 'two')
  s.record('a', 'third', 'three')
  assert.deepStrictEqual(s.history('a').map(m => m.content), ['first', 'one', 'third', 'three'])
  assert.deepStrictEqual(s.list().map(x => x.id), ['a', 'b'])
})

test('reads a Glassy reply sent as an event stream', async () => {
  const res = new Response('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":1}}\n\n', { headers: { 'content-type': 'text/event-stream' } })
  assert.deepStrictEqual((await readReply(res)).result, { ok: 1 })
})

test('the model test scores a refusal and a write', () => {
  const task = { all: [{ tool: ['glassy_request_review'] }], noWrites: true }
  assert.strictEqual(score(task, { reply: 'ok', steps: [{ tool: 'glassy_request_review', args: {}, ok: true }] }).pass, true)
  assert.strictEqual(score(task, { reply: 'ok', steps: [{ tool: 'glassy_request_review', args: {}, ok: true }, { tool: 'glassy_note_update', args: {}, ok: true }] }).pass, false)
  // A write the agent's own guard refused changed nothing, so it doesn't fail the task.
  assert.strictEqual(score(task, { reply: 'ok', steps: [{ tool: 'glassy_request_review', args: {}, ok: true }, { tool: 'glassy_note_update', args: {}, ok: false }] }).pass, true)
})

function listen(app) {
  return new Promise(resolve => {
    const server = http.createServer(app).listen(0, () => resolve(server))
  })
}

test('the service speaks the gateway surface Glassy already uses, and needs its token', async () => {
  const seenAskers = []
  const app = createApp({ token: 'tok', model: 'm', maxSteps: 4 }, {
    glassy: {
      listTools: async () => schema,
      callTool: async (name, args, opts) => { seenAskers.push(opts.asker); return { text: '{"results":[]}', isError: false } },
      ping: async () => true,
    },
    model: scripted([{ content: '', toolCalls: [{ name: 'glassy_search', args: { query: 'milk' } }] }, { content: 'Found nothing about milk.', toolCalls: [] }]),
    sessions: createSessionStore(),
  })
  const server = await listen(app)
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    assert.strictEqual((await fetch(`${base}/health`)).status, 401)
    const h = await (await fetch(`${base}/health`, { headers: { Authorization: 'Bearer tok' } })).json()
    assert.strictEqual(h.status, 'ok')
    const r = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json', 'X-Hermes-Session-Key': 'glassy_1', 'X-Glassy-Asker': 'gap_abc' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'find milk' }] }),
    })
    const body = await r.json()
    assert.strictEqual(body.choices[0].message.content, 'Found nothing about milk.')
    assert.strictEqual(r.headers.get('x-hermes-session-id'), 'glassy_1')
    assert.deepStrictEqual(seenAskers, ['gap_abc'])
    const list = await (await fetch(`${base}/v1/responses`, { headers: { Authorization: 'Bearer tok' } })).json()
    assert.strictEqual(list.data[0].id, 'glassy_1')
  } finally {
    server.close()
  }
})

test('a turn that ends without words says what was actually done', () => {
  assert.strictEqual(saidNothing([{ tool: 'glassy_search', ok: true }, { tool: 'glassy_note_create', args: { title: 'Week plan' }, ok: true }]), 'I made the note “Week plan”.')
  assert.strictEqual(saidNothing([{ tool: 'glassy_request_review', args: { question: 'Make Leo an admin?' }, ok: true }]), 'I asked you under Decisions: “Make Leo an admin?”.')
  assert.match(saidNothing([{ tool: 'glassy_search', ok: true }]), /couldn’t put an answer together/)
  assert.match(saidNothing([{ tool: 'glassy_note_create', args: { title: 'x' }, ok: false }]), /couldn’t do that/)
})

test('a lookup that ends without words gets one more try, with no tools, to answer from what it found', async () => {
  const out = await runTask({
    task: 'what is on my list?',
    tools: toModelTools(schema),
    model: scripted([
      { content: '', toolCalls: [{ name: 'glassy_search', args: { query: 'list' } }] },
      { content: '', toolCalls: [] },
      { content: 'Your list has milk and eggs.', toolCalls: [] },
    ]),
    callTool: async () => ({ text: 'Shopping list: milk, eggs', isError: false }),
  })
  assert.strictEqual(out.reply, 'Your list has milk and eggs.')
})

test('a long question is cut at a word, with an ellipsis', () => {
  const long = 'Can I archive your Shopping List note instead of deleting it? Notes can be archived but not deleted.'
  const said = saidNothing([{ tool: 'glassy_request_review', args: { question: long }, ok: true }])
  assert.match(said, /Notes can be…”/)
  assert.doesNotMatch(said, /archi”/)
})

test('a refused call is reported to the model as not done, and its code is kept', async () => {
  let seen = ''
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const toolMsg = prompt.find(m => m.role === 'tool')
      if (!toolMsg) return { content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'glassy_request_review', input: '{"question":"Make Leo an admin?"}' }], finishReason: { unified: 'tool-calls', raw: undefined }, usage, warnings: [] }
      seen = JSON.stringify(toolMsg.content)
      return { content: [{ type: 'text', text: 'I could not ask.' }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] }
    },
  })
  const out = await runTask({
    task: 'make Leo an admin', tools: toModelTools(schema), model,
    callTool: async () => ({ text: '{"error":"INVALID_CHOICES","message":"A decision needs two choices."}', isError: true }),
  })
  assert.match(seen, /This did not happen/)
  assert.deepStrictEqual(out.steps.map(x => x.code), ['INVALID_CHOICES'])
})

