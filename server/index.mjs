import express from 'express'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { WebSocketServer } from 'ws'

const PORT = Number(process.env.PORT ?? 4173)
const MAX_WORDS = 5
const MAX_DELIVERIES_PER_WORD = 3
const RECEIVE_COOLDOWN_MS = 30_000
const MAX_TEXT_LENGTH = 220
const RATE_WINDOW_MS = 60_000
const RATE_LIMIT = 3
const SAFETY_RULES = [
  {
    code: 'link_blocked',
    message: 'リンクやリンクのような文字列は送信できません。',
    pattern:
      /\b(?:https?|ftps?|file|data|blob|javascript|vbscript|chrome|edge|about|ws|wss|magnet|ipfs|smb|ssh|git):|www\.|(?:[a-z0-9-]+\.)+(?:com|net|org|jp|co|io|ai|app|dev|site|xyz|info|biz|gov|edu|tv|me|ly|gg|to|ru|cn|uk|us|de|fr|kr|sg|au|ca|br|in|id|th|vn|ph|tw|hk)\b/i,
  },
  {
    code: 'address_blocked',
    message: 'メールアドレス、IPアドレス、ローカルホストは送信できません。',
    pattern:
      /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b|\blocalhost\b|\b127\.0\.0\.1\b|\b0\.0\.0\.0\b|\[[0-9a-f:]{3,}\]/i,
  },
  {
    code: 'file_blocked',
    message: 'ファイル名、ファイルパス、実行ファイルは送信できません。',
    pattern:
      /(?:[a-z]:\\|\\\\|~\/|\/(?:etc|home|users?|var|tmp|root|private|mnt|volumes)\/|\.{1,2}[\\/]|[\\/][\w .-]+[\\/]|[\w -]+\.(?:exe|dll|bat|cmd|ps1|sh|bash|zsh|msi|apk|ipa|dmg|pkg|zip|rar|7z|tar|gz|pdf|docx?|xlsx?|pptx?|sqlite|db|pem|key|p12|pfx|env|ini|conf|config|json|yaml|yml|log)\b)/i,
  },
  {
    code: 'secret_blocked',
    message: '秘密情報、認証情報、キー、個人識別情報は送信できません。',
    pattern:
      /\b(?:password|passwd|passcode|pin|otp|mfa|2fa|api[_-]?key|access[_-]?key|secret|token|bearer|jwt|oauth|cookie|session[_-]?id|private[_-]?key|ssh[_-]?key|recovery[_-]?code|seed[_-]?phrase|mnemonic|credit[_-]?card|card[_-]?number|cvv|cvc|iban|swift|routing[_-]?number|ssn|social[_-]?security|my[_-]?number|passport|driver'?s?[_-]?license)\b|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  },
  {
    code: 'code_blocked',
    message: 'コード、コマンド、攻撃に使われる可能性がある文字列は送信できません。',
    pattern:
      /<\s*\/?\s*(?:script|iframe|object|embed|link|meta|img|svg|form|input|style)\b|on\w+\s*=|\b(?:eval|Function|setTimeout|setInterval|fetch|XMLHttpRequest|document\.cookie|localStorage|sessionStorage)\s*\(|\b(?:curl|wget|powershell|pwsh|cmd\.exe|bash|sh|python|perl|ruby|node|npm|npx|ssh|scp|sudo|chmod|chown|rm\s+-rf|del\s+\/|format\s+[a-z]:|reg\s+add|DROP\s+TABLE|UNION\s+SELECT|INSERT\s+INTO|DELETE\s+FROM)\b/i,
  },
]

const app = express()
const server = createServer(app)
const wss = new WebSocketServer({ server, path: '/ws' })

let words = []
const clients = new Map()
const recentPostsByClient = new Map()

app.use(express.static('dist'))

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    connections: wss.clients.size,
    activeListeners: countActiveListeners(),
    words: words.length,
    maxWords: MAX_WORDS,
    maxDeliveriesPerWord: MAX_DELIVERIES_PER_WORD,
    receiveCooldownSeconds: RECEIVE_COOLDOWN_MS / 1000,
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

function countActiveListeners() {
  let count = 0
  for (const client of clients.values()) {
    if (client.active) count += 1
  }
  return count
}

function publicWord(word) {
  return {
    id: word.id,
    text: word.text,
    country: word.country,
    createdAt: word.createdAt,
    deliveredCount: word.deliveredTo.size,
    maxDeliveries: MAX_DELIVERIES_PER_WORD,
  }
}

function removeFullyDeliveredWords() {
  words = words.filter((word) => word.deliveredTo.size < MAX_DELIVERIES_PER_WORD)
}

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload))
  }
}

function sendSnapshot(ws) {
  const client = clients.get(ws)
  send(ws, {
    type: 'state',
    words: [],
    serverTime: Date.now(),
    maxWords: MAX_WORDS,
    maxDeliveriesPerWord: MAX_DELIVERIES_PER_WORD,
    receiveCooldownMs: RECEIVE_COOLDOWN_MS,
    activeListeners: countActiveListeners(),
    active: Boolean(client?.active),
  })
}

function distributeAvailableWords() {
  removeFullyDeliveredWords()
  const now = Date.now()

  for (const word of words) {
    if (word.deliveredTo.size >= MAX_DELIVERIES_PER_WORD) continue

    for (const [ws, client] of clients) {
      if (!client.active) continue
      if (word.senderId === client.id) continue
      if (word.deliveredTo.has(client.id)) continue
      if (now - client.lastReceivedAt < RECEIVE_COOLDOWN_MS) continue
      if (word.deliveredTo.size >= MAX_DELIVERIES_PER_WORD) break

      word.deliveredTo.add(client.id)
      client.lastReceivedAt = now
      send(ws, {
        type: 'word',
        word: publicWord(word),
        serverTime: Date.now(),
        activeListeners: countActiveListeners(),
      })
    }
  }

  removeFullyDeliveredWords()
  broadcastStats()
}

function broadcastStats() {
  const payload = {
    type: 'stats',
    serverTime: Date.now(),
    maxWords: MAX_WORDS,
    maxDeliveriesPerWord: MAX_DELIVERIES_PER_WORD,
    receiveCooldownMs: RECEIVE_COOLDOWN_MS,
    activeListeners: countActiveListeners(),
    wordsWaiting: words.length,
  }

  for (const ws of clients.keys()) {
    send(ws, payload)
  }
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
  send(ws, { type: 'error', code, message })
}

wss.on('connection', (ws, req) => {
  const country =
    req.headers['cf-ipcountry']?.toString() ||
    req.headers['x-vercel-ip-country']?.toString() ||
    'unknown'

  clients.set(ws, {
    id: randomUUID(),
    country,
    active: true,
    lastReceivedAt: 0,
  })

  sendSnapshot(ws)
  distributeAvailableWords()

  ws.on('message', (raw) => {
    let payload
    try {
      payload = JSON.parse(raw.toString())
    } catch {
      sendError(ws, 'bad_json', 'メッセージを読み取れませんでした。')
      return
    }

    const client = clients.get(ws)
    if (!client) return

    if (payload?.type === 'presence') {
      client.active = Boolean(payload.active)
      if (client.active && !client.lastReceivedAt) client.lastReceivedAt = 0
      sendSnapshot(ws)
      distributeAvailableWords()
      return
    }

    if (payload?.type !== 'post') {
      sendError(ws, 'unknown_type', '未対応のメッセージ形式です。')
      return
    }

    if (isRateLimited(client.id)) {
      sendError(ws, 'rate_limited', '連続送信を避けるため、少し待ってください。')
      return
    }

    const text = sanitizeText(payload.text)
    if (!text) {
      sendError(ws, 'empty_text', '送信する前に言葉を入力してください。')
      return
    }

    const safetyBlock = getSafetyBlock(payload.text)
    if (safetyBlock) {
      sendError(ws, safetyBlock.code, safetyBlock.message)
      return
    }

    const recipients = [...clients.values()].filter(
      (candidate) =>
        candidate.active &&
        candidate.id !== client.id &&
        Date.now() - candidate.lastReceivedAt >= RECEIVE_COOLDOWN_MS,
    )
    if (recipients.length === 0) {
      sendError(ws, 'no_active_listeners', '今は受け取れる人がいません。')
      return
    }

    const now = Date.now()
    words = [
      ...words,
      {
        id: randomUUID(),
        text,
        country: sanitizeText(payload.country || country) || 'unknown',
        createdAt: now,
        senderId: client.id,
        deliveredTo: new Set(),
      },
    ].slice(-MAX_WORDS)

    send(ws, { type: 'posted', serverTime: now })
    distributeAvailableWords()
  })

  ws.on('close', () => {
    const client = clients.get(ws)
    clients.delete(ws)
    if (client) recentPostsByClient.delete(client.id)
    broadcastStats()
  })
})

server.listen(PORT, () => {
  console.log(`WordBridge server running at http://localhost:${PORT}`)
})
