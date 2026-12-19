import { DurableObject } from 'cloudflare:workers'

interface Env {
  ADMIN_ACCESS_AUD?: string
  ADMIN_ACCESS_TEAM_DOMAIN?: string
  ASSETS: Fetcher
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  OAUTH_STATE_SECRET?: string
  ROOM: DurableObjectNamespace<AWordToSomeoneRoom>
  STRIPE_SUPPORT_PAYMENT_LINK_ID?: string
  STRIPE_WEBHOOK_SECRET?: string
}

type GoogleIdTokenPayload = {
  aud?: unknown
  azp?: unknown
  exp?: unknown
  iat?: unknown
  iss?: unknown
  nonce?: unknown
  sub?: unknown
}

type OAuthStateBlob = {
  state: string
  nonce: string
  verifier: string
  exp: number
}

type ClientState = {
  id: string
  country: string
  active: boolean
  lastReceivedAt: number
  // The identity of the line: an IPv4 address, or an IPv6 network prefix.
  ip: string
  // Sockets accepted before this field existed keep their old attachment shape across a
  // deploy, so every read must tolerate undefined rather than assume null.
  accountId?: string | null
  sessionId?: string | null
}

type MessageRow = {
  id: string
  text: string
  country: string
  created_at: number
  sender_ip: string
  sender_account_id: string
  target_deliveries: number
  delivery_count: number
}

type DeliveryRow = {
  sender_ip: string
  sender_account_id: string
  feedback_action: string | null
}

type AccountRow = {
  likes: number
}

type BanRow = {
  report_count: number
  ban_level: number
  banned_until: number
  last_ban_at: number
  last_report_received_at: number
  last_report_sent_at: number
}

type SessionRow = {
  account_id: string
  hard_expires_at: number
}

type CommentRow = {
  id: string
  body: string
  country: string
  ip_address: string
  created_at: number
}

type PaymentCommentRow = CommentRow & {
  reply_email: string | null
}

type StripeCheckoutSession = {
  amount_total?: unknown
  currency?: unknown
  id?: unknown
  payment_link?: unknown
  payment_status?: unknown
}

type StripeWebhookEvent = {
  data?: { object?: StripeCheckoutSession }
  id?: unknown
  type?: unknown
}

type AdminStats = {
  activeByCountry: Array<{ country: string; connections: number }>
  activeListeners: number
  activeBans: number
  connections: number
  dailyMetrics: Array<{ day: string; connections: number; messages: number; supportJpy: number }>
  // Signed-in visitors only. Hearts are counted nowhere else.
  accountStates: Array<{
    accountId: string
    likes: number
    createdAt: number
    lastSeenAt: number
  }>
  // Reports and bans, per line ('ip') or per account ('account').
  banStates: Array<{
    subjectType: string
    subjectId: string
    reportCount: number
    banLevel: number
    bannedUntil: number
    lastBanAt: number
    lastReportReceivedAt: number
    lastReportSentAt: number
  }>
  feedbackWaiting: number
  likesTotal: number
  maintenanceMode: boolean
  pendingDeliveries: number
  postsLastFiveMinutes: number
  queuedWords: number
  reportsLast24Hours: number
  supportPaymentCount: number
  supportTotalJpy: number
  updatedAt: number
}

type AccessJwtHeader = {
  alg?: string
  kid?: string
}

type AccessJwtPayload = {
  aud?: string | string[]
  exp?: number
}

type AccessKey = JsonWebKey & { kid?: string }

const PUBLIC_HOST = 'a-word-to-someone.studio-orionn.com'
const ADMIN_HOST = 'admin.a-word-to-someone.studio-orionn.com'
const ACCESS_KEY_CACHE_MS = 60 * 60 * 1000
const MAINTENANCE_CACHE_MS = 5000
const JST_OFFSET_MS = 9 * 60 * 60 * 1000
let accessKeyCache: { keys: AccessKey[]; fetchedAt: number } | null = null
let maintenanceCache: { active: boolean; checkedAt: number } | null = null
let googleKeyCache: { keys: AccessKey[]; fetchedAt: number } | null = null
let googleKeyRefetchedAt = 0
const GOOGLE_KEY_REFETCH_MS = 5 * 60 * 1000
function maintenancePage(request: Request) {
  const acceptsJapanese = /^ja(?:[-,;]|$)/.test(request.headers.get('accept-language')?.trim().toLowerCase() || '')
  const language = acceptsJapanese ? 'ja' : 'en'
  const title = acceptsJapanese ? 'メンテナンス中' : 'Maintenance in progress'
  const heading = acceptsJapanese ? 'ただいまメンテナンス中です' : 'Maintenance in progress'
  const message = acceptsJapanese ? 'しばらくしてから、もう一度お試しください。' : 'Please try again a little later.'

  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{margin:0;min-height:100svh;display:grid;place-items:center;background:#050505;color:#f4f4f1;font-family:system-ui,sans-serif;text-align:center}main{padding:24px}h1{margin:0;font-size:32px}p{margin:12px 0 0;color:#aaa9a4}</style></head><body><main><h1>${heading}</h1><p>${message}</p></main></body></html>`
}

type IncomingPayload =
  | { type: 'presence'; active: boolean }
  | { type: 'post'; text?: unknown; country?: unknown }
  // No target is accepted from the client: the server resolves it from the delivery receipt.
  | { type: 'feedback'; action?: unknown; wordId?: unknown }

type AttachedWebSocket = WebSocket & {
  serializeAttachment: (attachment: ClientState) => void
  deserializeAttachment: () => ClientState | undefined
}

const MAX_PENDING_WORDS = 1_000
// How many undelivered words one sender may hold in the queue at once.
const MAX_QUEUED_WORDS_PER_SENDER = 30
// One word reaches exactly one person. This is the whole delivery rule.
const MAX_DELIVERIES_PER_WORD = 1
const RECEIVE_COOLDOWN_MS = 30_000
const POST_ACTIVITY_WINDOW_MS = 5 * 60 * 1000
const MAX_TEXT_LENGTH = 220
const MAX_COMMENT_LENGTH = 800
const MAX_HTTP_BODY_BYTES = 4_096
const MAX_WEBSOCKET_PAYLOAD_BYTES = 2_048
const BAN_REPORT_THRESHOLD = 5
const BAN_RESET_MS = 30 * 24 * 60 * 60 * 1000
const BAN_DURATIONS_MS = [3, 7, 14, 30].map((days) => days * 24 * 60 * 60 * 1000)
const COMMENT_WINDOW_MS = 24 * 60 * 60 * 1000
const MAX_COMMENTS_PER_IP_PER_DAY = 3
const MAX_PAYMENT_COMMENTS_PER_IP_PER_DAY = 2
const COMMENT_RETENTION_MS = 180 * 24 * 60 * 60 * 1000
const PAYMENT_COMMENT_RETENTION_MS = 180 * 24 * 60 * 60 * 1000
const CLEANUP_ALARM_MS = 24 * 60 * 60 * 1000
// How long a received word can still be reacted to, and therefore how long its delivery
// receipt is kept.
const FEEDBACK_WINDOW_MS = 24 * 60 * 60 * 1000
const MAX_LIKES_PER_RECIPIENT_PER_DAY = 60
// Bumping this drops and recreates the identity tables once, on the next start.
const IDENTITY_SCHEMA_VERSION = 2
// Browsers cap cookies at 400 days, so that is the ceiling for "stay signed in".
const SESSION_ABSOLUTE_MS = 400 * 24 * 60 * 60 * 1000
const SESSION_IDLE_MS = 90 * 24 * 60 * 60 * 1000
const MAX_SESSIONS_PER_ACCOUNT = 10
const SESSION_COOKIE = '__Host-aw_session'
const OAUTH_COOKIE = '__Host-aw_oauth'
const OAUTH_TTL_MS = 10 * 60 * 1000
const MAX_REPLY_EMAIL_LENGTH = 254
const MAX_STRIPE_WEBHOOK_BODY_BYTES = 256 * 1024
const STRIPE_SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000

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
      /\b(?:password|passwd|passcode|pin|otp|mfa|2fa|api[_-]?key|access[_-]?key|secret|token|bearer|jwt|oauth|cookie|session[_-]?id|private[_-]?key|ssh[_-]?key|recovery[_-]?code|seed[_-]?phrase|mnemonic|credit[_-]?card|card[_-]?number|cvv|cvc|iban|swift|routing[_-]?number|ssn|social[_-]?security|my[_-]?number|passport|driver'?s?[_-]?license)\b|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:\u30d1\u30b9\u30ef\u30fc\u30c9|\u6697\u8a3c\u756a\u53f7|\u8a8d\u8a3c\u30b3\u30fc\u30c9|\u30ef\u30f3\u30bf\u30a4\u30e0\u30d1\u30b9\u30ef\u30fc\u30c9|\u79d8\u5bc6\u9375|\u30a2\u30af\u30bb\u30b9\u30c8\u30fc\u30af\u30f3|\u30af\u30ec\u30b8\u30c3\u30c8\u30ab\u30fc\u30c9|\u30ab\u30fc\u30c9\u756a\u53f7|\u30de\u30a4\u30ca\u30f3\u30d0\u30fc|\u65c5\u5238\u756a\u53f7|\u904b\u8ee2\u514d\u8a31\u8a3c\u756a\u53f7)/i,
  },
  {
    code: 'dangerous_content_blocked',
    message: '安全上の理由から送信できない内容です。',
    pattern:
      /(?:\b(?:kill(?:yourself|you|him|her|them)?|murder|rape|sexual(?:assault|abuse)|child(?:sexualabuse|porn(?:ography)?)|bombthreat|shoot(?:up)?|schoolshooting|terror(?:ist)?attack|suicidemethod|selfharmmethod)\b|(?:howto|make|build|buy).{0,16}(?:bomb|explosive|weapon)|(?:scam|fraud|phishing|impersonation).{0,16}(?:howto|method|guide)|(?:\u6bba\u3059|\u6bba\u3057\u3066\u3084\u308b|\u6bba\u5bb3\u4e88\u544a|\u6b7b\u306d|\u81ea\u6bba\u3057\u308d|\u81ea\u6bba(?:\u306e)?(?:\u65b9\u6cd5|\u3084\u308a\u65b9|\u624b\u9806)|\u81ea\u50b7\u3057\u308d|\u81ea\u50b7(?:\u306e)?(?:\u65b9\u6cd5|\u3084\u308a\u65b9|\u624b\u9806)|\u7206\u7834\u4e88\u544a|\u8972\u6483\u4e88\u544a|\u7206\u5f3e(?:\u306e)?(?:\u4f5c\u308a\u65b9|\u4f5c\u308b|\u88fd\u9020)|\u7206\u7834(?:\u306e)?(?:\u4f5c\u308a\u65b9|\u65b9\u6cd5)|\u9283(?:\u306e)?(?:\u4f5c\u308a\u65b9|\u5165\u624b)|\u5f37\u59e6|\u30ec\u30a4\u30d7|\u6027\u7684\u640d\u53d6|\u5150\u7ae5\u30dd\u30eb\u30ce|\u8a50\u6b3a(?:\u306e)?(?:\u65b9\u6cd5|\u30de\u30cb\u30e5\u30a2\u30eb)|\u30d5\u30a3\u30c3\u30b7\u30f3\u30b0(?:\u306e)?(?:\u65b9\u6cd5|\u30de\u30cb\u30e5\u30a2\u30eb)|\u306a\u308a\u3059\u307e\u3057(?:\u306e)?(?:\u65b9\u6cd5|\u30de\u30cb\u30e5\u30a2\u30eb)|\u53e3\u5ea7\u58f2\u8cb7))/i,
  },
  {
    code: 'code_blocked',
    message: 'コード、コマンド、攻撃に使われる可能性がある文字列は送信できません。',
    pattern:
      /<\s*\/?\s*(?:script|iframe|object|embed|link|meta|img|svg|form|input|style)\b|on\w+\s*=|\b(?:eval|Function|setTimeout|setInterval|fetch|XMLHttpRequest|document\.cookie|localStorage|sessionStorage)\s*\(|\b(?:curl|wget|powershell|pwsh|cmd\.exe|bash|sh|python|perl|ruby|node|npm|npx|ssh|scp|sudo|chmod|chown|rm\s+-rf|del\s+\/|format\s+[a-z]:|reg\s+add|DROP\s+TABLE|UNION\s+SELECT|INSERT\s+INTO|DELETE\s+FROM)\b/i,
  },
]

function createId() {
  return crypto.randomUUID()
}

function sanitizeText(value: unknown) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/[\p{Cc}\u200b-\u200f\u2060\ufeff]/gu, (char) => (char === '\n' ? '\n' : ''))
    .trim()
    .slice(0, MAX_TEXT_LENGTH)
}

function sanitizeComment(value: unknown) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\p{Cc}\u200b-\u200f\u2060\ufeff]/gu, (char) => (char === '\n' ? '\n' : ''))
    .trim()
    .slice(0, MAX_COMMENT_LENGTH)
}

function sanitizeReplyEmail(value: unknown) {
  return String(value ?? '').trim().toLowerCase().slice(0, MAX_REPLY_EMAIL_LENGTH)
}

function isValidReplyEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i.test(value)
}

function getSafetyBlock(value: unknown) {
  const text = String(value ?? '')
    .normalize('NFKC')
    .replace(/[\p{Cc}\u200b-\u200f\u2060\ufeff]/gu, '')
    .toLowerCase()
  const compact = text.replace(/\s+/g, '')
  return SAFETY_RULES.find((rule) => rule.pattern.test(text) || rule.pattern.test(compact))
}

function isBridgePayload(value: unknown): value is IncomingPayload {
  return Boolean(value && typeof value === 'object' && 'type' in value)
}

function countryFromRequest(request: Request) {
  const country = request.cf?.country
  if (typeof country === 'string' && country.trim()) return country.trim().toUpperCase()
  return request.headers.get('cf-ipcountry')?.trim().toUpperCase() || 'unknown'
}

function jstDay(timestamp: number) {
  return new Date(timestamp + JST_OFFSET_MS).toISOString().slice(0, 10)
}

function ipFromRequest(request: Request) {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local-development'
  )
}

function expandIpv6(address: string) {
  const halves = address.split('::')
  if (halves.length > 2) return null

  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  // Anything that is not a plain hex group means this is not an address we can shorten
  // safely, and merging two unrelated visitors would be worse than keeping them apart.
  if (![...head, ...tail].every((group) => /^[0-9a-f]{1,4}$/.test(group))) return null
  if (halves.length === 1) return head.length === 8 ? head : null

  const missing = 8 - head.length - tail.length
  if (missing < 1) return null
  return [...head, ...Array<string>(missing).fill('0'), ...tail]
}

// Windows, iOS and Android all rotate the lower half of an IPv6 address for privacy, by
// default about once a day. Only the network prefix stays with the connection, so hashing
// the whole address would hand the same visitor a new identity every day and drop their
// likes and their ban with it. IPv4 already gives one address per line.
function visitorAddress(ip: string) {
  const address = ip.trim().toLowerCase()
  if (!address.includes(':')) return address

  const mapped = address.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (mapped) return mapped[1]

  const groups = expandIpv6(address)
  if (!groups) return address
  // Leading zeros are optional in IPv6 text, so the same prefix must not produce two keys.
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')}::/64`
}

function isSameOriginRequest(request: Request, url: URL) {
  const origin = request.headers.get('origin')
  return origin === url.origin
}

function isWebSocketUpgrade(request: Request) {
  return request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
}

function hasAllowedContentType(request: Request) {
  return request.headers.get('content-type')?.toLowerCase().startsWith('application/json') === true
}

function hasAllowedBodySize(request: Request) {
  const contentLength = request.headers.get('content-length')
  if (!contentLength) return true
  const parsed = Number(contentLength)
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_HTTP_BODY_BYTES
}

function isSensitivePath(pathname: string) {
  const normalized = pathname.toLowerCase()
  const segments = normalized.split('/').filter(Boolean)
  if (segments.some((segment) => segment.startsWith('.'))) return true
  if (segments.includes('node_modules') || segments.includes('worker') || segments.includes('server') || segments.includes('src')) {
    return true
  }
  return /(?:^|\/)(?:package(?:-lock)?\.json|wrangler\.jsonc|tsconfig(?:\.[^/]+)?\.json|vite\.config\.[^/]+|\.env(?:\.[^/]+)?|security\.md)$/i.test(pathname)
}

function securityHeaders(headers?: HeadersInit, admin = false) {
  const result = new Headers(headers)
  result.set('content-security-policy', "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; connect-src 'self' wss://a-word-to-someone.studio-orionn.com")
  result.set('cross-origin-embedder-policy', 'require-corp')
  result.set('cross-origin-opener-policy', 'same-origin')
  result.set('cross-origin-resource-policy', 'same-origin')
  result.set('permissions-policy', 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)')
  result.set('referrer-policy', 'no-referrer')
  result.set('strict-transport-security', 'max-age=31536000; includeSubDomains')
  result.set('x-content-type-options', 'nosniff')
  result.set('x-frame-options', 'DENY')
  if (admin) result.set('cache-control', 'no-store')
  return result
}

function securedResponse(response: Response, admin = false) {
  if (response.webSocket) return response
  const headers = securityHeaders(response.headers, admin)
  const contentType = headers.get('content-type')?.toLowerCase() ?? ''
  if (admin || contentType.includes('application/json')) {
    headers.set('cache-control', 'no-store')
  } else if (contentType.includes('text/html')) {
    headers.set('cache-control', 'public, max-age=300')
  } else if (contentType.includes('text/css') || contentType.includes('javascript')) {
    headers.set('cache-control', 'public, max-age=31536000, immutable')
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function securedJson(value: unknown, init?: ResponseInit, admin = false) {
  const headers = securityHeaders(init?.headers, admin)
  headers.set('cache-control', 'no-store')
  return Response.json(value, { ...init, headers })
}

function securedText(value: string, init?: ResponseInit, admin = false) {
  const headers = securityHeaders(init?.headers, admin)
  if (!headers.has('cache-control')) headers.set('cache-control', 'no-store')
  return new Response(value, { ...init, headers })
}

function sqlRows<T extends Record<string, unknown>>(cursor: unknown) {
  return Array.from(cursor as Iterable<T>)
}

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false

  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  }
  return difference === 0
}

async function verifyStripeWebhookSignature(body: string, signatureHeader: string | null, secret: string) {
  if (!signatureHeader) return false

  const parts = signatureHeader.split(',').map((part) => {
    const [key, value] = part.trim().split('=')
    return { key, value }
  })
  const timestamp = parts.find((part) => part.key === 't')?.value
  const signatures = parts
    .filter((part) => part.key === 'v1')
    .map((part) => part.value)
    .filter((value): value is string => Boolean(value))
  const timestampSeconds = Number(timestamp)

  if (
    !Number.isSafeInteger(timestampSeconds) ||
    Math.abs(Date.now() - timestampSeconds * 1000) > STRIPE_SIGNATURE_TOLERANCE_MS ||
    signatures.length === 0
  ) {
    return false
  }

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(timestamp + '.' + body),
  )
  const expected = Array.from(
    new Uint8Array(signature),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('')

  return signatures.some((candidate) => constantTimeEqual(candidate, expected))
}

function isPaidJpySupportSession(session: StripeCheckoutSession | undefined, paymentLinkId: string) {
  return (
    typeof session?.id === 'string' &&
    typeof session.amount_total === 'number' &&
    Number.isSafeInteger(session.amount_total) &&
    session.amount_total > 0 &&
    typeof session.currency === 'string' &&
    session.currency.toLowerCase() === 'jpy' &&
    session.payment_status === 'paid' &&
    session.payment_link === paymentLinkId
  )
}

function decodeBase64Url(value: string) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0))
}

function decodeJwtPart<T>(value: string) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value))) as T
}

function encodeBase64Url(bytes: Uint8Array) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function randomToken(byteLength = 32) {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)))
}

function toHex(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function hmacHex(secret: string, value: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return toHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value)))
}

async function sha256Hex(value: string) {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
}

// Cookies are parsed by hand because the runtime has no cookie API. A name that appears
// twice with different values is treated as absent: "first wins" versus "last wins" differs
// between implementations, and guessing wrong is an authentication bug.
function readCookie(request: Request, name: string) {
  const header = request.headers.get('cookie')
  if (!header) return null

  const found: string[] = []
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) continue
    if (part.slice(0, separator).trim() !== name) continue
    found.push(part.slice(separator + 1).trim())
  }
  if (found.length !== 1) return found.length > 1 && new Set(found).size === 1 ? found[0] : null
  return found[0]
}

function cookieHeader(name: string, value: string, maxAgeSeconds: number) {
  return `${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`
}

function clearCookieHeader(name: string) {
  return `${name}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`
}

// The OAuth handshake values live in a signed cookie rather than a table, so a login never
// touches the single Durable Object. Signing is enough: the contents are the visitor's own
// ephemeral secrets, so there is nothing to hide from them.
async function signOAuthState(secret: string, blob: OAuthStateBlob) {
  const encoded = encodeBase64Url(new TextEncoder().encode(JSON.stringify(blob)))
  return `${encoded}.${await hmacHex(secret, encoded)}`
}

async function readOAuthState(secret: string, cookieValue: string | null) {
  if (!cookieValue) return null
  const separator = cookieValue.lastIndexOf('.')
  if (separator < 1) return null

  const encoded = cookieValue.slice(0, separator)
  const signature = cookieValue.slice(separator + 1)
  if (!constantTimeEqual(signature, await hmacHex(secret, encoded))) return null

  try {
    const blob = JSON.parse(new TextDecoder().decode(decodeBase64Url(encoded))) as OAuthStateBlob
    if (typeof blob?.state !== 'string' || typeof blob.nonce !== 'string' || typeof blob.verifier !== 'string') return null
    if (typeof blob.exp !== 'number' || blob.exp <= Date.now()) return null
    return blob
  } catch {
    return null
  }
}

// Deliberately separate from getAccessKeys: that cache is not keyed by issuer, so sharing it
// would let a Cloudflare Access key satisfy a Google token or the reverse.
async function getGoogleKey(kid: string) {
  const fresh = googleKeyCache && Date.now() - googleKeyCache.fetchedAt < ACCESS_KEY_CACHE_MS
  if (fresh) {
    const cached = googleKeyCache?.keys.find((key) => key.kid === kid)
    if (cached) return cached
    // Google rotates signing keys, so a miss must be able to refetch before the cache
    // expires. Rate limited so unknown kids cannot be used to hammer Google through us.
    if (Date.now() - googleKeyRefetchedAt < GOOGLE_KEY_REFETCH_MS) return null
  }

  googleKeyRefetchedAt = Date.now()
  const response = await fetch('https://www.googleapis.com/oauth2/v3/certs')
  if (!response.ok) throw new Error('Could not load Google signing keys')
  const body = (await response.json()) as { keys?: AccessKey[] }
  googleKeyCache = { keys: body.keys ?? [], fetchedAt: Date.now() }
  return googleKeyCache.keys.find((key) => key.kid === kid) ?? null
}

async function verifyGoogleIdToken(idToken: string, clientId: string, expectedNonce: string) {
  const [encodedHeader, encodedPayload, encodedSignature, ...rest] = idToken.split('.')
  if (!encodedHeader || !encodedPayload || !encodedSignature || rest.length) return null

  const header = decodeJwtPart<AccessJwtHeader>(encodedHeader)
  const payload = decodeJwtPart<GoogleIdTokenPayload>(encodedPayload)
  if (header.alg !== 'RS256' || !header.kid) return null

  const jwk = await getGoogleKey(header.kid)
  if (!jwk) return null

  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
  const verified = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    decodeBase64Url(encodedSignature),
    new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
  )
  if (!verified) return null

  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') return null
  if (payload.aud !== clientId) return null
  if (typeof payload.azp === 'string' && payload.azp !== clientId) return null
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) return null
  if (typeof payload.iat !== 'number' || payload.iat * 1000 > Date.now() + 300_000) return null
  if (typeof payload.nonce !== 'string' || !constantTimeEqual(payload.nonce, expectedNonce)) return null
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 255) return null

  return payload.sub
}

async function getAccessKeys(teamDomain: string) {
  if (accessKeyCache && Date.now() - accessKeyCache.fetchedAt < ACCESS_KEY_CACHE_MS) {
    return accessKeyCache.keys
  }

  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`)
  if (!response.ok) throw new Error('Could not load Cloudflare Access signing keys')
  const body = (await response.json()) as { keys?: AccessKey[] }
  const keys = body.keys ?? []
  accessKeyCache = { keys, fetchedAt: Date.now() }
  return keys
}

// Every /auth response sets cookies, and building them through securedResponse risks the
// two Set-Cookie headers being folded into one. They are assembled directly instead.
function authResponse(status: number, cookies: string[], location?: string) {
  const headers = securityHeaders()
  headers.set('cache-control', 'no-store')
  if (location) headers.set('location', location)
  for (const cookie of cookies) headers.append('set-cookie', cookie)
  return new Response(null, { status, headers })
}

function authRedirect(cookies: string[], target: string) {
  return authResponse(302, cookies, target)
}

function isAuthConfigured(env: Env) {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.OAUTH_STATE_SECRET)
}

async function handleAuthRoute(request: Request, url: URL, env: Env): Promise<Response> {
  if (!isAuthConfigured(env)) {
    return securedJson({ ok: false, error: 'Sign-in is not configured' }, { status: 503 })
  }
  // Hard-coded rather than derived from the request: a Host-controlled origin must never
  // become an input to the OAuth flow, and Google matches the redirect URI exactly.
  const redirectUri = `https://${PUBLIC_HOST}/auth/google/callback`
  const homeUrl = `https://${PUBLIC_HOST}/`

  if (url.pathname === '/auth/google/start') {
    if (request.method !== 'GET') return securedText('Method not allowed', { status: 405 })

    const blob: OAuthStateBlob = {
      state: randomToken(),
      nonce: randomToken(),
      verifier: randomToken(),
      exp: Date.now() + OAUTH_TTL_MS,
    }
    const challenge = encodeBase64Url(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(blob.verifier))),
    )
    const authorize = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    authorize.searchParams.set('client_id', env.GOOGLE_CLIENT_ID as string)
    authorize.searchParams.set('redirect_uri', redirectUri)
    authorize.searchParams.set('response_type', 'code')
    // openid alone yields the subject id and nothing else: no email, name or picture.
    authorize.searchParams.set('scope', 'openid')
    authorize.searchParams.set('state', blob.state)
    authorize.searchParams.set('nonce', blob.nonce)
    authorize.searchParams.set('code_challenge', challenge)
    authorize.searchParams.set('code_challenge_method', 'S256')
    authorize.searchParams.set('prompt', 'select_account')

    const cookie = cookieHeader(
      OAUTH_COOKIE,
      await signOAuthState(env.OAUTH_STATE_SECRET as string, blob),
      Math.floor(OAUTH_TTL_MS / 1000),
    )
    return authRedirect([cookie], authorize.toString())
  }

  if (url.pathname === '/auth/google/callback') {
    if (request.method !== 'GET') return securedText('Method not allowed', { status: 405 })
    const clearOAuth = clearCookieHeader(OAUTH_COOKIE)

    if (url.searchParams.get('error')) {
      return authRedirect([clearOAuth], `${homeUrl}?login=denied`)
    }

    const blob = await readOAuthState(env.OAUTH_STATE_SECRET as string, readCookie(request, OAUTH_COOKIE))
    const state = url.searchParams.get('state') ?? ''
    if (!blob || !constantTimeEqual(state, blob.state)) {
      return authRedirect([clearOAuth], `${homeUrl}?login=failed`)
    }

    const code = url.searchParams.get('code') ?? ''
    if (!code || code.length > 2048) {
      return authRedirect([clearOAuth], `${homeUrl}?login=failed`)
    }

    let idToken = ''
    try {
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: env.GOOGLE_CLIENT_ID as string,
          client_secret: env.GOOGLE_CLIENT_SECRET as string,
          redirect_uri: redirectUri,
          code_verifier: blob.verifier,
        }),
        signal: AbortSignal.timeout(8000),
      })
      if (!tokenResponse.ok) {
        // A double-submitted callback fails here because Google burns the code on first
        // use. If the visitor already holds a session, that is what happened.
        if (readCookie(request, SESSION_COOKIE)) return authRedirect([clearOAuth], homeUrl)
        return authRedirect([clearOAuth], `${homeUrl}?login=failed`)
      }
      const tokenBody = (await tokenResponse.json()) as { id_token?: unknown }
      // The access token is deliberately discarded and never stored: with scope=openid
      // there is nothing it could usefully fetch.
      idToken = typeof tokenBody.id_token === 'string' ? tokenBody.id_token : ''
    } catch {
      return authRedirect([clearOAuth], `${homeUrl}?login=failed`)
    }

    if (!idToken) return authRedirect([clearOAuth], `${homeUrl}?login=failed`)

    let subject: string | null = null
    try {
      subject = await verifyGoogleIdToken(idToken, env.GOOGLE_CLIENT_ID as string, blob.nonce)
    } catch {
      subject = null
    }
    if (!subject) return authRedirect([clearOAuth], `${homeUrl}?login=failed`)

    // Google's subject id is stored as-is. It is opaque and scoped to this application, so
    // it cannot be used to look the person up anywhere else, and keeping it unhashed means
    // there is no secret whose loss would orphan every account.
    const accountId = `google:${subject}`
    const sessionSecret = randomToken()
    const sessionId = await sha256Hex(sessionSecret)

    const id = env.ROOM.idFromName('global')
    const created = await env.ROOM.get(id).fetch(
      new Request('https://a-word-to-someone.internal/auth/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accountId, sessionId }),
      }),
    )
    if (!created.ok) return authRedirect([clearOAuth], `${homeUrl}?login=failed`)

    return authRedirect(
      [clearOAuth, cookieHeader(SESSION_COOKIE, sessionSecret, Math.floor(SESSION_ABSOLUTE_MS / 1000))],
      homeUrl,
    )
  }

  if (url.pathname === '/auth/logout' || url.pathname === '/auth/account/delete') {
    if (request.method !== 'POST') return securedText('Method not allowed', { status: 405 })
    if (!isSameOriginRequest(request, url)) return securedText('Invalid request', { status: 400 })

    const sessionSecret = readCookie(request, SESSION_COOKIE)
    const clearSession = clearCookieHeader(SESSION_COOKIE)
    if (!sessionSecret) return authResponse(204, [clearSession])

    const id = env.ROOM.idFromName('global')
    await env.ROOM.get(id).fetch(
      new Request(`https://a-word-to-someone.internal${url.pathname}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: await sha256Hex(sessionSecret) }),
      }),
    )
    return authResponse(204, [clearSession])
  }

  return securedText('Not found', { status: 404 })
}

async function hasAdminAccess(request: Request, env: Env) {
  if (!env.ADMIN_ACCESS_AUD || !env.ADMIN_ACCESS_TEAM_DOMAIN) return false
  const token = request.headers.get('cf-access-jwt-assertion')
  if (!token) return false

  const [encodedHeader, encodedPayload, encodedSignature, ...rest] = token.split('.')
  if (!encodedHeader || !encodedPayload || !encodedSignature || rest.length) return false

  try {
    const header = decodeJwtPart<AccessJwtHeader>(encodedHeader)
    const payload = decodeJwtPart<AccessJwtPayload>(encodedPayload)
    if (header.alg !== 'RS256' || !header.kid || !payload.exp || payload.exp * 1000 <= Date.now()) return false

    const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    if (!audience.includes(env.ADMIN_ACCESS_AUD)) return false

    const jwk = (await getAccessKeys(env.ADMIN_ACCESS_TEAM_DOMAIN)).find((key) => key.kid === header.kid)
    if (!jwk) return false
    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    return crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      decodeBase64Url(encodedSignature),
      new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
    )
  } catch {
    return false
  }
}

async function getMaintenanceMode(env: Env) {
  // Without this, every request, including each static asset of a page load, costs one
  // Durable Object round trip. Switching maintenance on therefore takes effect within
  // MAINTENANCE_CACHE_MS for page loads; websockets and the room itself are never cached.
  if (maintenanceCache && Date.now() - maintenanceCache.checkedAt < MAINTENANCE_CACHE_MS) {
    return maintenanceCache.active
  }

  const id = env.ROOM.idFromName('global')
  const response = await env.ROOM.get(id).fetch('https://a-word-to-someone.internal/maintenance/status')
  const body = (await response.json()) as { active?: boolean }
  const active = body.active === true
  maintenanceCache = { active, checkedAt: Date.now() }
  return active
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url)

    if (isSensitivePath(url.pathname)) {
      return securedText('Not found', { status: 404 })
    }

    if (url.hostname === ADMIN_HOST) {
      if (!env.ADMIN_ACCESS_AUD || !env.ADMIN_ACCESS_TEAM_DOMAIN) {
        return securedJson({ error: 'Admin access is not configured' }, { status: 503 }, true)
      }
      if (!(await hasAdminAccess(request, env))) {
        return securedJson({ error: 'Admin access is required' }, { status: 401 }, true)
      }

      if (url.pathname === '/api/stats' || url.pathname === '/api/maintenance' || url.pathname === '/api/comments' || url.pathname === '/api/payment-comments') {
        if (url.pathname === '/api/stats' || url.pathname === '/api/comments' || url.pathname === '/api/payment-comments') {
          if (request.method !== 'GET') return securedText('Method not allowed', { status: 405 }, true)
        } else if (request.method !== 'POST' || !hasAllowedContentType(request) || !hasAllowedBodySize(request) || !isSameOriginRequest(request, url)) {
          return securedText('Invalid admin request', { status: 400 }, true)
        }
        const internalUrl = new URL(request.url)
        internalUrl.pathname =
          url.pathname === '/api/stats'
            ? '/admin/stats'
            : url.pathname === '/api/maintenance'
              ? '/admin/maintenance'
              : url.pathname === '/api/payment-comments'
                ? '/admin/payment-comments'
                : '/admin/comments'
        const id = env.ROOM.idFromName('global')
        const response = await env.ROOM.get(id).fetch(new Request(internalUrl, request))
        // A maintenance switch has to be visible to this isolate right away.
        if (url.pathname === '/api/maintenance') maintenanceCache = null
        return securedResponse(response, true)
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return securedText('Method not allowed', { status: 405 }, true)
      }
      return securedResponse(await env.ASSETS.fetch(request), true)
    }

    if (url.hostname === PUBLIC_HOST && url.pathname === '/api/stripe/webhook') {
      if (request.method !== 'POST') return securedText('Method not allowed', { status: 405 })
      if (!env.STRIPE_WEBHOOK_SECRET || !env.STRIPE_SUPPORT_PAYMENT_LINK_ID) {
        return securedText('Stripe webhook is not configured', { status: 503 })
      }

      const body = await request.text()
      if (new TextEncoder().encode(body).byteLength > MAX_STRIPE_WEBHOOK_BODY_BYTES) {
        return securedText('Request body too large', { status: 413 })
      }
      const isValid = await verifyStripeWebhookSignature(
        body,
        request.headers.get('stripe-signature'),
        env.STRIPE_WEBHOOK_SECRET,
      )
      if (!isValid) return securedText('Invalid Stripe signature', { status: 400 })

      let event: StripeWebhookEvent
      try {
        event = JSON.parse(body) as StripeWebhookEvent
      } catch {
        return securedText('Invalid webhook body', { status: 400 })
      }

      if (
        (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') &&
        isPaidJpySupportSession(event.data?.object, env.STRIPE_SUPPORT_PAYMENT_LINK_ID)
      ) {
        const id = env.ROOM.idFromName('global')
        const response = await env.ROOM.get(id).fetch(new Request(
          'https://a-word-to-someone.internal/stripe/support-payment',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              amount: event.data?.object?.amount_total,
              createdAt: Date.now(),
              currency: event.data?.object?.currency,
              eventId: event.id,
              paymentId: event.data?.object?.id,
            }),
          },
        ))
        if (!response.ok) return securedText('Unable to record support payment', { status: 500 })
      }

      return securedText('ok')
    }

    if (url.pathname === '/api/comment') {
      if (request.method !== 'POST') return securedText('Method not allowed', { status: 405 })
      if (!hasAllowedContentType(request) || !hasAllowedBodySize(request) || !isSameOriginRequest(request, url)) {
        return securedText('Invalid comment request', { status: 400 })
      }
      if (await getMaintenanceMode(env)) {
        return securedJson({ error: 'Maintenance in progress' }, { status: 503 })
      }
      const internalUrl = new URL(request.url)
      internalUrl.pathname = '/comment'
      const headers = new Headers(request.headers)
      headers.set('x-a-word-to-someone-client-ip', ipFromRequest(request))
      headers.set('x-a-word-to-someone-country', countryFromRequest(request))
      const body = await request.text()
      if (new TextEncoder().encode(body).byteLength > MAX_HTTP_BODY_BYTES) {
        return securedText('Request body too large', { status: 413 })
      }
      const id = env.ROOM.idFromName('global')
      return securedResponse(await env.ROOM.get(id).fetch(
        new Request(internalUrl, {
          method: request.method,
          headers,
          body,
        }),
      ))
    }

    if (url.pathname === '/api/payment-comment') {
      if (request.method !== 'POST') return securedText('Method not allowed', { status: 405 })
      if (!hasAllowedContentType(request) || !hasAllowedBodySize(request) || !isSameOriginRequest(request, url)) {
        return securedText('Invalid payment comment request', { status: 400 })
      }
      if (await getMaintenanceMode(env)) {
        return securedJson({ error: 'Maintenance in progress' }, { status: 503 })
      }
      const internalUrl = new URL(request.url)
      internalUrl.pathname = '/payment-comment'
      const headers = new Headers(request.headers)
      headers.set('x-a-word-to-someone-client-ip', ipFromRequest(request))
      headers.set('x-a-word-to-someone-country', countryFromRequest(request))
      const body = await request.text()
      if (new TextEncoder().encode(body).byteLength > MAX_HTTP_BODY_BYTES) {
        return securedText('Request body too large', { status: 413 })
      }
      const id = env.ROOM.idFromName('global')
      return securedResponse(await env.ROOM.get(id).fetch(
        new Request(internalUrl, { method: request.method, headers, body }),
      ))
    }

    // Hashed asset files are useless on their own and the maintenance page links none of
    // them, so they are served without asking the room whether maintenance is on.
    if (!url.pathname.startsWith('/assets/') && (await getMaintenanceMode(env))) {
      if (url.pathname === '/health') {
        return securedJson({ ok: true, maintenance: true })
      }
      if (url.pathname === '/ws') {
        return securedText('Maintenance in progress', { status: 503 })
      }
      return securedText(maintenancePage(request), {
        status: 503,
        headers: { 'content-type': 'text/html; charset=UTF-8', 'cache-control': 'no-store' },
      })
    }

    if (url.pathname.startsWith('/auth/')) {
      return handleAuthRoute(request, url, env)
    }

    if (url.pathname === '/ws') {
      // This request is forwarded to the room untouched, so the room reads the session
      // cookie itself. Never inject an identity header here: a client could send it too.
      if (!isWebSocketUpgrade(request) || !isSameOriginRequest(request, url)) {
        return securedText('WebSocket origin is not allowed', { status: 403 })
      }
      const id = env.ROOM.idFromName('global')
      return env.ROOM.get(id).fetch(request)
    }

    if (url.pathname === '/health') {
      if (request.method !== 'GET') return securedText('Method not allowed', { status: 405 })
      const id = env.ROOM.idFromName('global')
      return securedResponse(await env.ROOM.get(id).fetch(request))
    }

    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
      return securedText('Not found', { status: 404 })
    }

    // /privacy is deliberately not handled here. The assets binding already serves
    // public/privacy.html for the extensionless path, and rewriting it to /privacy.html
    // makes the binding redirect back to /privacy, which loops forever.

    if (url.pathname === '/robots.txt') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return securedText('Method not allowed', { status: 405 })
      return securedText('User-agent: *\nDisallow: /admin\n', {
        headers: { 'content-type': 'text/plain; charset=UTF-8', 'cache-control': 'public, max-age=86400' },
      })
    }

    if (url.pathname === '/sitemap.xml') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return securedText('Method not allowed', { status: 405 })
      return securedText(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://${PUBLIC_HOST}/</loc></url></urlset>`, {
        headers: { 'content-type': 'application/xml; charset=UTF-8', 'cache-control': 'public, max-age=86400' },
      })
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') return securedText('Method not allowed', { status: 405 })
    return securedResponse(await env.ASSETS.fetch(request))
  },
}

export class AWordToSomeoneRoom extends DurableObject<Env> {
  private clients = new Map<WebSocket, ClientState>()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.createTables()
    ctx.waitUntil(this.scheduleCleanup())

    for (const socket of ctx.getWebSockets() as AttachedWebSocket[]) {
      const client = socket.deserializeAttachment()
      if (client) this.clients.set(socket, client)
    }
  }

  async alarm() {
    this.createTables()
    const now = Date.now()
    this.cleanupTransientData(now)
    await this.distributeAvailableWords(now)
    await this.scheduleCleanup()
  }

  async fetch(request: Request) {
    const url = new URL(request.url)

    if (url.pathname === '/maintenance/status') {
      return Response.json({ active: this.isMaintenanceMode() })
    }

    if (url.pathname === '/admin/maintenance') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 })
      const body = (await request.json().catch(() => null)) as { active?: unknown } | null
      if (typeof body?.active !== 'boolean') return new Response('Invalid maintenance state', { status: 400 })
      this.setMaintenanceMode(body.active)
      if (body.active) this.disconnectForMaintenance()
      return Response.json({ active: body.active })
    }

    // Placed before the maintenance gate so signing out always works.
    if (url.pathname === '/auth/session' || url.pathname === '/auth/logout' || url.pathname === '/auth/account/delete') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 })
      // Parsed first so that the SQL below runs as one uninterrupted block: this object is
      // shared by every visitor, and an await between statements lets others interleave.
      const body = (await request.json().catch(() => null)) as { accountId?: unknown; sessionId?: unknown } | null
      const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
      if (!sessionId) return new Response('Invalid session', { status: 400 })

      if (url.pathname === '/auth/session') {
        const accountId = typeof body?.accountId === 'string' ? body.accountId : ''
        if (!accountId) return new Response('Invalid session', { status: 400 })
        this.createSession(accountId, sessionId, Date.now())
        return Response.json({ ok: true })
      }

      if (url.pathname === '/auth/logout') {
        this.endSession(sessionId, false)
        return Response.json({ ok: true })
      }

      this.endSession(sessionId, true)
      return Response.json({ ok: true })
    }

    if (url.pathname === '/admin/comments') {
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 })
      return Response.json(this.getComments())
    }

    if (url.pathname === '/admin/payment-comments') {
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 })
      return Response.json(this.getPaymentComments())
    }

    if (url.pathname === '/comment') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 })
      return this.createComment(request)
    }

    if (url.pathname === '/payment-comment') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 })
      return this.createPaymentComment(request)
    }

    if (url.pathname === '/stripe/support-payment') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 })
      return this.recordSupportPayment(request)
    }

    if (url.pathname === '/health') {
      const waiting = this.countMessages()
      return Response.json({
        ok: true,
        activeListeners: this.countActiveListeners(),
        connections: this.clients.size,
        words: waiting,
        maxPendingWords: MAX_PENDING_WORDS,
        maxQueuedWordsPerSender: MAX_QUEUED_WORDS_PER_SENDER,
        maxDeliveriesPerWord: MAX_DELIVERIES_PER_WORD,
        receiveCooldownSeconds: RECEIVE_COOLDOWN_MS / 1000,
      })
    }

    if (url.pathname === '/admin/stats') {
      return Response.json(this.getAdminStats())
    }

    if (this.isMaintenanceMode()) {
      return new Response('Maintenance in progress', { status: 503 })
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 })
    }

    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair) as [WebSocket, AttachedWebSocket]

    // IPv6 is reduced to its network prefix, because the rest of the address is rotated for
    // privacy roughly once a day and would otherwise make one visitor look like many.
    const ip = visitorAddress(ipFromRequest(request))
    const session = await this.resolveSession(request, Date.now())
    const clientState: ClientState = {
      id: createId(),
      country: countryFromRequest(request),
      active: true,
      lastReceivedAt: 0,
      ip,
      accountId: session?.accountId ?? null,
      sessionId: session?.sessionId ?? null,
    }

    server.serializeAttachment(clientState)
    this.ctx.acceptWebSocket(server)
    this.clients.set(server, clientState)
    const now = Date.now()
    this.recordDailyConnection(now)
    this.cleanupTransientData(now)
    this.sendSnapshot(server)
    await this.distributeAvailableWords()

    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: AttachedWebSocket, message: string | ArrayBuffer) {
    const payloadBytes = typeof message === 'string' ? new TextEncoder().encode(message).byteLength : message.byteLength
    if (payloadBytes > MAX_WEBSOCKET_PAYLOAD_BYTES) {
      this.sendError(ws, 'payload_too_large', 'Message is too large')
      ws.close(1009, 'Message is too large')
      return
    }
    let payload: unknown
    try {
      payload = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message))
    } catch {
      this.sendError(ws, 'bad_json', 'メッセージを読み取れませんでした。')
      return
    }

    if (!isBridgePayload(payload)) {
      this.sendError(ws, 'unknown_type', '未対応のメッセージ形式です。')
      return
    }

    const client = this.clients.get(ws) ?? ws.deserializeAttachment()
    if (!client) return
    this.clients.set(ws, client)

    if (this.isMaintenanceMode()) {
      this.send(ws, { type: 'maintenance' })
      ws.close(1012, 'Maintenance in progress')
      return
    }

    if (payload.type === 'presence') {
      client.active = Boolean(payload.active)
      this.saveClient(ws, client)
      this.sendSnapshot(ws)
      await this.distributeAvailableWords()
      return
    }

    if (payload.type === 'feedback') {
      this.handleFeedback(ws, client, payload)
      return
    }

    if (payload.type !== 'post') {
      this.sendError(ws, 'unknown_type', '未対応のメッセージ形式です。')
      return
    }

    await this.handlePost(ws, client, payload)
  }

  webSocketClose(ws: WebSocket) {
    this.clients.delete(ws)
    this.broadcastStats()
  }

  webSocketError(ws: WebSocket) {
    this.clients.delete(ws)
    this.broadcastStats()
  }

  private createTables() {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS service_settings (
        setting_key TEXT PRIMARY KEY,
        setting_value INTEGER NOT NULL
      );
    `)

    // Identities used to be hashed with a secret. They are now the values themselves — an
    // IP network prefix, or the Google subject id — so the old rows cannot be matched to
    // anyone and are dropped once. Guarded by a version so it never runs twice.
    const schemaVersion = Number(
      sqlRows<{ value: number }>(
        this.ctx.storage.sql.exec("SELECT setting_value AS value FROM service_settings WHERE setting_key = 'schema_version'"),
      )[0]?.value ?? 0,
    )
    if (schemaVersion < IDENTITY_SCHEMA_VERSION) {
      for (const table of ['sender_state', 'messages', 'deliveries', 'accounts', 'account_sessions', 'bans']) {
        try {
          this.ctx.storage.sql.exec(`DROP TABLE IF EXISTS ${table}`)
        } catch {}
      }
      this.ctx.storage.sql.exec(
        "INSERT INTO service_settings (setting_key, setting_value) VALUES ('schema_version', ?) ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value",
        IDENTITY_SCHEMA_VERSION,
      )
    }

    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        country TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        sender_ip TEXT NOT NULL,
        sender_account_id TEXT NOT NULL DEFAULT '',
        target_deliveries INTEGER NOT NULL,
        delivery_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS messages_created_at ON messages(created_at);
      -- Counting one sender's queued words happens on every post, so it must not scan the queue.
      CREATE INDEX IF NOT EXISTS messages_sender_ip ON messages(sender_ip);
      -- One row per (word, recipient). This is what makes a like verifiable: the server,
      -- not the client, decides who a like belongs to, and the row can only be spent once.
      CREATE TABLE IF NOT EXISTS deliveries (
        word_id TEXT NOT NULL,
        recipient_key TEXT NOT NULL,
        sender_ip TEXT NOT NULL,
        sender_account_id TEXT NOT NULL DEFAULT '',
        expires_at INTEGER NOT NULL,
        feedback_action TEXT,
        PRIMARY KEY (word_id, recipient_key)
      );
      CREATE INDEX IF NOT EXISTS deliveries_expiry ON deliveries(expires_at);
      CREATE INDEX IF NOT EXISTS deliveries_recipient ON deliveries(recipient_key, expires_at);
      -- Only signed-in visitors have a row here, and hearts are counted nowhere else.
      -- account_id is the Google subject id: an opaque per-application identifier. No name,
      -- email address or picture is requested or received.
      CREATE TABLE IF NOT EXISTS accounts (
        account_id TEXT PRIMARY KEY,
        likes INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL DEFAULT 0
      );
      -- session_id is a hash of the cookie value, so a leak of this table cannot be replayed.
      CREATE TABLE IF NOT EXISTS account_sessions (
        session_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        hard_expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS account_sessions_expiry ON account_sessions(expires_at);
      CREATE INDEX IF NOT EXISTS account_sessions_account ON account_sessions(account_id);
      -- Reports and bans for one subject, which is either an IP line ('ip') or a signed-in
      -- account ('account'). A report against a signed-in sender is recorded against both,
      -- so neither changing network nor changing account clears it.
      CREATE TABLE IF NOT EXISTS bans (
        subject_type TEXT NOT NULL,
        subject_id TEXT NOT NULL,
        report_count INTEGER NOT NULL DEFAULT 0,
        ban_level INTEGER NOT NULL DEFAULT 0,
        banned_until INTEGER NOT NULL DEFAULT 0,
        last_ban_at INTEGER NOT NULL DEFAULT 0,
        last_report_received_at INTEGER NOT NULL DEFAULT 0,
        last_report_sent_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (subject_type, subject_id)
      );
      CREATE INDEX IF NOT EXISTS bans_banned_until ON bans(banned_until);
      CREATE TABLE IF NOT EXISTS post_activity (
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS post_activity_created_at ON post_activity(created_at);
      CREATE TABLE IF NOT EXISTS service_settings (
        setting_key TEXT PRIMARY KEY,
        setting_value INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS daily_metrics (
        day TEXT PRIMARY KEY,
        connections INTEGER NOT NULL DEFAULT 0,
        messages INTEGER NOT NULL DEFAULT 0,
        support_jpy INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS comments (
        id TEXT PRIMARY KEY,
        body TEXT NOT NULL,
        country TEXT NOT NULL,
        ip_address TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS comments_created_at ON comments(created_at);
      CREATE INDEX IF NOT EXISTS comments_ip_created_at ON comments(ip_address, created_at);
      CREATE TABLE IF NOT EXISTS payment_comments (
        id TEXT PRIMARY KEY,
        body TEXT NOT NULL,
        reply_email TEXT,
        country TEXT NOT NULL,
        ip_address TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS payment_comments_created_at ON payment_comments(created_at);
      CREATE INDEX IF NOT EXISTS payment_comments_ip_created_at ON payment_comments(ip_address, created_at);
    `)

    // daily_metrics predates the identity reset and keeps its rows, so it still needs this.
    try {
      this.ctx.storage.sql.exec('ALTER TABLE daily_metrics ADD COLUMN support_jpy INTEGER NOT NULL DEFAULT 0')
    } catch {}
  }

  private getBan(subjectType: 'ip' | 'account', subjectId: string) {
    if (!subjectId) return null
    return (
      sqlRows<BanRow>(
        this.ctx.storage.sql.exec(
          'SELECT report_count, ban_level, banned_until, last_ban_at, last_report_received_at, last_report_sent_at FROM bans WHERE subject_type = ? AND subject_id = ?',
          subjectType,
          subjectId,
        ),
      )[0] ?? null
    )
  }

  // A report against a signed-in sender lands on their line and on their account, and the
  // longer of the two applies. Changing network or account therefore does not clear a ban.
  private bannedUntil(ip: string, accountId: string) {
    return Math.max(Number(this.getBan('ip', ip)?.banned_until ?? 0), Number(this.getBan('account', accountId)?.banned_until ?? 0))
  }

  private applyReport(subjectType: 'ip' | 'account', subjectId: string, now: number) {
    if (!subjectId) return 0

    const existing = this.getBan(subjectType, subjectId)
    const windowExpired = now - Number(existing?.last_report_received_at ?? 0) >= 24 * 60 * 60 * 1000
    const reportCount = windowExpired ? 1 : Number(existing?.report_count ?? 0) + 1

    if (reportCount < BAN_REPORT_THRESHOLD) {
      this.ctx.storage.sql.exec(
        'INSERT INTO bans (subject_type, subject_id, report_count, last_report_received_at) VALUES (?, ?, ?, ?) ON CONFLICT(subject_type, subject_id) DO UPDATE SET report_count = excluded.report_count, last_report_received_at = excluded.last_report_received_at',
        subjectType,
        subjectId,
        reportCount,
        now,
      )
      return 0
    }

    const previousLevel = now - Number(existing?.last_ban_at ?? 0) > BAN_RESET_MS ? 0 : Number(existing?.ban_level ?? 0)
    const nextLevel = Math.min(previousLevel + 1, BAN_DURATIONS_MS.length)
    const bannedUntil = now + BAN_DURATIONS_MS[nextLevel - 1]
    this.ctx.storage.sql.exec(
      'INSERT INTO bans (subject_type, subject_id, report_count, ban_level, banned_until, last_ban_at, last_report_received_at) VALUES (?, ?, 0, ?, ?, ?, ?) ON CONFLICT(subject_type, subject_id) DO UPDATE SET report_count = 0, ban_level = excluded.ban_level, banned_until = excluded.banned_until, last_ban_at = excluded.last_ban_at, last_report_received_at = excluded.last_report_received_at',
      subjectType,
      subjectId,
      nextLevel,
      bannedUntil,
      now,
      now,
    )
    return bannedUntil
  }

  private saveClient(ws: AttachedWebSocket, client: ClientState) {
    ws.serializeAttachment(client)
  }

  private countActiveListeners() {
    let count = 0
    for (const client of this.clients.values()) {
      if (client.active) count += 1
    }
    return count
  }

  // The queue can hold far more than can be handed out at once, so the caller says how many
  // rows it can actually use. Reading the whole queue to deliver a handful would not scale.
  private getMessages(limit: number) {
    return sqlRows<MessageRow>(
      this.ctx.storage.sql.exec(
        'SELECT id, text, country, created_at, sender_ip, sender_account_id, target_deliveries, delivery_count FROM messages ORDER BY created_at ASC LIMIT ?',
        limit,
      ),
    )
  }

  private countMessages() {
    return Number(sqlRows<{ count: number }>(this.ctx.storage.sql.exec('SELECT COUNT(*) AS count FROM messages'))[0]?.count ?? 0)
  }

  private getAccount(accountId: string) {
    if (!accountId) return null
    return (
      sqlRows<AccountRow>(
        this.ctx.storage.sql.exec(
          'SELECT likes FROM accounts WHERE account_id = ?',
          accountId,
        ),
      )[0] ?? null
    )
  }

  // Delivery dedup and self-delivery both work on "who is this", which is the account when
  // signed in. Two devices on one account therefore count as one recipient. This value is
  // never written to sender_state, whose keys are always IP-derived.
  private identityKey(client: ClientState) {
    return client.accountId ? `a:${client.accountId}` : `v:${client.ip}`
  }

  // Confirms the account cached on the socket still has a live session, and downgrades the
  // socket to anonymous if it does not. Returns the account key, or '' when anonymous.
  private refreshClientAccount(ws: AttachedWebSocket, client: ClientState, now: number) {
    const sessionId = client.sessionId ?? null
    const accountId = client.accountId ?? null
    if (!sessionId || !accountId) return ''

    const session = this.readSession(sessionId, now)
    if (session && session.account_id === accountId) return accountId

    client.accountId = null
    client.sessionId = null
    this.saveClient(ws, client)
    this.clients.set(ws, client)
    this.send(ws, { type: 'session', account: false })
    return ''
  }

  private createSession(accountId: string, sessionId: string, now: number) {
    this.ctx.storage.sql.exec(
      'INSERT INTO accounts (account_id, created_at, last_seen_at) VALUES (?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET last_seen_at = excluded.last_seen_at',
      accountId,
      now,
      now,
    )
    // A fresh row every time: an existing session is never extended or reused on sign-in.
    this.ctx.storage.sql.exec(
      'INSERT INTO account_sessions (session_id, account_id, created_at, last_used_at, expires_at, hard_expires_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(session_id) DO NOTHING',
      sessionId,
      accountId,
      now,
      now,
      now + SESSION_IDLE_MS,
      now + SESSION_ABSOLUTE_MS,
    )
    // Bounds growth for someone who keeps signing in on new devices.
    this.ctx.storage.sql.exec(
      'DELETE FROM account_sessions WHERE account_id = ? AND session_id NOT IN (SELECT session_id FROM account_sessions WHERE account_id = ? ORDER BY created_at DESC LIMIT ?)',
      accountId,
      accountId,
      MAX_SESSIONS_PER_ACCOUNT,
    )
  }

  // Ends one session, or the whole account. Live sockets holding the session are downgraded
  // immediately, otherwise a hibernated attachment would outlive the sign-out.
  private endSession(sessionId: string, deleteAccount: boolean) {
    const session = sqlRows<SessionRow>(
      this.ctx.storage.sql.exec('SELECT account_id, hard_expires_at FROM account_sessions WHERE session_id = ?', sessionId),
    )[0]

    if (deleteAccount && session) {
      this.ctx.storage.sql.exec('DELETE FROM account_sessions WHERE account_id = ?', session.account_id)
      this.ctx.storage.sql.exec('DELETE FROM accounts WHERE account_id = ?', session.account_id)
      this.ctx.storage.sql.exec("UPDATE messages SET sender_account_id = '' WHERE sender_account_id = ?", session.account_id)
      this.ctx.storage.sql.exec("UPDATE deliveries SET sender_account_id = '' WHERE sender_account_id = ?", session.account_id)
    } else {
      this.ctx.storage.sql.exec('DELETE FROM account_sessions WHERE session_id = ?', sessionId)
    }

    for (const socket of this.ctx.getWebSockets() as AttachedWebSocket[]) {
      const client = this.clients.get(socket) ?? socket.deserializeAttachment()
      if (!client) continue
      const matches = deleteAccount && session ? client.accountId === session.account_id : client.sessionId === sessionId
      if (!matches) continue

      client.accountId = null
      client.sessionId = null
      this.saveClient(socket, client)
      this.clients.set(socket, client)
      this.send(socket, { type: 'session', account: false })
    }
  }

  // The room reads the cookie itself; see the note on the /ws route about why an injected
  // header would be forgeable.
  private async resolveSession(request: Request, now: number) {
    const value = readCookie(request, SESSION_COOKIE)
    if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null

    const sessionId = await sha256Hex(value)
    const session = this.readSession(sessionId, now)
    if (!session) return null

    this.ctx.storage.sql.exec(
      'UPDATE account_sessions SET last_used_at = ?, expires_at = ? WHERE session_id = ?',
      now,
      now + SESSION_IDLE_MS,
      sessionId,
    )
    this.ctx.storage.sql.exec('UPDATE accounts SET last_seen_at = ? WHERE account_id = ?', now, session.account_id)
    return { accountId: session.account_id, sessionId }
  }

  private readSession(sessionId: string, now: number) {
    const session = sqlRows<SessionRow>(
      this.ctx.storage.sql.exec(
        'SELECT account_id, hard_expires_at FROM account_sessions WHERE session_id = ? AND expires_at > ?',
        sessionId,
        now,
      ),
    )[0]
    if (!session || Number(session.hard_expires_at) <= now) return null
    return session
  }

  private publicWord(word: MessageRow) {
    return {
      id: word.id,
      text: word.text,
      country: word.country,
      createdAt: Number(word.created_at),
      deliveredCount: Number(word.delivery_count),
      maxDeliveries: Number(word.target_deliveries),
      // Only a signed-in sender can hold likes, so only their words offer the button.
      likeAvailable: word.sender_account_id !== '',
      reportAvailable: true,
    }
  }

  private cleanupTransientData(now: number) {
    // Queued words are never dropped for age. A word waits until it is handed to someone,
    // and leaves the queue only by delivery or by the queue limits.
    this.ctx.storage.sql.exec('DELETE FROM deliveries WHERE expires_at < ?', now)
    this.ctx.storage.sql.exec('DELETE FROM account_sessions WHERE expires_at < ?', now)
    this.ctx.storage.sql.exec('DELETE FROM post_activity WHERE created_at < ?', now - POST_ACTIVITY_WINDOW_MS)
    this.ctx.storage.sql.exec('DELETE FROM comments WHERE created_at < ?', now - COMMENT_RETENTION_MS)
    this.ctx.storage.sql.exec('DELETE FROM payment_comments WHERE created_at < ?', now - PAYMENT_COMMENT_RETENTION_MS)
  }

  private async scheduleCleanup() {
    await this.scheduleAlarmAt(Date.now() + CLEANUP_ALARM_MS)
  }

  private async scheduleAlarmAt(when: number) {
    const currentAlarm = await this.ctx.storage.getAlarm()
    if (currentAlarm === null || when < currentAlarm) {
      await this.ctx.storage.setAlarm(when)
    }
  }

  private isMaintenanceMode() {
    const row = sqlRows<{ setting_value: number }>(
      this.ctx.storage.sql.exec(
        "SELECT setting_value FROM service_settings WHERE setting_key = 'maintenance_mode'",
      ),
    )[0]
    return Number(row?.setting_value ?? 0) === 1
  }

  private setMaintenanceMode(active: boolean) {
    this.ctx.storage.sql.exec(
      "INSERT INTO service_settings (setting_key, setting_value) VALUES ('maintenance_mode', ?) ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value",
      active ? 1 : 0,
    )
  }

  private disconnectForMaintenance() {
    for (const ws of this.clients.keys()) {
      this.send(ws, { type: 'maintenance' })
      try {
        ws.close(1012, 'Maintenance in progress')
      } catch {
        this.clients.delete(ws)
      }
    }
  }

  private getAdminStats(): AdminStats {
    const now = Date.now()
    let dailyMetrics: Array<{ day: string; connections: number; messages: number; supportJpy: number }> = []
    try {
      dailyMetrics = sqlRows<{ day: string; connections: number; messages: number; support_jpy: number }>(
        this.ctx.storage.sql.exec('SELECT day, connections, messages, COALESCE(support_jpy, 0) AS support_jpy FROM daily_metrics ORDER BY day ASC'),
      ).map((metric) => ({
        day: metric.day,
        connections: Number(metric.connections),
        messages: Number(metric.messages),
        supportJpy: Number(metric.support_jpy),
      }))
    } catch {
      try {
        dailyMetrics = sqlRows<{ day: string; connections: number; messages: number }>(
          this.ctx.storage.sql.exec('SELECT day, connections, messages FROM daily_metrics ORDER BY day ASC'),
        ).map((metric) => ({
          day: metric.day,
          connections: Number(metric.connections),
          messages: Number(metric.messages),
          supportJpy: 0,
        }))
      } catch {}
    }

    let accountStates: AdminStats['accountStates'] = []
    try {
      accountStates = sqlRows<{ account_id: string; likes: number; created_at: number; last_seen_at: number }>(
        this.ctx.storage.sql.exec(
          'SELECT account_id, likes, created_at, last_seen_at FROM accounts ORDER BY likes DESC, created_at ASC',
        ),
      ).map((row) => ({
        accountId: row.account_id,
        likes: Number(row.likes),
        createdAt: Number(row.created_at),
        lastSeenAt: Number(row.last_seen_at),
      }))
    } catch {}

    let banStates: AdminStats['banStates'] = []
    try {
      banStates = sqlRows<
        BanRow & { subject_type: string; subject_id: string }
      >(
        this.ctx.storage.sql.exec(
          'SELECT subject_type, subject_id, report_count, ban_level, banned_until, last_ban_at, last_report_received_at, last_report_sent_at FROM bans ORDER BY banned_until DESC, last_report_received_at DESC',
        ),
      ).map((row) => ({
        subjectType: row.subject_type,
        subjectId: row.subject_id,
        reportCount: Number(row.report_count),
        banLevel: Number(row.ban_level),
        bannedUntil: Number(row.banned_until),
        lastBanAt: Number(row.last_ban_at),
        lastReportReceivedAt: Number(row.last_report_received_at),
        lastReportSentAt: Number(row.last_report_sent_at),
      }))
    } catch {}

    const queuedWords = Number(
      sqlRows<{ count: number }>(this.ctx.storage.sql.exec('SELECT COUNT(*) AS count FROM messages'))[0]?.count ?? 0,
    )
    const pendingDeliveries = Number(
      sqlRows<{ count: number }>(
        this.ctx.storage.sql.exec('SELECT COALESCE(SUM(target_deliveries - delivery_count), 0) AS count FROM messages'),
      )[0]?.count ?? 0,
    )
    const feedbackWaiting = 0
    const postsLastFiveMinutes = Number(
      sqlRows<{ count: number }>(
        this.ctx.storage.sql.exec('SELECT COUNT(*) AS count FROM post_activity WHERE created_at >= ?', now - POST_ACTIVITY_WINDOW_MS),
      )[0]?.count ?? 0,
    )
    let reportsLast24Hours = 0
    try {
      reportsLast24Hours = Number(
        sqlRows<{ count: number }>(
          this.ctx.storage.sql.exec('SELECT COUNT(*) AS count FROM bans WHERE last_report_received_at >= ?', now - 24 * 60 * 60 * 1000),
        )[0]?.count ?? 0,
      )
    } catch {}

    let activeBans = 0
    try {
      activeBans = Number(
        sqlRows<{ count: number }>(
          this.ctx.storage.sql.exec('SELECT COUNT(*) AS count FROM bans WHERE banned_until > ?', now),
        )[0]?.count ?? 0,
      )
    } catch {}

    // Counted from accounts now. Any likes still sitting in sender_state were earned by an
    // IP before sign-in existed and cannot be attributed to anyone.
    let likesTotal = 0
    try {
      likesTotal = Number(
        sqlRows<{ count: number }>(
          this.ctx.storage.sql.exec('SELECT COALESCE(SUM(likes), 0) AS count FROM accounts'),
        )[0]?.count ?? 0,
      )
    } catch {}

    let supportTotalJpy = 0
    try {
      supportTotalJpy = Number(
        sqlRows<{ count: number }>(
          this.ctx.storage.sql.exec('SELECT COALESCE(SUM(support_jpy), 0) AS count FROM daily_metrics'),
        )[0]?.count ?? 0,
      )
    } catch {}

    return {
      activeByCountry: this.getConnectionsByCountry(),
      activeListeners: this.countActiveListeners(),
      activeBans,
      connections: this.clients.size,
      dailyMetrics,
      accountStates,
      banStates,
      feedbackWaiting,
      likesTotal,
      maintenanceMode: this.isMaintenanceMode(),
      pendingDeliveries,
      postsLastFiveMinutes,
      queuedWords,
      reportsLast24Hours,
      supportPaymentCount: 0,
      supportTotalJpy,
      updatedAt: now,
    }
  }

  private recordDailyConnection(timestamp: number) {
    this.ctx.storage.sql.exec(
      'INSERT INTO daily_metrics (day, connections, messages) VALUES (?, 1, 0) ON CONFLICT(day) DO UPDATE SET connections = connections + 1',
      jstDay(timestamp),
    )
  }

  private recordDailyMessage(timestamp: number) {
    this.ctx.storage.sql.exec(
      'INSERT INTO daily_metrics (day, connections, messages) VALUES (?, 0, 1) ON CONFLICT(day) DO UPDATE SET messages = messages + 1',
      jstDay(timestamp),
    )
  }

  private getConnectionsByCountry() {
    const connectionsByCountry = new Map<string, number>()
    for (const client of this.clients.values()) {
      const country = client.country || 'unknown'
      connectionsByCountry.set(country, (connectionsByCountry.get(country) ?? 0) + 1)
    }
    return [...connectionsByCountry.entries()]
      .map(([country, connections]) => ({ country, connections }))
      .sort((left, right) => right.connections - left.connections || left.country.localeCompare(right.country))
  }

  private getComments() {
    this.cleanupTransientData(Date.now())
    return sqlRows<CommentRow>(
      this.ctx.storage.sql.exec(
        'SELECT id, body, country, ip_address, created_at FROM comments ORDER BY created_at DESC LIMIT 200',
      ),
    ).map((comment) => ({
      id: comment.id,
      body: comment.body,
      country: comment.country,
      ipAddress: comment.ip_address,
      createdAt: Number(comment.created_at),
    }))
  }

  private async createComment(request: Request) {
    const body = (await request.json().catch(() => null)) as { text?: unknown } | null
    const text = sanitizeComment(body?.text)
    if (!text) return Response.json({ error: 'Comment is empty' }, { status: 400 })

    const safetyBlock = getSafetyBlock(text)
    if (safetyBlock) return Response.json({ error: safetyBlock.message, code: safetyBlock.code }, { status: 400 })

    const now = Date.now()
    this.cleanupTransientData(now)
    const ip = request.headers.get('x-a-word-to-someone-client-ip') || ipFromRequest(request)
    const recentCount = Number(
      sqlRows<{ count: number }>(
        this.ctx.storage.sql.exec(
          'SELECT COUNT(*) AS count FROM comments WHERE ip_address = ? AND created_at >= ?',
          ip,
          now - COMMENT_WINDOW_MS,
        ),
      )[0]?.count ?? 0,
    )
    if (recentCount >= MAX_COMMENTS_PER_IP_PER_DAY) {
      return Response.json({ error: 'Comment limit reached' }, { status: 429 })
    }

    this.ctx.storage.sql.exec(
      'INSERT INTO comments (id, body, country, ip_address, created_at) VALUES (?, ?, ?, ?, ?)',
      createId(),
      text,
      request.headers.get('x-a-word-to-someone-country') || countryFromRequest(request),
      ip,
      now,
    )
    return Response.json({ ok: true })
  }

  private getPaymentComments() {
    this.cleanupTransientData(Date.now())
    return sqlRows<PaymentCommentRow>(
      this.ctx.storage.sql.exec(
        'SELECT id, body, reply_email, country, ip_address, created_at FROM payment_comments ORDER BY created_at DESC LIMIT 200',
      ),
    ).map((comment) => ({
      id: comment.id,
      body: comment.body,
      replyEmail: comment.reply_email,
      country: comment.country,
      ipAddress: comment.ip_address,
      createdAt: Number(comment.created_at),
    }))
  }

  private async recordSupportPayment(request: Request) {
    const body = (await request.json().catch(() => null)) as {
      amount?: unknown
      createdAt?: unknown
      currency?: unknown
      eventId?: unknown
      paymentId?: unknown
    } | null
    if (
      typeof body?.eventId !== 'string' ||
      !body.eventId ||
      typeof body.paymentId !== 'string' ||
      !body.paymentId ||
      typeof body.amount !== 'number' ||
      !Number.isSafeInteger(body.amount) ||
      body.amount <= 0 ||
      body.currency !== 'jpy' ||
      typeof body.createdAt !== 'number' ||
      !Number.isSafeInteger(body.createdAt)
    ) {
      return new Response('Invalid support payment', { status: 400 })
    }

    const day = jstDay(body.createdAt)
    this.ctx.storage.sql.exec(
      'INSERT INTO daily_metrics (day, connections, messages, support_jpy) VALUES (?, 0, 0, ?) ON CONFLICT(day) DO UPDATE SET support_jpy = support_jpy + excluded.support_jpy',
      day,
      body.amount,
    )
    return Response.json({ ok: true })
  }

  private async createPaymentComment(request: Request) {
    const body = (await request.json().catch(() => null)) as { text?: unknown; replyEmail?: unknown } | null
    const text = sanitizeComment(body?.text)
    const replyEmail = sanitizeReplyEmail(body?.replyEmail)
    if (!text) return Response.json({ error: 'Payment comment is empty' }, { status: 400 })

    const safetyBlock = getSafetyBlock(text)
    if (safetyBlock) return Response.json({ error: safetyBlock.message, code: safetyBlock.code }, { status: 400 })
    if (replyEmail && !isValidReplyEmail(replyEmail)) {
      return Response.json({ error: 'Reply email is invalid' }, { status: 400 })
    }

    const now = Date.now()
    this.cleanupTransientData(now)
    const ip = request.headers.get('x-a-word-to-someone-client-ip') || ipFromRequest(request)
    const recentCount = Number(
      sqlRows<{ count: number }>(
        this.ctx.storage.sql.exec(
          'SELECT COUNT(*) AS count FROM payment_comments WHERE ip_address = ? AND created_at >= ?',
          ip,
          now - COMMENT_WINDOW_MS,
        ),
      )[0]?.count ?? 0,
    )
    if (recentCount >= MAX_PAYMENT_COMMENTS_PER_IP_PER_DAY) {
      return Response.json({ error: 'Payment comment limit reached' }, { status: 429 })
    }

    this.ctx.storage.sql.exec(
      'INSERT INTO payment_comments (id, body, reply_email, country, ip_address, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      createId(),
      text,
      replyEmail || null,
      request.headers.get('x-a-word-to-someone-country') || countryFromRequest(request),
      ip,
      now,
    )
    return Response.json({ ok: true })
  }

  private send(ws: WebSocket, payload: unknown) {
    try {
      ws.send(JSON.stringify(payload))
    } catch {
      this.clients.delete(ws)
    }
  }

  private sendSnapshot(ws: WebSocket) {
    const client = this.clients.get(ws)
    // Likes belong to accounts only, so an anonymous visitor always reports zero.
    const accountId = client?.accountId ?? ''
    const likes = accountId ? Number(this.getAccount(accountId)?.likes ?? 0) : 0
    this.send(ws, {
      type: 'state',
      words: [],
      serverTime: Date.now(),
      maxPendingWords: MAX_PENDING_WORDS,
      maxDeliveriesPerWord: MAX_DELIVERIES_PER_WORD,
      receiveCooldownMs: RECEIVE_COOLDOWN_MS,
      activeListeners: this.countActiveListeners(),
      active: Boolean(client?.active),
      profile: { likes, account: Boolean(accountId) },
    })
  }

  private async handlePost(ws: AttachedWebSocket, client: ClientState, payload: Extract<IncomingPayload, { type: 'post' }>) {
    const now = Date.now()
    this.cleanupTransientData(now)

    // A socket can stay open for days, so the attachment is a cached decision. Re-check the
    // session here, where the account is about to be written onto a message.
    const postingAccountId = this.refreshClientAccount(ws, client, now)

    const bannedUntil = this.bannedUntil(client.ip, postingAccountId)
    if (bannedUntil > now) {
      const until = new Date(bannedUntil).toLocaleDateString('ja-JP')
      this.sendError(ws, 'sender_banned', `この回線からの送信は${until}まで停止されています。`)
      return
    }

    const text = sanitizeText(payload.text)
    if (!text) {
      this.sendError(ws, 'empty_text', '送信する前に言葉を入力してください。')
      return
    }

    const safetyBlock = getSafetyBlock(text) || getSafetyBlock(payload.text)
    if (safetyBlock) {
      this.sendError(ws, safetyBlock.code, safetyBlock.message)
      return
    }

    // Reach no longer varies: neither the likes nor how busy the room is change how many
    // people a word reaches. The likes are read here only to echo the sender's own total back.
    const accountLikes = postingAccountId ? Number(this.getAccount(postingAccountId)?.likes ?? 0) : 0

    // One sender may not fill the queue. The cap is per line, the same identity the ban
    // system uses, so reconnecting or opening another tab does not reset it.
    const queuedFromSender = Number(
      sqlRows<{ count: number }>(
        this.ctx.storage.sql.exec('SELECT COUNT(*) AS count FROM messages WHERE sender_ip = ?', client.ip),
      )[0]?.count ?? 0,
    )
    if (queuedFromSender >= MAX_QUEUED_WORDS_PER_SENDER) {
      this.sendError(
        ws,
        'queue_limit_reached',
        `待機中の言葉が${MAX_QUEUED_WORDS_PER_SENDER}件になりました。届いてから、次の言葉を送ってください。`,
      )
      return
    }

    const queued = sqlRows<{ count: number }>(this.ctx.storage.sql.exec('SELECT COUNT(*) AS count FROM messages'))[0]?.count ?? 0
    if (Number(queued) >= MAX_PENDING_WORDS) {
      const oldestMessage = sqlRows<{ id: string }>(
        this.ctx.storage.sql.exec('SELECT id FROM messages ORDER BY created_at ASC LIMIT 1'),
      )[0]

      if (oldestMessage) {
        this.ctx.storage.sql.exec('DELETE FROM messages WHERE id = ?', oldestMessage.id)
      }
    }

    const word: MessageRow = {
      id: createId(),
      text,
      country: client.country || 'unknown',
      created_at: now,
      sender_ip: client.ip,
      // Stamped once, at post time. Recipients get a like button only when this is set,
      // and the like is credited here rather than to whatever the client claims later.
      sender_account_id: postingAccountId,
      target_deliveries: MAX_DELIVERIES_PER_WORD,
      delivery_count: 0,
    }
    this.ctx.storage.sql.exec(
      'INSERT INTO messages (id, text, country, created_at, sender_ip, sender_account_id, target_deliveries, delivery_count) VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
      word.id,
      word.text,
      word.country,
      word.created_at,
      word.sender_ip,
      word.sender_account_id,
      word.target_deliveries,
    )
    this.ctx.storage.sql.exec('INSERT INTO post_activity (created_at) VALUES (?)', now)
    this.recordDailyMessage(now)

    this.send(ws, { type: 'posted', serverTime: now, profile: { likes: accountLikes } })
    await this.distributeAvailableWords(now)
  }

  // The pool is ordered by how long each person has waited, so the first candidate that is
  // not the sender is the one who has waited longest. Without that ordering, a single word
  // would always land on whoever connected first.
  private pickRecipient(available: [AttachedWebSocket, ClientState][], word: MessageRow) {
    return available.findIndex(
      ([, client]) =>
        client.ip !== word.sender_ip && !(word.sender_account_id && client.accountId === word.sender_account_id),
    )
  }

  private async distributeAvailableWords(now = Date.now()) {
    // Everyone who can take a word right now, longest wait first. The pool is built once:
    // with a queue this large, rescanning every client per queued word would cost far more
    // than the deliveries themselves.
    const available = [...this.clients]
      .filter(([, client]) => client.active && now - client.lastReceivedAt >= RECEIVE_COOLDOWN_MS)
      .sort((left, right) => left[1].lastReceivedAt - right[1].lastReceivedAt)

    // Only as many words as there are people to hand them to are read out of the queue.
    for (const word of available.length ? this.getMessages(available.length) : []) {
      // A word that has already been handed over is finished, whatever else happens.
      if (Number(word.delivery_count) >= MAX_DELIVERIES_PER_WORD) {
        this.ctx.storage.sql.exec('DELETE FROM messages WHERE id = ?', word.id)
        continue
      }

      const index = this.pickRecipient(available, word)
      // Only the sender is left in the pool. This word waits for somebody else.
      if (index === -1) continue

      const [ws, client] = available[index]
      available.splice(index, 1)
      client.lastReceivedAt = now
      this.saveClient(ws, client)
      // The receipt is what makes a later like verifiable, so it is recorded server-side
      // with the sender taken from the message, never from anything the client sends.
      this.ctx.storage.sql.exec(
        'INSERT INTO deliveries (word_id, recipient_key, sender_ip, sender_account_id, expires_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(word_id, recipient_key) DO NOTHING',
        word.id,
        this.identityKey(client),
        word.sender_ip,
        word.sender_account_id,
        now + FEEDBACK_WINDOW_MS,
      )
      this.send(ws, {
        type: 'word',
        word: this.publicWord({ ...word, delivery_count: MAX_DELIVERIES_PER_WORD }),
        serverTime: now,
        activeListeners: this.countActiveListeners(),
      })
      // Delivered to its one person, so the text is gone from storage immediately.
      this.ctx.storage.sql.exec('DELETE FROM messages WHERE id = ?', word.id)
      if (!available.length) break
    }

    await this.scheduleNextDistribution(now)
    this.broadcastStats()
  }

  private async scheduleNextDistribution(now: number) {
    // Every queued word waits on the same people, so only the moment the first of them comes
    // off cooldown matters. Whether anything is queued at all is the only thing storage is
    // asked, which keeps this independent of how long the queue is.
    if (!sqlRows<{ present: number }>(this.ctx.storage.sql.exec('SELECT EXISTS(SELECT 1 FROM messages) AS present'))[0]?.present) return

    let nextDeliveryAt: number | null = null

    for (const client of this.clients.values()) {
      if (!client.active) continue
      const availableAt = client.lastReceivedAt + RECEIVE_COOLDOWN_MS
      if (availableAt <= now) continue
      nextDeliveryAt = nextDeliveryAt === null ? availableAt : Math.min(nextDeliveryAt, availableAt)
    }

    if (nextDeliveryAt !== null) {
      await this.scheduleAlarmAt(nextDeliveryAt)
    }
  }

  private async handleFeedback(
    ws: AttachedWebSocket,
    client: ClientState,
    payload: Extract<IncomingPayload, { type: 'feedback' }>,
  ) {
    const action = payload.action === 'like' ? 'like' : payload.action === 'ban' ? 'ban' : null
    const wordId = typeof payload.wordId === 'string' ? payload.wordId : ''
    if (!action || !wordId) {
      this.sendError(ws, 'invalid_feedback', 'フィードバックのリクエストが無効です。')
      return
    }

    const now = Date.now()
    this.cleanupTransientData(now)

    // The delivery receipt is the authority for who may react and to whom. Without it a
    // client could name any target it liked and repeat the request without limit.
    const recipientKey = this.identityKey(client)
    const delivery = sqlRows<DeliveryRow>(
      this.ctx.storage.sql.exec(
        'SELECT sender_ip, sender_account_id, feedback_action FROM deliveries WHERE word_id = ? AND recipient_key = ? AND expires_at >= ?',
        wordId,
        recipientKey,
        now,
      ),
    )[0]

    if (!delivery) {
      this.sendError(ws, 'feedback_expired', 'この言葉への反応期限が過ぎました。')
      return
    }
    if (delivery.feedback_action) {
      this.sendError(ws, 'feedback_already_sent', 'この言葉にはすでに反応しています。')
      return
    }

    const targetSenderIp = delivery.sender_ip
    const targetAccountId = delivery.sender_account_id

    if (action === 'like') {
      // Hiding the button is only presentation; this is the control.
      if (!targetAccountId) {
        this.sendError(ws, 'like_unavailable', 'この言葉にはハートを送れません。')
        return
      }
      if (targetAccountId === (client.accountId ?? '') || targetSenderIp === client.ip) {
        this.sendError(ws, 'like_self', '自分の言葉にはハートを送れません。')
        return
      }

      const likesSent = Number(
        sqlRows<{ count: number }>(
          this.ctx.storage.sql.exec(
            "SELECT COUNT(*) AS count FROM deliveries WHERE recipient_key = ? AND feedback_action = 'like' AND expires_at >= ?",
            recipientKey,
            now,
          ),
        )[0]?.count ?? 0,
      )
      if (likesSent >= MAX_LIKES_PER_RECIPIENT_PER_DAY) {
        this.sendError(ws, 'like_limit_reached', '本日のハートの上限に達しました。')
        return
      }

      // Claiming the receipt is what prevents a repeat, so it must succeed before crediting.
      this.ctx.storage.sql.exec(
        "UPDATE deliveries SET feedback_action = 'like' WHERE word_id = ? AND recipient_key = ? AND feedback_action IS NULL",
        wordId,
        recipientKey,
      )
      const claimed = Number(sqlRows<{ changes: number }>(this.ctx.storage.sql.exec('SELECT changes() AS changes'))[0]?.changes ?? 0)
      if (claimed === 0) {
        this.sendError(ws, 'feedback_already_sent', 'この言葉にはすでに反応しています。')
        return
      }

      this.ctx.storage.sql.exec('UPDATE accounts SET likes = likes + 1 WHERE account_id = ?', targetAccountId)
      this.send(ws, { type: 'feedback', wordId, action: 'like' })

      const likes = Number(this.getAccount(targetAccountId)?.likes ?? 0)
      for (const [recipient, candidate] of this.clients) {
        if ((candidate.accountId ?? '') === targetAccountId) {
          this.send(recipient, { type: 'posted', profile: { likes } })
        }
      }
      return
    }

    // action === 'ban'
    const reporter = this.getBan('ip', client.ip)
    if (now - Number(reporter?.last_report_sent_at ?? 0) < 24 * 60 * 60 * 1000) {
      this.sendError(ws, 'ban_limit_reached', '禁止設定は24時間に1回までです。')
      return
    }

    this.ctx.storage.sql.exec(
      "UPDATE deliveries SET feedback_action = 'ban' WHERE word_id = ? AND recipient_key = ? AND feedback_action IS NULL",
      wordId,
      recipientKey,
    )
    const claimedReport = Number(sqlRows<{ changes: number }>(this.ctx.storage.sql.exec('SELECT changes() AS changes'))[0]?.changes ?? 0)
    if (claimedReport === 0) {
      this.sendError(ws, 'feedback_already_sent', 'この言葉にはすでに反応しています。')
      return
    }

    // One report per reporter per 24 hours, tracked on the reporter's own line.
    this.ctx.storage.sql.exec(
      "INSERT INTO bans (subject_type, subject_id, last_report_sent_at) VALUES ('ip', ?, ?) ON CONFLICT(subject_type, subject_id) DO UPDATE SET last_report_sent_at = excluded.last_report_sent_at",
      client.ip,
      now,
    )

    // The count is applied to the line and, when the sender was signed in, to the account
    // as well, so that neither switching network nor switching account resets it.
    const lineBannedUntil = this.applyReport('ip', targetSenderIp, now)
    const accountBannedUntil = this.applyReport('account', targetAccountId, now)
    const bannedUntil = Math.max(lineBannedUntil, accountBannedUntil)

    if (lineBannedUntil) this.ctx.storage.sql.exec('DELETE FROM messages WHERE sender_ip = ?', targetSenderIp)
    if (accountBannedUntil) {
      this.ctx.storage.sql.exec('DELETE FROM messages WHERE sender_account_id = ?', targetAccountId)
    }

    this.send(ws, { type: 'feedback', wordId, action: 'ban', bannedUntil })
  }

  private broadcastStats() {
    const payload = {
      type: 'stats',
      serverTime: Date.now(),
      maxDeliveriesPerWord: MAX_DELIVERIES_PER_WORD,
      receiveCooldownMs: RECEIVE_COOLDOWN_MS,
      activeListeners: this.countActiveListeners(),
      wordsWaiting: this.countMessages(),
    }

    for (const ws of this.clients.keys()) {
      this.send(ws, payload)
    }
  }

  private sendError(ws: WebSocket, code: string, message: string) {
    this.send(ws, { type: 'error', code, message })
  }
}
