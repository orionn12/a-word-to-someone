import { DurableObject } from 'cloudflare:workers'

interface Env {
  ASSETS: Fetcher
  ROOM: DurableObjectNamespace<WordBridgeRoom>
}

type ClientState = {
  id: string
  country: string
  active: boolean
  lastReceivedAt: number
  recentPosts: number[]
}

type BridgeWord = {
  id: string
  text: string
  country: string
  createdAt: number
  senderId: string
  deliveredTo: Set<string>
}

type IncomingPayload =
  | { type: 'presence'; active: boolean }
  | { type: 'post'; text?: unknown; country?: unknown }

type AttachedWebSocket = WebSocket & {
  serializeAttachment: (attachment: ClientState) => void
  deserializeAttachment: () => ClientState | undefined
}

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

function createId() {
  return crypto.randomUUID()
}

function sanitizeText(value: unknown) {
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

function getSafetyBlock(value: unknown) {
  const text = String(value ?? '')
  return SAFETY_RULES.find((rule) => rule.pattern.test(text))
}

function isBridgePayload(value: unknown): value is IncomingPayload {
  return Boolean(value && typeof value === 'object' && 'type' in value)
}

function countryFromRequest(request: Request) {
  return request.headers.get('cf-ipcountry') || 'unknown'
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url)

    if (url.pathname === '/ws' || url.pathname === '/health') {
      const id = env.ROOM.idFromName('global')
      return env.ROOM.get(id).fetch(request)
    }

    return env.ASSETS.fetch(request)
  },
}

export class WordBridgeRoom extends DurableObject {
  private clients = new Map<WebSocket, ClientState>()
  private words: BridgeWord[] = []

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)

    for (const socket of ctx.getWebSockets() as AttachedWebSocket[]) {
      const client = socket.deserializeAttachment()
      if (client) this.clients.set(socket, client)
    }
  }

  async fetch(request: Request) {
    const url = new URL(request.url)

    if (url.pathname === '/health') {
      return Response.json({
        ok: true,
        activeListeners: this.countActiveListeners(),
        connections: this.clients.size,
        words: this.words.length,
        maxWords: MAX_WORDS,
        maxDeliveriesPerWord: MAX_DELIVERIES_PER_WORD,
        receiveCooldownSeconds: RECEIVE_COOLDOWN_MS / 1000,
      })
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 })
    }

    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair) as [WebSocket, AttachedWebSocket]
    const clientState: ClientState = {
      id: createId(),
      country: countryFromRequest(request),
      active: true,
      lastReceivedAt: 0,
      recentPosts: [],
    }

    server.serializeAttachment(clientState)
    this.ctx.acceptWebSocket(server)
    this.clients.set(server, clientState)
    this.sendSnapshot(server)
    this.distributeAvailableWords()

    return new Response(null, { status: 101, webSocket: client })
  }

  webSocketMessage(ws: AttachedWebSocket, message: string | ArrayBuffer) {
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

    if (payload.type === 'presence') {
      client.active = Boolean(payload.active)
      this.saveClient(ws, client)
      this.sendSnapshot(ws)
      this.distributeAvailableWords()
      return
    }

    if (payload.type !== 'post') {
      this.sendError(ws, 'unknown_type', '未対応のメッセージ形式です。')
      return
    }

    if (this.isRateLimited(client)) {
      this.saveClient(ws, client)
      this.sendError(ws, 'rate_limited', '連続送信を避けるため、少し待ってください。')
      return
    }

    const text = sanitizeText(payload.text)
    if (!text) {
      this.sendError(ws, 'empty_text', '送信する前に言葉を入力してください。')
      return
    }

    const safetyBlock = getSafetyBlock(payload.text)
    if (safetyBlock) {
      this.sendError(ws, safetyBlock.code, safetyBlock.message)
      return
    }

    const now = Date.now()
    const recipients = [...this.clients.values()].filter(
      (candidate) =>
        candidate.active &&
        candidate.id !== client.id &&
        now - candidate.lastReceivedAt >= RECEIVE_COOLDOWN_MS,
    )

    if (recipients.length === 0) {
      this.sendError(ws, 'no_active_listeners', '今は受け取れる人がいません。')
      return
    }

    this.words = [
      ...this.words,
      {
        id: createId(),
        text,
        country: sanitizeText(payload.country || client.country) || 'unknown',
        createdAt: now,
        senderId: client.id,
        deliveredTo: new Set(),
      },
    ].slice(-MAX_WORDS)

    this.send(ws, { type: 'posted', serverTime: now })
    this.distributeAvailableWords()
  }

  webSocketClose(ws: WebSocket) {
    this.clients.delete(ws)
    this.broadcastStats()
  }

  webSocketError(ws: WebSocket) {
    this.clients.delete(ws)
    this.broadcastStats()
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

  private publicWord(word: BridgeWord) {
    return {
      id: word.id,
      text: word.text,
      country: word.country,
      createdAt: word.createdAt,
      deliveredCount: word.deliveredTo.size,
      maxDeliveries: MAX_DELIVERIES_PER_WORD,
    }
  }

  private removeFullyDeliveredWords() {
    this.words = this.words.filter((word) => word.deliveredTo.size < MAX_DELIVERIES_PER_WORD)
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
    this.send(ws, {
      type: 'state',
      words: [],
      serverTime: Date.now(),
      maxWords: MAX_WORDS,
      maxDeliveriesPerWord: MAX_DELIVERIES_PER_WORD,
      receiveCooldownMs: RECEIVE_COOLDOWN_MS,
      activeListeners: this.countActiveListeners(),
      active: Boolean(client?.active),
    })
  }

  private distributeAvailableWords() {
    this.removeFullyDeliveredWords()
    const now = Date.now()

    for (const word of this.words) {
      if (word.deliveredTo.size >= MAX_DELIVERIES_PER_WORD) continue

      for (const [ws, client] of this.clients) {
        if (!client.active) continue
        if (word.senderId === client.id) continue
        if (word.deliveredTo.has(client.id)) continue
        if (now - client.lastReceivedAt < RECEIVE_COOLDOWN_MS) continue
        if (word.deliveredTo.size >= MAX_DELIVERIES_PER_WORD) break

        word.deliveredTo.add(client.id)
        client.lastReceivedAt = now
        this.saveClient(ws as AttachedWebSocket, client)
        this.send(ws, {
          type: 'word',
          word: this.publicWord(word),
          serverTime: Date.now(),
          activeListeners: this.countActiveListeners(),
        })
      }
    }

    this.removeFullyDeliveredWords()
    this.broadcastStats()
  }

  private broadcastStats() {
    const payload = {
      type: 'stats',
      serverTime: Date.now(),
      maxWords: MAX_WORDS,
      maxDeliveriesPerWord: MAX_DELIVERIES_PER_WORD,
      receiveCooldownMs: RECEIVE_COOLDOWN_MS,
      activeListeners: this.countActiveListeners(),
      wordsWaiting: this.words.length,
    }

    for (const ws of this.clients.keys()) {
      this.send(ws, payload)
    }
  }

  private isRateLimited(client: ClientState) {
    const now = Date.now()
    client.recentPosts = client.recentPosts.filter((time) => now - time < RATE_WINDOW_MS)
    client.recentPosts.push(now)
    return client.recentPosts.length > RATE_LIMIT
  }

  private sendError(ws: WebSocket, code: string, message: string) {
    this.send(ws, { type: 'error', code, message })
  }
}
