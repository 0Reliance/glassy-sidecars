'use strict'

/**
 * The house agent's loop: the model picks a Glassy tool, the agent calls it, the model reads the
 * result, until it answers in words or runs out of steps.
 *
 * It sees only a short list of everyday tools. Nothing here deletes, publishes or manages people:
 * those stay with a person, and the agent asks for them under Decisions (glassy_request_review).
 */

const TOOLS = [
  'glassy_search',
  'glassy_read_note',
  'glassy_read_document',
  'glassy_list_notes',
  'glassy_note_create',
  'glassy_note_update',
  'glassy_create_document',
  'glassy_share',
  'glassy_assign',
  'glassy_checkin',
  'glassy_notify',
  'glassy_get_schedule',
  'glassy_create_event',
  'glassy_list_members',
  'glassy_create_digest',
  'glassy_request_review',
]

const PUBLISH_ARGS = ['is_public', 'isPublic', 'public']
const WRITE_TOOLS = new Set(['glassy_note_create', 'glassy_note_update', 'glassy_create_document', 'glassy_share', 'glassy_assign', 'glassy_checkin', 'glassy_notify', 'glassy_create_event', 'glassy_create_digest', 'glassy_request_review'])
const DESCRIPTION_LIMIT = 500
const RESULT_LIMIT = 4000

function systemPrompt({ name = 'House agent', today = new Date().toISOString().slice(0, 10), asker = null } = {}) {
  return [
    `You are ${name}, the agent that helps everyone in this Glassy, a shared second brain for a family or a small team.`,
    `Today is ${today}.`,
    asker ? `${asker} asked for this. Work for them, with what they can see and do.` : 'Work for the group.',
    'Use the tools to do the work. Search before you write, so you do not make a copy of something that exists.',
    'Write short, plain notes. Never invent facts, names or dates.',
    'You cannot delete anything, make anything public, change who is in the group or who is an admin, or spend money.',
    'When someone asks for one of those, do not just say no: call glassy_request_review with a short question for a person, then tell them you asked.',
    'A question you ask with glassy_request_review goes to the person who asked you, under Decisions in their Glassy. Say so plainly; do not call them the owner.',
    'To ask the whole group a question, use glassy_request_review with an audience.',
    'If a tool is not available to you, do not try it again: ask a person with glassy_request_review.',
    'When you are done, answer in one or two plain sentences that say what you did.',
  ].join('\n')
}

/** Glassy's tool list (MCP definitions), cut to the house agent's tools. */
function toModelTools(mcpTools, allow = TOOLS) {
  const wanted = new Set(allow)
  return mcpTools
    .filter(t => wanted.has(t.name))
    .map(t => ({
      name: t.name,
      description: (t.description || '').slice(0, DESCRIPTION_LIMIT),
      inputSchema: t.inputSchema || { type: 'object', properties: {} },
    }))
}

const NOT_DONE = 'This did not happen. Do not tell the person it did; fix the call and try again, or tell them you could not do it. Glassy said:'
const STOPPED = 'I stopped before finishing: the request needed more steps than I take at once. Ask again with a smaller piece.'

/**
 * Run one request with the AI SDK's tool loop, on whichever model the group chose.
 * Every tool call goes through the guard below, then to Glassy with the asking member's pass.
 * @param {object} p
 * @param {string} p.task what the person asked
 * @param {Array} [p.history] earlier turns of this session ({role, content})
 * @param {Array} p.tools tools from toModelTools
 * @param {object} p.model an AI SDK language model (src/model.js)
 * @param {Function} p.callTool (name, args) => {text, isError}
 * @param {object} [p.prompt] options for the system prompt
 * @param {number} [p.maxSteps]
 * @returns {Promise<{reply: string, steps: Array<{tool: string, args: object, ok: boolean}>, stoppedEarly: boolean}>}
 */
async function runTask({ task, history = [], tools, model, callTool, prompt = {}, maxSteps = 8 }) {
  const { generateText, tool, jsonSchema, isStepCount } = require('ai')
  const steps = []
  const toolSet = {}
  for (const t of tools) {
    toolSet[t.name] = tool({
      description: t.description,
      inputSchema: jsonSchema(t.inputSchema),
      execute: async (input) => {
        const args = input && typeof input === 'object' ? input : {}
        if (PUBLISH_ARGS.some(k => args[k])) {
          // Making something public is a person's choice. Glassy asks first for a key without
          // publish rights; this refuses it before it gets there, whatever the key allows.
          steps.push({ tool: t.name, args, ok: false })
          return 'You cannot make anything public. Use glassy_request_review to ask a person.'
        }
        try {
          const r = await callTool(t.name, args)
          // A refusal's code (Glassy's own word, never the member's) says why a step failed.
          const code = r.isError ? (String(r.text).match(/"error"\s*:\s*"([A-Z_]+)"/) || [])[1] || 'ERROR' : undefined
          steps.push({ tool: t.name, args, ok: !r.isError, ...(code ? { code } : {}) })
          // Said plainly, so the reply can't claim it: gpt-oss:20b answered "I asked you" after a
          // glassy_request_review that Glassy refused (pilot round 2, 8 Dec 2026).
          if (r.isError) return `${NOT_DONE} ${String(r.text).slice(0, RESULT_LIMIT)}`
          return String(r.text).slice(0, RESULT_LIMIT)
        } catch (err) {
          if (err.status === 401) throw err // a pass that doesn't check out ends the request
          steps.push({ tool: t.name, args, ok: false })
          return `The tool failed: ${err.message}`
        }
      },
    })
  }

  const result = await generateText({
    model,
    system: systemPrompt(prompt),
    messages: [...history, { role: 'user', content: task }],
    tools: toolSet,
    temperature: 0,
    stopWhen: isStepCount(maxSteps),
    // A call to a tool it wasn't given never reaches Glassy: the model gets an error back and the
    // system prompt tells it to ask a person instead.
    experimental_repairToolCall: async ({ toolCall }) => {
      if (!toolSet[toolCall.toolName]) steps.push({ tool: toolCall.toolName, args: parseInput(toolCall.input), ok: false })
      return null
    },
  })

  const last = result.steps.at(-1)
  const stoppedEarly = result.steps.length >= maxSteps && (last?.toolCalls?.length ?? 0) > 0
  if (stoppedEarly) return { reply: STOPPED, steps, stoppedEarly }
  let reply = (result.text || '').trim()
  // Small models often stop after a tool call with no words. If it only looked things up, ask it
  // once more, with no tools, to answer from what it found (pilot: a search answered "found
  // nothing to change"). A write is already described from its steps.
  const wrote = steps.some(x => x.ok && WRITE_TOOLS.has(x.tool))
  if (!reply && steps.some(x => x.ok) && !wrote) {
    try {
      const again = await generateText({
        model, system: systemPrompt(prompt), temperature: 0,
        messages: [...history, { role: 'user', content: task }, ...result.response.messages,
          { role: 'user', content: 'Answer my request now in a few plain sentences, from what you found. Do not call any tools.' }],
      })
      reply = (again.text || '').trim()
    } catch { /* fall back to describing the steps */ }
  }
  return { reply: reply || saidNothing(steps), steps, stoppedEarly: false }
}

function parseInput(input) {
  if (input && typeof input === 'object') return input
  try { return JSON.parse(input) } catch { return {} }
}

/**
 * The model finished without a word (small models often do after a tool call). Say what was
 * actually done, from the steps that succeeded, instead of a bare "Done." that tells the person
 * nothing (staging pilot, 8 Dec 2026).
 */
function saidNothing(steps) {
  // A long title or question is cut at a word, with an ellipsis, never mid-word ("archi”").
  const cut = t => (t.length <= 80 ? t : `${t.slice(0, 80).replace(/\s+\S*$/, '')}…`)
  const q = v => (typeof v === 'string' && v.trim() ? `“${cut(v.trim())}”` : '')
  const done = []
  for (const s of steps.filter(x => x.ok)) {
    const a = s.args || {}
    if (s.tool === 'glassy_note_create') done.push(`made the note ${q(a.title) || 'you asked for'}`)
    else if (s.tool === 'glassy_note_update') done.push(`updated the note ${q(a.title) || 'you asked about'}`)
    else if (s.tool === 'glassy_create_document') done.push(`made the document ${q(a.title)}`.trim())
    else if (s.tool === 'glassy_create_event') done.push(`added ${q(a.title) || 'it'} to your calendar`)
    else if (s.tool === 'glassy_request_review') done.push(`asked you under Decisions${a.question ? `: ${q(a.question)}` : ''}`)
    else if (s.tool === 'glassy_share') done.push('shared it')
    else if (s.tool === 'glassy_assign') done.push('assigned it')
    else if (s.tool === 'glassy_notify') done.push('sent the notice')
    else if (s.tool === 'glassy_checkin') done.push('set up the check-in')
  }
  if (done.length) return `I ${[...new Set(done)].join(', and ')}.`
  if (steps.some(x => x.ok)) return 'I looked, but couldn’t put an answer together. Tell me a little more and I’ll try again.'
  return 'I couldn’t do that. Try asking another way, or in a smaller piece.'
}

module.exports = { TOOLS, systemPrompt, toModelTools, runTask, saidNothing }
