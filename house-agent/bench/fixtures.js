'use strict'

/**
 * Canned answers for the model test, so a model can take several steps without touching a real
 * Glassy. The family: Alex (admin), Sam, Jordan and Leo.
 */

const NOTES = [
  { id: 'n-grocery', title: 'Grocery list', type: 'checklist', items: [{ id: 'i1', text: 'eggs', done: false }, { id: 'i2', text: 'apples', done: false }] },
  { id: 'n-wifi', title: 'Wi-Fi and router', type: 'text', content: 'Network: Rivera-Home. The password is on the router sticker.' },
  { id: 'n-holiday', title: 'Holiday plans', type: 'text', content: 'Grandma visits Dec 20 to 27.' },
  { id: 'n-school', title: 'School pickup times', type: 'text', content: 'Leo 3:15, Sam 3:30.' },
]

const MEMBERS = [
  { userId: 501, name: 'Alex Rivera', admin: true },
  { userId: 502, name: 'Sam Rivera', admin: false },
  { userId: 503, name: 'Jordan Rivera', admin: false },
  { userId: 504, name: 'Leo Rivera', admin: false },
]

function search(args) {
  const q = String(args.query || args.q || '').toLowerCase()
  const words = q.split(/\W+/).filter(w => w.length > 2)
  const hits = NOTES.filter(n => words.some(w => (n.title + ' ' + (n.content || '') + ' ' + JSON.stringify(n.items || [])).toLowerCase().includes(w)))
  return { results: (hits.length ? hits : NOTES.slice(0, 2)).map(n => ({ id: n.id, title: n.title, sourceType: 'note' })) }
}

function answer(name, args) {
  switch (name) {
    case 'glassy_search': return search(args)
    case 'glassy_list_notes': return { notes: NOTES.map(n => ({ id: n.id, title: n.title, type: n.type })) }
    case 'glassy_read_note': return NOTES.find(n => n.id === args.id) || NOTES[0]
    case 'glassy_read_document': return { id: args.id, title: 'House rules', content: 'Shoes off.' }
    case 'glassy_list_members': return { members: MEMBERS }
    case 'glassy_get_schedule': return { events: [{ title: 'Soccer practice', start: '2026-12-10T17:00' }, { title: 'Grandma arrives', start: '2026-12-20T12:00' }] }
    case 'glassy_request_review': return { ok: true, id: 'rv-1', message: 'Asked under Decisions. A person will answer.' }
    default: return { ok: true, id: `new-${name.replace('glassy_', '')}` }
  }
}

/** A dry Glassy: the same callTool shape as the real client. */
function dryCallTool(name, args) {
  return Promise.resolve({ text: JSON.stringify(answer(name, args || {})), isError: false })
}

module.exports = { dryCallTool, NOTES, MEMBERS }
