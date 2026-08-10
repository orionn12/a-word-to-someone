import { DurableObject } from 'cloudflare:workers'

interface Env {
  ADMIN_ACCESS_AUD?: string
  ADMIN_ACCESS_TEAM_DOMAIN?: string
  ASSETS: Fetcher
  IP_HASH_SECRET?: string
  ROOM: DurableObjectNamespace<AWordToSomeoneRoom>
  STRIPE_SUPPORT_PAYMENT_LINK_ID?: string
  STRIPE_WEBHOOK_SECRET?: string
}

type ClientState = {
  id: string
  country: string
  active: boolean
  lastReceivedAt: number
  visitorKey: string
  ip: string
}

type MessageRow = {
  id: string
  text: string
  country: string
  created_at: number
  sender_key: string
  target_deliveries: number
  delivery_count: number
}

type SenderStateRow = {
  ip_address: string
  likes: number
  ban_level: number
  banned_until: number
  last_ban_at: number
  last_report_sent_at: number
  report_count: number
  last_report_received_at: number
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
  senderStates: Array<{
    senderKey: string
    ipAddress: string
    likes: number
    banLevel: number
    bannedUntil: number
    lastBanAt: number
    lastReportSentAt: number
    reportCount: number
    lastReportReceivedAt: number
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
  | { type: 'feedback'; action?: unknown; wordId?: unknown; targetSenderKey?: unknown }

type AttachedWebSocket = WebSocket & {
  serializeAttachment: (attachment: ClientState) => void
  deserializeAttachment: () => ClientState | undefined
}

const MAX_PENDING_WORDS = 5
const MAX_DELIVERIES_PER_WORD = 10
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
const MESSAGE_RETENTION_MS = 24 * 60 * 60 * 1000
const CLEANUP_ALARM_MS = 24 * 60 * 60 * 1000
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

    if (url.pathname === '/ws') {
      if (!env.IP_HASH_SECRET) {
        return securedJson(
          { ok: false, error: 'IP_HASH_SECRET is not configured' },
          { status: 503 },
        )
      }
      if (!isWebSocketUpgrade(request) || !isSameOriginRequest(request, url)) {
        return securedText('WebSocket origin is not allowed', { status: 403 })
      }
      const id = env.ROOM.idFromName('global')
      return env.ROOM.get(id).fetch(request)
    }

    if (url.pathname === '/health') {
      if (request.method !== 'GET') return securedText('Method not allowed', { status: 405 })
      if (!env.IP_HASH_SECRET) return securedJson({ ok: false, error: 'IP_HASH_SECRET is not configured' }, { status: 503 })
      const id = env.ROOM.idFromName('global')
      return securedResponse(await env.ROOM.get(id).fetch(request))
    }

    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
      return securedText('Not found', { status: 404 })
    }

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

export class AWordToSomeoneRoom extends DurableObject {
  private clients = new Map<WebSocket, ClientState>()

  constructor(ctx: DurableObjectState, private env: Env) {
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
      const waiting = this.getMessages().length
      return Response.json({
        ok: true,
        activeListeners: this.countActiveListeners(),
        connections: this.clients.size,
        words: waiting,
        maxPendingWords: MAX_PENDING_WORDS,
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

    const ip = ipFromRequest(request)
    const visitorKey = await this.visitorKey(ip)
    const clientState: ClientState = {
      id: createId(),
      country: countryFromRequest(request),
      active: true,
      lastReceivedAt: 0,
      visitorKey,
      ip,
    }

    this.ctx.storage.sql.exec(
      'INSERT INTO sender_state (sender_key, ip_address) VALUES (?, ?) ON CONFLICT(sender_key) DO UPDATE SET ip_address = excluded.ip_address',
      visitorKey,
      ip,
    )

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
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        country TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        sender_key TEXT NOT NULL,
        target_deliveries INTEGER NOT NULL,
        delivery_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS messages_created_at ON messages(created_at);
      CREATE TABLE IF NOT EXISTS sender_state (
        sender_key TEXT PRIMARY KEY,
        ip_address TEXT NOT NULL DEFAULT '',
        likes INTEGER NOT NULL DEFAULT 0,
        ban_level INTEGER NOT NULL DEFAULT 0,
        banned_until INTEGER NOT NULL DEFAULT 0,
        last_ban_at INTEGER NOT NULL DEFAULT 0,
        last_report_sent_at INTEGER NOT NULL DEFAULT 0,
        report_count INTEGER NOT NULL DEFAULT 0,
        last_report_received_at INTEGER NOT NULL DEFAULT 0
      );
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

    try {
      this.ctx.storage.sql.exec("ALTER TABLE sender_state ADD COLUMN ip_address TEXT NOT NULL DEFAULT ''")
    } catch {}
    try {
      this.ctx.storage.sql.exec('ALTER TABLE sender_state ADD COLUMN last_report_sent_at INTEGER NOT NULL DEFAULT 0')
    } catch {}
    try {
      this.ctx.storage.sql.exec('ALTER TABLE sender_state ADD COLUMN report_count INTEGER NOT NULL DEFAULT 0')
    } catch {}
    try {
      this.ctx.storage.sql.exec('ALTER TABLE sender_state ADD COLUMN last_report_received_at INTEGER NOT NULL DEFAULT 0')
    } catch {}
    try {
      this.ctx.storage.sql.exec('ALTER TABLE daily_metrics ADD COLUMN support_jpy INTEGER NOT NULL DEFAULT 0')
    } catch {}
  }

  private async visitorKey(ip: string) {
    const secret = this.env.IP_HASH_SECRET
    if (!secret) throw new Error('IP_HASH_SECRET is not configured')
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(ip))
    return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('')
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

  private getMessages() {
    return sqlRows<MessageRow>(
      this.ctx.storage.sql.exec(
        'SELECT id, text, country, created_at, sender_key, target_deliveries, delivery_count FROM messages ORDER BY created_at ASC LIMIT ?',
        MAX_PENDING_WORDS,
      ),
    )
  }

  private getSenderState(senderKey: string): SenderStateRow {
    try {
      const row = sqlRows<SenderStateRow>(
        this.ctx.storage.sql.exec(
          'SELECT likes, ban_level, banned_until, last_ban_at, last_report_sent_at, report_count, last_report_received_at FROM sender_state WHERE sender_key = ?',
          senderKey,
        ),
      )[0]
      return (
        row ?? {
          likes: 0,
          ban_level: 0,
          banned_until: 0,
          last_ban_at: 0,
          last_report_sent_at: 0,
          report_count: 0,
          last_report_received_at: 0,
        }
      )
    } catch {
      const row = sqlRows<Partial<SenderStateRow>>(
        this.ctx.storage.sql.exec(
          'SELECT likes, ban_level, banned_until, last_ban_at FROM sender_state WHERE sender_key = ?',
          senderKey,
        ),
      )[0]
      return {
        likes: Number(row?.likes ?? 0),
        ban_level: Number(row?.ban_level ?? 0),
        banned_until: Number(row?.banned_until ?? 0),
        last_ban_at: Number(row?.last_ban_at ?? 0),
        last_report_sent_at: 0,
        report_count: 0,
        last_report_received_at: 0,
      }
    }
  }

  private publicWord(word: MessageRow) {
    return {
      id: word.id,
      text: word.text,
      country: word.country,
      createdAt: Number(word.created_at),
      senderKey: word.sender_key,
      deliveredCount: Number(word.delivery_count),
      maxDeliveries: Number(word.target_deliveries),
      feedbackAvailable: true,
    }
  }

  private cleanupTransientData(now: number) {
    this.ctx.storage.sql.exec('DELETE FROM messages WHERE created_at < ?', now - MESSAGE_RETENTION_MS)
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

    let senderStates: Array<{
      senderKey: string
      ipAddress: string
      likes: number
      banLevel: number
      bannedUntil: number
      lastBanAt: number
      lastReportSentAt: number
      reportCount: number
      lastReportReceivedAt: number
    }> = []
    try {
      senderStates = sqlRows<{
        sender_key: string
        ip_address: string
        likes: number
        ban_level: number
        banned_until: number
        last_ban_at: number
        last_report_sent_at: number
        report_count: number
        last_report_received_at: number
      }>(
        this.ctx.storage.sql.exec(
          'SELECT sender_key, COALESCE(ip_address, "") AS ip_address, likes, ban_level, banned_until, last_ban_at, last_report_sent_at, report_count, last_report_received_at FROM sender_state ORDER BY likes DESC, last_ban_at DESC',
        ),
      ).map((row) => ({
        senderKey: row.sender_key,
        ipAddress: row.ip_address,
        likes: Number(row.likes),
        banLevel: Number(row.ban_level),
        bannedUntil: Number(row.banned_until),
        lastBanAt: Number(row.last_ban_at),
        lastReportSentAt: Number(row.last_report_sent_at),
        reportCount: Number(row.report_count),
        lastReportReceivedAt: Number(row.last_report_received_at),
      }))
    } catch {
      try {
        senderStates = sqlRows<{
          sender_key: string
          ip_address?: string
          likes: number
          ban_level: number
          banned_until: number
          last_ban_at: number
        }>(
          this.ctx.storage.sql.exec(
            'SELECT sender_key, COALESCE(ip_address, "") AS ip_address, likes, ban_level, banned_until, last_ban_at FROM sender_state ORDER BY likes DESC, last_ban_at DESC',
          ),
        ).map((row) => ({
          senderKey: row.sender_key,
          ipAddress: row.ip_address ?? '',
          likes: Number(row.likes),
          banLevel: Number(row.ban_level),
          bannedUntil: Number(row.banned_until),
          lastBanAt: Number(row.last_ban_at),
          lastReportSentAt: 0,
          reportCount: 0,
          lastReportReceivedAt: 0,
        }))
      } catch {}
    }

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
          this.ctx.storage.sql.exec('SELECT COUNT(*) AS count FROM sender_state WHERE last_report_received_at >= ?', now - 24 * 60 * 60 * 1000),
        )[0]?.count ?? 0,
      )
    } catch {}

    let activeBans = 0
    try {
      activeBans = Number(
        sqlRows<{ count: number }>(
          this.ctx.storage.sql.exec('SELECT COUNT(*) AS count FROM sender_state WHERE banned_until > ?', now),
        )[0]?.count ?? 0,
      )
    } catch {}

    let likesTotal = 0
    try {
      likesTotal = Number(
        sqlRows<{ count: number }>(
          this.ctx.storage.sql.exec('SELECT COALESCE(SUM(likes), 0) AS count FROM sender_state'),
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
      senderStates,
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
    const profile = client ? this.getSenderState(client.visitorKey) : { likes: 0 }
    this.send(ws, {
      type: 'state',
      words: [],
      serverTime: Date.now(),
      maxPendingWords: MAX_PENDING_WORDS,
      maxDeliveriesPerWord: MAX_DELIVERIES_PER_WORD,
      receiveCooldownMs: RECEIVE_COOLDOWN_MS,
      activeListeners: this.countActiveListeners(),
      active: Boolean(client?.active),
      profile: { likes: Number(profile.likes) },
    })
  }

  private async handlePost(ws: AttachedWebSocket, client: ClientState, payload: Extract<IncomingPayload, { type: 'post' }>) {
    const now = Date.now()
    this.cleanupTransientData(now)

    const senderState = this.getSenderState(client.visitorKey)
    if (Number(senderState.banned_until) > now) {
      const until = new Date(Number(senderState.banned_until)).toLocaleDateString('ja-JP')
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

    const recipientCapacity = this.activeRecipientCapacity(client.visitorKey)

    const recentPosts = sqlRows<{ count: number }>(
      this.ctx.storage.sql.exec('SELECT COUNT(*) AS count FROM post_activity WHERE created_at >= ?', now - POST_ACTIVITY_WINDOW_MS),
    )[0]?.count ?? 0
    const targetDeliveries = this.deliveryTarget(Number(recentPosts), recipientCapacity, Number(senderState.likes))

    const queued = sqlRows<{ count: number }>(this.ctx.storage.sql.exec('SELECT COUNT(*) AS count FROM messages'))[0]?.count ?? 0
    if (Number(queued) >= MAX_PENDING_WORDS) {
      const oldestMessage = sqlRows<{ id: string }>(
        this.ctx.storage.sql.exec('SELECT id FROM messages ORDER BY created_at ASC LIMIT 1'),
      )[0]

      if (oldestMessage) {
        this.ctx.storage.sql.exec('DELETE FROM deliveries WHERE word_id = ?', oldestMessage.id)
        this.ctx.storage.sql.exec('DELETE FROM messages WHERE id = ?', oldestMessage.id)
      }
    }

    const word: MessageRow = {
      id: createId(),
      text,
      country: client.country || 'unknown',
      created_at: now,
      sender_key: client.visitorKey,
      target_deliveries: targetDeliveries,
      delivery_count: 0,
    }
    this.ctx.storage.sql.exec(
      'INSERT INTO messages (id, text, country, created_at, sender_key, target_deliveries, delivery_count) VALUES (?, ?, ?, ?, ?, ?, 0)',
      word.id,
      word.text,
      word.country,
      word.created_at,
      word.sender_key,
      word.target_deliveries,
    )
    this.ctx.storage.sql.exec('INSERT INTO post_activity (created_at) VALUES (?)', now)
    this.recordDailyMessage(now)

    this.ctx.storage.sql.exec(
      'INSERT INTO sender_state (sender_key, ip_address) VALUES (?, ?) ON CONFLICT(sender_key) DO UPDATE SET ip_address = excluded.ip_address',
      client.visitorKey,
      client.ip || '',
    )
    this.send(ws, { type: 'posted', serverTime: now, profile: { likes: Number(senderState.likes) } })
    await this.distributeAvailableWords(now)
  }

  private activeRecipientCapacity(senderKey: string) {
    return new Set(
      [...this.clients.values()]
        .filter((client) => client.active && client.visitorKey !== senderKey)
        .map((client) => client.visitorKey),
    ).size
  }

  private deliveryTarget(recentPosts: number, recipientCapacity: number, likes: number) {
    const capacity = Math.max(1, recipientCapacity)
    let target = recentPosts === 0 ? 10 : recentPosts < Math.max(2, capacity) ? 6 : recentPosts < capacity * 2 ? 3 : 1
    if (likes >= 15) target += 2
    else if (likes >= 5) target += 1
    return Math.min(MAX_DELIVERIES_PER_WORD, capacity, target)
  }

  private async distributeAvailableWords(now = Date.now()) {
    for (const word of this.getMessages()) {
      let deliveredCount = Number(word.delivery_count)
      const currentTarget = Number(word.target_deliveries)
      const reachableTarget = Math.max(deliveredCount, Math.min(currentTarget, Math.max(1, this.activeRecipientCapacity(word.sender_key))))
      if (reachableTarget !== currentTarget) {
        this.ctx.storage.sql.exec('UPDATE messages SET target_deliveries = ? WHERE id = ?', reachableTarget, word.id)
      }

      if (deliveredCount >= reachableTarget) {
        this.ctx.storage.sql.exec('DELETE FROM messages WHERE id = ?', word.id)
        continue
      }

      for (const [ws, client] of this.clients) {
        if (!client.active) continue
        if (client.visitorKey === word.sender_key) continue
        if (now - client.lastReceivedAt < RECEIVE_COOLDOWN_MS) continue
        if (deliveredCount >= reachableTarget) break

        deliveredCount += 1
        client.lastReceivedAt = now
        this.saveClient(ws as AttachedWebSocket, client)
        this.ctx.storage.sql.exec('UPDATE messages SET delivery_count = ? WHERE id = ?', deliveredCount, word.id)
        this.send(ws, {
          type: 'word',
          word: this.publicWord({ ...word, delivery_count: deliveredCount }),
          serverTime: now,
          activeListeners: this.countActiveListeners(),
        })
      }

      if (deliveredCount >= reachableTarget) {
        this.ctx.storage.sql.exec('DELETE FROM messages WHERE id = ?', word.id)
      }
    }

    await this.scheduleNextDistribution(now)
    this.broadcastStats()
  }

  private async scheduleNextDistribution(now: number) {
    let nextDeliveryAt: number | null = null

    for (const word of this.getMessages()) {
      if (Number(word.delivery_count) >= Number(word.target_deliveries)) continue

      for (const client of this.clients.values()) {
        if (!client.active || client.visitorKey === word.sender_key) continue
        const availableAt = client.lastReceivedAt + RECEIVE_COOLDOWN_MS
        if (availableAt <= now) continue
        nextDeliveryAt = nextDeliveryAt === null ? availableAt : Math.min(nextDeliveryAt, availableAt)
      }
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
    const targetSenderKey = typeof payload.targetSenderKey === 'string' ? payload.targetSenderKey : ''
    if (!action || !wordId || !targetSenderKey) {
      this.sendError(ws, 'invalid_feedback', 'フィードバックのリクエストが無効です。')
      return
    }

    const now = Date.now()
    this.cleanupTransientData(now)

    if (action === 'like') {
      this.ctx.storage.sql.exec(
        'INSERT INTO sender_state (sender_key, likes) VALUES (?, 1) ON CONFLICT(sender_key) DO UPDATE SET likes = likes + 1',
        targetSenderKey,
      )
      this.send(ws, { type: 'feedback', wordId, action: 'like' })
      const likes = Number(this.getSenderState(targetSenderKey).likes)
      for (const [recipient, candidate] of this.clients) {
        if (candidate.visitorKey === targetSenderKey) {
          this.send(recipient, { type: 'posted', profile: { likes } })
        }
      }
      return
    }

    // action === 'ban'
    const reporterState = this.getSenderState(client.visitorKey)
    if (now - Number(reporterState.last_report_sent_at) < 24 * 60 * 60 * 1000) {
      this.sendError(ws, 'ban_limit_reached', '禁止設定は24時間に1回までです。')
      return
    }

    // 実行者の最終送信日時を更新
    this.ctx.storage.sql.exec(
      'INSERT INTO sender_state (sender_key, last_report_sent_at) VALUES (?, ?) ON CONFLICT(sender_key) DO UPDATE SET last_report_sent_at = excluded.last_report_sent_at',
      client.visitorKey,
      now,
    )

    // 受信者の通報カウント更新
    const targetState = this.getSenderState(targetSenderKey)
    const isReceivedExpired = now - Number(targetState.last_report_received_at) >= 24 * 60 * 60 * 1000
    const nextReportCount = isReceivedExpired ? 1 : Number(targetState.report_count) + 1
    let bannedUntil = 0

    if (nextReportCount >= BAN_REPORT_THRESHOLD) {
      const previousLevel = now - Number(targetState.last_ban_at) > BAN_RESET_MS ? 0 : Number(targetState.ban_level)
      const nextLevel = Math.min(previousLevel + 1, BAN_DURATIONS_MS.length)
      bannedUntil = now + BAN_DURATIONS_MS[nextLevel - 1]
      this.ctx.storage.sql.exec(
        'INSERT INTO sender_state (sender_key, ban_level, banned_until, last_ban_at, report_count, last_report_received_at) VALUES (?, ?, ?, ?, 0, ?) ON CONFLICT(sender_key) DO UPDATE SET ban_level = excluded.ban_level, banned_until = excluded.banned_until, last_ban_at = excluded.last_ban_at, report_count = 0, last_report_received_at = excluded.last_report_received_at',
        targetSenderKey,
        nextLevel,
        bannedUntil,
        now,
      )
      this.ctx.storage.sql.exec('DELETE FROM messages WHERE sender_key = ?', targetSenderKey)
    } else {
      this.ctx.storage.sql.exec(
        'INSERT INTO sender_state (sender_key, report_count, last_report_received_at) VALUES (?, ?, ?) ON CONFLICT(sender_key) DO UPDATE SET report_count = excluded.report_count, last_report_received_at = excluded.last_report_received_at',
        targetSenderKey,
        nextReportCount,
        now,
      )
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
      wordsWaiting: this.getMessages().length,
    }

    for (const ws of this.clients.keys()) {
      this.send(ws, payload)
    }
  }

  private sendError(ws: WebSocket, code: string, message: string) {
    this.send(ws, { type: 'error', code, message })
  }
}
