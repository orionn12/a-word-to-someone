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
const SAFETY_RULES = [
  {
    code: 'link_blocked',
    message: 'Links and link-like text cannot be sent.',
    pattern:
      /\b(?:https?|ftps?|file|data|blob|javascript|vbscript|chrome|edge|about|ws|wss|magnet|ipfs|smb|ssh|git):|www\.|(?:[a-z0-9-]+\.)+(?:com|net|org|jp|co|io|ai|app|dev|site|xyz|info|biz|gov|edu|tv|me|ly|gg|to|ru|cn|uk|us|de|fr|kr|sg|au|ca|br|in|id|th|vn|ph|tw|hk)\b/i,
  },
  {
    code: 'address_blocked',
    message: 'Email addresses, IP addresses, and local hosts cannot be sent.',
    pattern:
      /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b|\blocalhost\b|\b127\.0\.0\.1\b|\b0\.0\.0\.0\b|\[[0-9a-f:]{3,}\]/i,
  },
  {
    code: 'file_blocked',
    message: 'File names, file paths, and executable file references cannot be sent.',
    pattern:
      /(?:[a-z]:\\|\\\\|~\/|\/(?:etc|home|users?|var|tmp|root|private|mnt|volumes)\/|\.{1,2}[\\/]|[\\/][\w .-]+[\\/]|[\w -]+\.(?:exe|dll|bat|cmd|ps1|sh|bash|zsh|msi|apk|ipa|dmg|pkg|zip|rar|7z|tar|gz|pdf|docx?|xlsx?|pptx?|sqlite|db|pem|key|p12|pfx|env|ini|conf|config|json|yaml|yml|log)\b)/i,
  },
  {
    code: 'secret_blocked',
    message: 'Secrets, credentials, keys, and personal identifiers cannot be sent.',
    pattern:
      /\b(?:password|passwd|passcode|pin|otp|mfa|2fa|api[_-]?key|access[_-]?key|secret|token|bearer|jwt|oauth|cookie|session[_-]?id|private[_-]?key|ssh[_-]?key|recovery[_-]?code|seed[_-]?phrase|mnemonic|credit[_-]?card|card[_-]?number|cvv|cvc|iban|swift|routing[_-]?number|ssn|social[_-]?security|my[_-]?number|passport|driver'?s?[_-]?license)\b|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  },
  {
    code: 'code_blocked',
    message: 'Code, commands, and injection-like text cannot be sent.',
    pattern:
      /<\s*\/?\s*(?:script|iframe|object|embed|link|meta|img|svg|form|input|style)\b|on\w+\s*=|\b(?:eval|Function|setTimeout|setInterval|fetch|XMLHttpRequest|document\.cookie|localStorage|sessionStorage)\s*\(|\b(?:curl|wget|powershell|pwsh|cmd\.exe|bash|sh|python|perl|ruby|node|npm|npx|ssh|scp|sudo|chmod|chown|rm\s+-rf|del\s+\/|format\s+[a-z]:|reg\s+add|DROP\s+TABLE|UNION\s+SELECT|INSERT\s+INTO|DELETE\s+FROM)\b/i,
  },
]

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

function getSafetyBlock(value) {
  const text = String(value ?? '')
  return SAFETY_RULES.find((rule) => rule.pattern.test(text))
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

    const safetyBlock = getSafetyBlock(payload.text)
    if (safetyBlock) {
      sendError(ws, safetyBlock.code, safetyBlock.message)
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
