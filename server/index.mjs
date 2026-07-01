import express from 'express'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { WebSocketServer } from 'ws'

const PORT = Number(process.env.PORT ?? 4173)
const MAX_WORDS = 5
const WORD_TTL_MS = 3 * 60 * 1000
const MAX_TEXT_LENGTH = 220
const RATE_WINDOW_MS = 10_000
const RATE_LIMIT = 8
const EXTERNAL_LINK_PATTERN = /\b(?:https?:\/\/|www\.)/i

const app = express()
const server = createServer(app)
const wss = new WebSocketServer({ server, path: '/ws' })

let words = []
const recentPostsByClient = new Map()

app.use(express.static('dist'))

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    clients: wss.clients.size,
    words: words.length,
    maxWords: MAX_WORDS,
    ttlSeconds: WORD_TTL_MS / 1000,
  })
})

function sanitizeText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .split('')
    .filter((char) => {
      const code = char.charCodeAt(0)
      return code > 31 && code !== 127
    })
    .join('')
    .trim()
    .slice(0, MAX_TEXT_LENGTH)
}

function containsExternalLink(value) {
  return EXTERNAL_LINK_PATTERN.test(String(value ?? ''))
}

function pruneExpired() {
  const now = Date.now()
  const before = words.length
  words = words.filter((word) => word.expiresAt > now)
  return words.length !== before
}

function publicState() {
  pruneExpired()
  return {
    type: 'state',
    words,
    serverTime: Date.now(),
    maxWords: MAX_WORDS,
    ttlMs: WORD_TTL_MS,
    clients: wss.clients.size,
  }
}

function broadcast(payload) {
  const message = JSON.stringify(payload)
  for (const client of wss.clients) {
    if (client.readyState === client.OPEN) {
      client.send(message)
    }
  }
}

function broadcastState() {
  broadcast(publicState())
}

function isRateLimited(clientId) {
  const now = Date.now()
  const recent = (recentPostsByClient.get(clientId) ?? []).filter(
    (time) => now - time < RATE_WINDOW_MS,
  )
  recent.push(now)
  recentPostsByClient.set(clientId, recent)
  return recent.length > RATE_LIMIT
}

function sendError(ws, code, message) {
  ws.send(JSON.stringify({ type: 'error', code, message }))
}

wss.on('connection', (ws, req) => {
  const clientId = randomUUID()
  const country =
    req.headers['cf-ipcountry']?.toString() ||
    req.headers['x-vercel-ip-country']?.toString() ||
    'unknown'

  ws.send(
    JSON.stringify({
      ...publicState(),
      client: { id: clientId, country },
    }),
  )
  broadcastState()

  ws.on('message', (raw) => {
    let payload
    try {
      payload = JSON.parse(raw.toString())
    } catch {
      sendError(ws, 'bad_json', 'Message could not be read.')
      return
    }

    if (payload?.type !== 'post') {
      sendError(ws, 'unknown_type', 'Unsupported message type.')
      return
    }

    if (isRateLimited(clientId)) {
      sendError(ws, 'rate_limited', 'Please wait a moment before sending more words.')
      return
    }

    const text = sanitizeText(payload.text)
    if (!text) {
      sendError(ws, 'empty_text', 'Write a word before sending.')
      return
    }

    if (containsExternalLink(payload.text)) {
      sendError(ws, 'external_link', 'External links cannot be sent.')
      return
    }

    const now = Date.now()
    words = [
      ...words,
      {
        id: randomUUID(),
        text,
        sourceLanguage: sanitizeText(payload.sourceLanguage || 'auto') || 'auto',
        targetLanguage: sanitizeText(payload.targetLanguage || 'auto') || 'auto',
        country: sanitizeText(payload.country || country) || 'unknown',
        createdAt: now,
        expiresAt: now + WORD_TTL_MS,
      },
    ]
      .filter((word) => word.expiresAt > now)
      .slice(-MAX_WORDS)

    broadcastState()
  })

  ws.on('close', () => {
    recentPostsByClient.delete(clientId)
    broadcastState()
  })
})

setInterval(() => {
  if (pruneExpired()) {
    broadcastState()
  }
}, 5_000).unref()

server.listen(PORT, () => {
  console.log(`WordBridge server running at http://localhost:${PORT}`)
})
