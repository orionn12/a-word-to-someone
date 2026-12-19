import express from 'express'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { WebSocketServer } from 'ws'

const PORT = Number(process.env.PORT ?? 4173)
const MAX_PENDING_WORDS = 1_000
// How many undelivered words one sender may hold in the queue at once.
const MAX_QUEUED_WORDS_PER_SENDER = 30
// One word reaches exactly one person. This is the whole delivery rule.
const MAX_DELIVERIES_PER_WORD = 1
const RECEIVE_COOLDOWN_MS = 30_000
const FEEDBACK_WINDOW_MS = 24 * 60 * 60 * 1000
const POST_ACTIVITY_WINDOW_MS = 5 * 60 * 1000
const MAX_TEXT_LENGTH = 220
const MAX_COMMENT_LENGTH = 800
const MAX_HTTP_BODY_BYTES = 4_096
const MAX_WEBSOCKET_PAYLOAD_BYTES = 2_048
const COMMENT_WINDOW_MS = 24 * 60 * 60 * 1000
const MAX_COMMENTS_PER_IP_PER_DAY = 3
const COMMENT_IP_RETENTION_MS = 90 * 24 * 60 * 60 * 1000
const RATE_WINDOW_MS = 60_000
const RATE_LIMIT = 5
const BAN_REPORT_THRESHOLD = 5
const BAN_RESET_MS = 30 * 24 * 60 * 60 * 1000
const BAN_DURATIONS_MS = [3, 7, 14, 30].map((days) => days * 24 * 60 * 60 * 1000)
const JST_OFFSET_MS = 9 * 60 * 60 * 1000

const SAFETY_RULES = [
  { code: 'link_blocked', message: 'リンクやリンクのような文字列は送信できません。', pattern: /\b(?:https?|ftps?|file|data|blob|javascript|vbscript|chrome|edge|about|ws|wss|magnet|ipfs|smb|ssh|git):|www\.|(?:[a-z0-9-]+\.)+(?:com|net|org|jp|co|io|ai|app|dev|site|xyz|info|biz|gov|edu|tv|me|ly|gg|to|ru|cn|uk|us|de|fr|kr|sg|au|ca|br|in|id|th|vn|ph|tw|hk)\b/i },
  { code: 'address_blocked', message: 'メールアドレス、IPアドレス、ローカルホストは送信できません。', pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b|\blocalhost\b|\b127\.0\.0\.1\b|\b0\.0\.0\.0\b|\[[0-9a-f:]{3,}\]/i },
  { code: 'file_blocked', message: 'ファイル名、ファイルパス、実行ファイルは送信できません。', pattern: /(?:[a-z]:\\|\\\\|~\/|\/(?:etc|home|users?|var|tmp|root|private|mnt|volumes)\/|\.{1,2}[\\/]|[\\/][\w .-]+[\\/]|[\w -]+\.(?:exe|dll|bat|cmd|ps1|sh|bash|zsh|msi|apk|ipa|dmg|pkg|zip|rar|7z|tar|gz|pdf|docx?|xlsx?|pptx?|sqlite|db|pem|key|p12|pfx|env|ini|conf|config|json|yaml|yml|log)\b)/i },
  { code: 'secret_blocked', message: '秘密情報、認証情報、キー、個人識別情報は送信できません。', pattern: /\b(?:password|passwd|passcode|pin|otp|mfa|2fa|api[_-]?key|access[_-]?key|secret|token|bearer|jwt|oauth|cookie|session[_-]?id|private[_-]?key|ssh[_-]?key|recovery[_-]?code|seed[_-]?phrase|mnemonic|credit[_-]?card|card[_-]?number|cvv|cvc|iban|swift|routing[_-]?number|ssn|social[_-]?security|my[_-]?number|passport|driver'?s?[_-]?license)\b|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i },
  { code: 'code_blocked', message: 'コード、コマンド、攻撃に使われる可能性がある文字列は送信できません。', pattern: /<\s*\/?\s*(?:script|iframe|object|embed|link|meta|img|svg|form|input|style)\b|on\w+\s*=|\b(?:eval|Function|setTimeout|setInterval|fetch|XMLHttpRequest|document\.cookie|localStorage|sessionStorage)\s*\(|\b(?:curl|wget|powershell|pwsh|cmd\.exe|bash|sh|python|perl|ruby|node|npm|npx|ssh|scp|sudo|chmod|chown|rm\s+-rf|del\s+\/|format\s+[a-z]:|reg\s+add|DROP\s+TABLE|UNION\s+SELECT|INSERT\s+INTO|DELETE\s+FROM)\b/i },
]

const app = express()
const server = createServer(app)
const wss = new WebSocketServer({ server, path: '/ws' })
const clients = new Map()
const accounts = new Map()
const sessions = new Map()
const SESSION_COOKIE = 'aw_session_dev'
const senderStates = new Map()
const deliveries = new Map()
const reporterLimits = new Set()
let banReports = []
let words = []
let postActivity = []
let maintenanceMode = false
const dailyMetrics = new Map()
const comments = []
const paymentComments = []
const supportPayments = []
const postRateEvents = new Map()
const MAX_PAYMENT_COMMENTS_PER_IP_PER_DAY = 2
const PAYMENT_COMMENT_RETENTION_MS = 180 * 24 * 60 * 60 * 1000
const MAX_REPLY_EMAIL_LENGTH = 254
const REPLY_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i

function isAllowedDevelopmentOrigin(origin) {
  if (!origin) return true
  try {
    const url = new URL(origin)
    return (url.protocol === 'http:' || url.protocol === 'https:') && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
  } catch {
    return false
  }
}

function expandIpv6(address) {
  const halves = address.split('::')
  if (halves.length > 2) return null

  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  if (![...head, ...tail].every((group) => /^[0-9a-f]{1,4}$/.test(group))) return null
  if (halves.length === 1) return head.length === 8 ? head : null

  const missing = 8 - head.length - tail.length
  if (missing < 1) return null
  return [...head, ...Array(missing).fill('0'), ...tail]
}

// Same rule as the Worker: an IPv6 line is identified by its /64 prefix, because the lower
// half is rotated for privacy roughly once a day.
function normalizeVisitorIp(value) {
  const key = String(value ?? '').trim().toLowerCase()
  if (!key || key === '::1' || key === '::ffff:127.0.0.1') return '127.0.0.1'
  if (key.startsWith('::ffff:')) return key.slice('::ffff:'.length)
  if (!key.includes(':')) return key

  const groups = expandIpv6(key)
  if (!groups) return key
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')}::/64`
}

function sanitizeComment(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .split('')
    .filter((char) => char.charCodeAt(0) >= 32 || char === '\n')
    .join('')
    .trim()
    .slice(0, MAX_COMMENT_LENGTH)
}

function sanitizeReplyEmail(value) {
  return String(value ?? '').trim().toLowerCase().slice(0, MAX_REPLY_EMAIL_LENGTH)
}

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? 'local-development')
    .split(',')[0]
    .trim()
}

function clientCountry(req) {
  return String(req.headers['cf-ipcountry'] ?? 'unknown')
}

function isSensitivePath(pathname) {
  const normalized = pathname.toLowerCase()
  const segments = normalized.split('/').filter(Boolean)
  if (segments.some((segment) => segment.startsWith('.'))) return true
  if (segments.includes('node_modules') || segments.includes('worker') || segments.includes('server') || segments.includes('src')) return true
  return /(?:^|\/)(?:package(?:-lock)?\.json|wrangler\.jsonc|tsconfig(?:\.[^/]+)?\.json|vite\.config\.[^/]+|\.env(?:\.[^/]+)?|security\.md)$/i.test(pathname)
}

app.disable('x-powered-by')
app.use((req, res, next) => {
  res.set({
    'content-security-policy': "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; connect-src 'self' ws: wss:",
    'cross-origin-embedder-policy': 'require-corp',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  })
  if (isSensitivePath(req.path)) return res.status(404).send('Not found')
  return next()
})
app.use(express.json({ limit: `${MAX_HTTP_BODY_BYTES}b`, strict: true }))
app.use((error, _req, res, next) => {
  if (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large') {
    return res.status(400).json({ error: 'Invalid request body' })
  }
  return next(error)
})
app.use((req, res, next) => {
  if (!maintenanceMode || req.path === '/api/maintenance') return next()
  if (req.path === '/health') return res.json({ ok: true, maintenance: true })
  if (req.path.startsWith('/api/')) return res.status(503).json({ error: 'Maintenance in progress' })
  return res
    .status(503)
    .type('html')
    .send('<!doctype html><html lang="en"><meta charset="utf-8"><title>A Word to Someone</title><body><main><p>A Word to Someone</p><h1>Maintenance in progress</h1><p>Please try again later.</p></main></body></html>')
})
app.get('/privacy', (_req, res) => {
  res.redirect(302, '/privacy.html')
})

app.get('/robots.txt', (_req, res) => {
  res.set('cache-control', 'public, max-age=86400').type('text').send('User-agent: *\nDisallow: /admin\n')
})

app.get('/sitemap.xml', (_req, res) => {
  res
    .set('cache-control', 'public, max-age=86400')
    .type('application/xml')
    .send('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>http://localhost:4173/</loc></url></urlset>')
})

app.use(express.static('dist', {
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) res.setHeader('cache-control', 'public, max-age=300')
    else if (filePath.endsWith('.css') || filePath.endsWith('.js')) res.setHeader('cache-control', 'public, max-age=31536000, immutable')
  },
}))

// Development only. The production Worker performs a real Google OAuth exchange; this stub
// exists so the signed-in interface can be exercised without Google credentials, and it is
// never part of the deployed Worker.
app.get('/auth/google/start', (req, res) => {
  const sessionId = randomUUID()
  const accountId = `dev-account-${readCookie(req.headers.cookie, 'dev_account') || randomUUID().slice(0, 8)}`
  sessions.set(sessionId, accountId)
  getAccount(accountId)
  res.set('set-cookie', [
    `${SESSION_COOKIE}=${sessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=34560000`,
    `dev_account=${accountId.replace('dev-account-', '')}; SameSite=Lax; Path=/; Max-Age=34560000`,
  ])
  res.redirect(302, '/')
})

app.post('/auth/logout', (req, res) => {
  const sessionId = readCookie(req.headers.cookie, SESSION_COOKIE)
  if (sessionId) sessions.delete(sessionId)
  endSessionSockets(sessionId)
  res.set('set-cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`).status(204).end()
})

app.post('/auth/account/delete', (req, res) => {
  const sessionId = readCookie(req.headers.cookie, SESSION_COOKIE)
  const accountId = (sessionId && sessions.get(sessionId)) || ''
  if (accountId) {
    accounts.delete(accountId)
    for (const [id, key] of sessions) if (key === accountId) sessions.delete(id)
  }
  endSessionSockets(sessionId)
  res.set('set-cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`).status(204).end()
})

function endSessionSockets(sessionId) {
  if (!sessionId) return
  for (const [ws, client] of clients) {
    if (client.sessionId !== sessionId) continue
    client.accountId = ''
    client.sessionId = ''
    send(ws, { type: 'session', account: false })
  }
}

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    connections: wss.clients.size,
    activeListeners: countActiveListeners(),
    words: words.length,
    maxPendingWords: MAX_PENDING_WORDS,
    maxQueuedWordsPerSender: MAX_QUEUED_WORDS_PER_SENDER,
    maxDeliveriesPerWord: MAX_DELIVERIES_PER_WORD,
    receiveCooldownSeconds: RECEIVE_COOLDOWN_MS / 1000,
  })
})

app.get('/api/stats', (_req, res) => {
  const now = Date.now()
  cleanup(now)
  const senderStateValues = [...senderStates.values()]
  res.json({
    activeByCountry: getConnectionsByCountry(),
    activeListeners: countActiveListeners(),
    activeBans: senderStateValues.filter((state) => state.bannedUntil > now).length,
    connections: clients.size,
    dailyMetrics: getDailyMetrics(),
    feedbackWaiting: [...deliveries.values()].filter((delivery) => delivery.expiresAt >= now && !delivery.action).length,
    likesTotal: senderStateValues.reduce((total, state) => total + state.likes, 0),
    maintenanceMode,
    pendingDeliveries: words.reduce((total, word) => total + word.targetDeliveries - word.deliveredTo.size, 0),
    postsLastFiveMinutes: postActivity.length,
    queuedWords: words.length,
    reportsLast24Hours: banReports.length,
    supportPaymentCount: supportPayments.length,
    supportTotalJpy: supportPayments.reduce((total, payment) => total + payment.amount, 0),
    updatedAt: now,
  })
})

app.get('/api/comments', (_req, res) => {
  const now = Date.now()
  for (const comment of comments) {
    if (comment.createdAt < now - COMMENT_IP_RETENTION_MS) comment.ipAddress = 'expired'
  }
  res.json([...comments].sort((left, right) => right.createdAt - left.createdAt).slice(0, 200))
})

app.get('/api/payment-comments', (_req, res) => {
  const now = Date.now()
  for (let index = paymentComments.length - 1; index >= 0; index -= 1) {
    if (paymentComments[index].createdAt < now - PAYMENT_COMMENT_RETENTION_MS) {
      paymentComments.splice(index, 1)
      continue
    }
    if (paymentComments[index].createdAt < now - COMMENT_IP_RETENTION_MS) {
      paymentComments[index].ipAddress = 'expired'
    }
  }
  res.json([...paymentComments].sort((left, right) => right.createdAt - left.createdAt).slice(0, 200))
})

app.post('/api/comment', (req, res) => {
  if (!isAllowedDevelopmentOrigin(req.headers.origin)) return res.status(403).json({ error: 'Comment origin is not allowed' })
  const text = sanitizeComment(req.body?.text)
  const safetyBlock = getSafetyBlock(text)
  if (!text) return res.status(400).json({ error: 'Comment is empty' })
  if (safetyBlock) return res.status(400).json({ error: safetyBlock.message })

  const now = Date.now()
  const ipAddress = clientIp(req)
  const count = comments.filter((comment) => comment.ipAddress === ipAddress && comment.createdAt >= now - COMMENT_WINDOW_MS).length
  if (count >= MAX_COMMENTS_PER_IP_PER_DAY) return res.status(429).json({ error: 'Comment limit reached' })

  comments.push({
    id: randomUUID(),
    body: text,
    country: clientCountry(req),
    ipAddress,
    createdAt: now,
  })
  res.json({ ok: true })
})

app.post('/api/payment-comment', (req, res) => {
  if (!isAllowedDevelopmentOrigin(req.headers.origin)) {
    return res.status(403).json({ error: 'Payment comment origin is not allowed' })
  }
  const text = sanitizeComment(req.body?.text)
  const replyEmail = sanitizeReplyEmail(req.body?.replyEmail)
  const safetyBlock = getSafetyBlock(text)
  if (!text) return res.status(400).json({ error: 'Payment comment is empty' })
  if (safetyBlock) return res.status(400).json({ error: safetyBlock.message })
  if (replyEmail && !REPLY_EMAIL_PATTERN.test(replyEmail)) {
    return res.status(400).json({ error: 'Reply email is invalid' })
  }

  const now = Date.now()
  const ipAddress = clientIp(req)
  const count = paymentComments.filter(
    (comment) => comment.ipAddress === ipAddress && comment.createdAt >= now - COMMENT_WINDOW_MS,
  ).length
  if (count >= MAX_PAYMENT_COMMENTS_PER_IP_PER_DAY) {
    return res.status(429).json({ error: 'Payment comment limit reached' })
  }

  paymentComments.push({
    id: randomUUID(),
    body: text,
    replyEmail: replyEmail || null,
    country: clientCountry(req),
    ipAddress,
    createdAt: now,
  })
  res.json({ ok: true })
})

app.post('/api/maintenance', (req, res) => {
  if (typeof req.body?.active !== 'boolean') {
    res.status(400).json({ error: 'Invalid maintenance state' })
    return
  }
  maintenanceMode = req.body.active
  if (maintenanceMode) {
    for (const ws of clients.keys()) {
      send(ws, { type: 'maintenance' })
      ws.close(1012, 'Maintenance in progress')
    }
  }
  res.json({ active: maintenanceMode })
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
  return SAFETY_RULES.find((rule) => rule.pattern.test(String(value ?? '')))
}

function countActiveListeners() {
  return [...clients.values()].filter((client) => client.active).length
}

function getConnectionsByCountry() {
  const connectionsByCountry = new Map()
  for (const client of clients.values()) {
    const country = client.country || 'unknown'
    connectionsByCountry.set(country, (connectionsByCountry.get(country) || 0) + 1)
  }
  return [...connectionsByCountry.entries()]
    .map(([country, connections]) => ({ country, connections }))
    .sort((left, right) => right.connections - left.connections || left.country.localeCompare(right.country))
}

function jstDay(timestamp) {
  return new Date(timestamp + JST_OFFSET_MS).toISOString().slice(0, 10)
}

function incrementDailyMetric(metric, timestamp = Date.now()) {
  const day = jstDay(timestamp)
  const current = dailyMetrics.get(day) || { day, connections: 0, messages: 0 }
  current[metric] += 1
  dailyMetrics.set(day, current)
}

function getDailyMetrics() {
  return [...dailyMetrics.values()].sort((left, right) => left.day.localeCompare(right.day))
}

function getSenderState(key) {
  if (!senderStates.has(key)) senderStates.set(key, { likes: 0, banLevel: 0, bannedUntil: 0, lastBanAt: 0 })
  return senderStates.get(key)
}

function getAccount(key) {
  if (!accounts.has(key)) accounts.set(key, { likes: 0 })
  return accounts.get(key)
}

function readCookie(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) continue
    if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim()
  }
  return null
}

function accountIdForRequest(req) {
  const sessionId = readCookie(req.headers.cookie, SESSION_COOKIE)
  return (sessionId && sessions.get(sessionId)) || ''
}

function publicWord(word) {
  return {
    id: word.id,
    text: word.text,
    country: word.country,
    createdAt: word.createdAt,
    deliveredCount: word.deliveredTo.size,
    maxDeliveries: word.targetDeliveries,
    likeAvailable: Boolean(word.senderAccountId),
    reportAvailable: true,
  }
}

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload))
}

function sendError(ws, code, message) {
  send(ws, { type: 'error', code, message })
}

function sendSnapshot(ws) {
  const client = clients.get(ws)
  const accountId = client?.accountId || ''
  send(ws, {
    type: 'state',
    words: [],
    activeListeners: countActiveListeners(),
    profile: { likes: accountId ? getAccount(accountId).likes : 0, account: Boolean(accountId) },
  })
}

function cleanup(now) {
  postActivity = postActivity.filter((time) => now - time < POST_ACTIVITY_WINDOW_MS)
  banReports = banReports.filter((report) => now - report.createdAt < 24 * 60 * 60 * 1000)
  const currentDay = Math.floor(now / (24 * 60 * 60 * 1000))
  for (const key of reporterLimits) {
    const day = Number(String(key).split(':').at(-1))
    if (!Number.isFinite(day) || day < currentDay - 1) reporterLimits.delete(key)
  }
  for (const [key, delivery] of deliveries) {
    if (delivery.expiresAt < now) deliveries.delete(key)
  }
  for (const [senderKey, events] of postRateEvents) {
    const recent = events.filter((time) => now - time < RATE_WINDOW_MS)
    if (recent.length) postRateEvents.set(senderKey, recent)
    else postRateEvents.delete(senderKey)
  }
}

function identityKey(client) {
  return client.accountId ? `a:${client.accountId}` : `v:${client.ip}`
}

// The pool is ordered by how long each person has waited, so the first candidate that is
// not the sender is the one who has waited longest. Without that ordering, a single word
// would always land on whoever connected first.
function pickRecipient(available, word) {
  return available.findIndex(
    ([, client]) =>
      client.ip !== word.senderIp && !(word.senderAccountId && client.accountId === word.senderAccountId),
  )
}

function distributeAvailableWords() {
  const now = Date.now()
  // Everyone who can take a word right now, longest wait first. Built once, because the
  // queue can hold far more words than there are people to hand them to.
  const available = [...clients]
    .filter(([, client]) => client.active && now - client.lastReceivedAt >= RECEIVE_COOLDOWN_MS)
    .sort((left, right) => left[1].lastReceivedAt - right[1].lastReceivedAt)

  for (const word of words) {
    if (!available.length) break
    if (word.deliveredTo.size >= MAX_DELIVERIES_PER_WORD) continue

    const index = pickRecipient(available, word)
    // Only the sender is left in the pool. This word waits for somebody else.
    if (index === -1) continue

    const [ws, client] = available[index]
    available.splice(index, 1)
    const recipientKey = identityKey(client)
    word.deliveredTo.add(recipientKey)
    client.lastReceivedAt = now
    deliveries.set(`${word.id}:${recipientKey}`, {
      senderIp: word.senderIp,
      senderAccountId: word.senderAccountId || '',
      expiresAt: now + FEEDBACK_WINDOW_MS,
      action: null,
    })
    send(ws, { type: 'word', word: publicWord(word), activeListeners: countActiveListeners() })
  }
  words = words.filter((word) => word.deliveredTo.size < MAX_DELIVERIES_PER_WORD)
  broadcastStats()
}

function broadcastStats() {
  const payload = { type: 'stats', activeListeners: countActiveListeners(), wordsWaiting: words.length }
  for (const ws of clients.keys()) send(ws, payload)
}

function isRateLimited(senderKey, now = Date.now()) {
  const recent = (postRateEvents.get(senderKey) || []).filter((time) => now - time < RATE_WINDOW_MS)
  postRateEvents.set(senderKey, recent)
  return recent.length >= RATE_LIMIT
}

function recordPostRate(senderKey, now = Date.now()) {
  const recent = (postRateEvents.get(senderKey) || []).filter((time) => now - time < RATE_WINDOW_MS)
  recent.push(now)
  postRateEvents.set(senderKey, recent)
}

wss.on('connection', (ws, req) => {
  if (!isAllowedDevelopmentOrigin(req.headers.origin)) {
    ws.close(1008, 'WebSocket origin is not allowed')
    return
  }
  if (maintenanceMode) {
    send(ws, { type: 'maintenance' })
    ws.close(1012, 'Maintenance in progress')
    return
  }
  const client = {
    id: randomUUID(),
    country: req.headers['cf-ipcountry']?.toString() || 'unknown',
    ip: normalizeVisitorIp(
      req.headers['x-forwarded-for']?.toString().split(',')[0].trim() || req.socket.remoteAddress || randomUUID(),
    ),
    active: true,
    lastReceivedAt: 0,
    accountId: accountIdForRequest(req),
    sessionId: readCookie(req.headers.cookie, SESSION_COOKIE) || '',
  }
  clients.set(ws, client)
  incrementDailyMetric('connections')
  cleanup(Date.now())
  sendSnapshot(ws)
  distributeAvailableWords()

  ws.on('message', (raw) => {
    if (maintenanceMode) {
      send(ws, { type: 'maintenance' })
      ws.close(1012, 'Maintenance in progress')
      return
    }
    if (raw.byteLength > MAX_WEBSOCKET_PAYLOAD_BYTES) {
      sendError(ws, 'payload_too_large', 'Message is too large')
      ws.close(1009, 'Message is too large')
      return
    }
    let payload
    try {
      payload = JSON.parse(raw.toString())
    } catch {
      sendError(ws, 'bad_json', 'メッセージを読み取れませんでした。')
      return
    }

    if (payload?.type === 'presence') {
      client.active = Boolean(payload.active)
      sendSnapshot(ws)
      distributeAvailableWords()
      return
    }

    if (payload?.type === 'feedback') {
      const action = payload.action === 'like' || payload.action === 'ban' ? payload.action : null
      const delivery = deliveries.get(`${payload.wordId}:${identityKey(client)}`)
      if (!action || !delivery || delivery.expiresAt < Date.now()) {
        sendError(ws, 'feedback_expired', 'この言葉への反応期限が過ぎました。')
        return
      }
      if (delivery.action) {
        sendError(ws, 'feedback_already_sent', 'この言葉にはすでに反応しています。')
        return
      }
      if (action === 'like') {
        if (!delivery.senderAccountId) {
          sendError(ws, 'like_unavailable', 'この言葉にはハートを送れません。')
          return
        }
        if (delivery.senderAccountId === client.accountId || delivery.senderIp === client.ip) {
          sendError(ws, 'like_self', '自分の言葉にはハートを送れません。')
          return
        }
        delivery.action = 'like'
        const account = getAccount(delivery.senderAccountId)
        account.likes += 1
        send(ws, { type: 'feedback', wordId: payload.wordId, action })
        for (const [recipient, candidate] of clients) {
          if (candidate.accountId === delivery.senderAccountId) {
            send(recipient, { type: 'posted', profile: { likes: account.likes } })
          }
        }
        return
      }

      const day = Math.floor(Date.now() / (24 * 60 * 60 * 1000))
      const limitKey = `${client.ip}:${day}`
      if (reporterLimits.has(limitKey)) {
        sendError(ws, 'ban_limit_reached', '禁止設定は1日1回までです。')
        return
      }
      reporterLimits.add(limitKey)
      delivery.action = 'ban'
      const now = Date.now()
      banReports.push({ senderIp: delivery.senderIp, reporterIp: client.ip, createdAt: now })
      const reports = banReports.filter((report) => report.senderIp === delivery.senderIp).length
      let bannedUntil = 0
      if (reports >= BAN_REPORT_THRESHOLD) {
        const state = getSenderState(delivery.senderIp)
        const previousLevel = now - state.lastBanAt > BAN_RESET_MS ? 0 : state.banLevel
        state.banLevel = Math.min(previousLevel + 1, BAN_DURATIONS_MS.length)
        state.lastBanAt = now
        state.bannedUntil = now + BAN_DURATIONS_MS[state.banLevel - 1]
        bannedUntil = state.bannedUntil
        words = words.filter((word) => word.senderIp !== delivery.senderIp)
      }
      send(ws, { type: 'feedback', wordId: payload.wordId, action, bannedUntil })
      return
    }

    if (payload?.type !== 'post') {
      sendError(ws, 'unknown_type', '未対応のメッセージ形式です。')
      return
    }

    const now = Date.now()
    cleanup(now)
    const state = getSenderState(client.ip)
    if (state.bannedUntil > now) {
      sendError(ws, 'sender_banned', `この回線からの送信は${new Date(state.bannedUntil).toLocaleDateString('ja-JP')}まで停止されています。`)
      return
    }
    if (isRateLimited(client.ip, now)) {
      sendError(ws, 'rate_limited', '続けて送信するには、少し時間をおいてください。')
      return
    }
    const text = sanitizeText(payload.text)
    const safetyBlock = getSafetyBlock(text) || getSafetyBlock(payload.text)
    if (!text) {
      sendError(ws, 'empty_text', '送信する前に言葉を入力してください。')
      return
    }
    if (safetyBlock) {
      sendError(ws, safetyBlock.code, safetyBlock.message)
      return
    }
    // A word with nobody free to take it is queued, not refused. With one recipient per word
    // everyone online is often still inside the receive cooldown, and Cloudflare queues it too.
    // One sender may not fill the queue, however many words are waiting overall.
    if (words.filter((word) => word.senderIp === client.ip).length >= MAX_QUEUED_WORDS_PER_SENDER) {
      sendError(ws, 'queue_limit_reached', `待機中の言葉が${MAX_QUEUED_WORDS_PER_SENDER}件になりました。届いてから、次の言葉を送ってください。`)
      return
    }
    recordPostRate(client.ip, now)
    const accountLikes = client.accountId ? getAccount(client.accountId).likes : 0
    words = [...words, {
      id: randomUUID(),
      text,
      country: sanitizeText(payload.country || client.country) || 'unknown',
      createdAt: now,
      senderIp: client.ip,
      senderAccountId: client.accountId || '',
      targetDeliveries: MAX_DELIVERIES_PER_WORD,
      deliveredTo: new Set(),
    }].slice(-MAX_PENDING_WORDS)
    postActivity.push(now)
    incrementDailyMetric('messages', now)
    send(ws, { type: 'posted', profile: { likes: accountLikes } })
    distributeAvailableWords()
  })

  ws.on('close', () => {
    clients.delete(ws)
    broadcastStats()
  })
})

server.listen(PORT, () => {
  console.log(`A Word to Someone server running at http://localhost:${PORT}`)
})
