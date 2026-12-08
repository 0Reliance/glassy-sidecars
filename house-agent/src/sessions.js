'use strict'

/**
 * Sessions you can come back to: each keeps its last turns so a follow-up continues the same work.
 * Kept in one JSON file in the sidecar's data volume. Old sessions fall off past the limits.
 */

const fs = require('fs')
const path = require('path')

const MAX_SESSIONS = 50
const MAX_TURNS = 20

function createSessionStore({ file = null } = {}) {
  let sessions = {}
  if (file && fs.existsSync(file)) {
    try { sessions = JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch { sessions = {} }
  }

  function save() {
    if (!file) return
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(sessions))
    fs.renameSync(tmp, file)
  }

  return {
    history(key) {
      return (sessions[key]?.turns || []).flatMap(t => [{ role: 'user', content: t.task }, { role: 'assistant', content: t.reply }])
    },
    record(key, task, reply) {
      const now = new Date().toISOString()
      const s = sessions[key] || { id: key, title: task.slice(0, 80), created_at: now, turns: [] }
      s.turns.push({ task, reply, at: now })
      s.turns = s.turns.slice(-MAX_TURNS)
      s.last_active_at = now
      sessions[key] = s
      const keys = Object.keys(sessions).sort((a, b) => (sessions[b].last_active_at || '').localeCompare(sessions[a].last_active_at || ''))
      for (const old of keys.slice(MAX_SESSIONS)) delete sessions[old]
      save()
    },
    list() {
      return Object.values(sessions)
        .sort((a, b) => (b.last_active_at || '').localeCompare(a.last_active_at || ''))
        .map(s => ({ id: s.id, title: s.title, created_at: s.created_at, last_active_at: s.last_active_at, message_count: s.turns.length * 2 }))
    },
  }
}

module.exports = { createSessionStore, MAX_SESSIONS, MAX_TURNS }
