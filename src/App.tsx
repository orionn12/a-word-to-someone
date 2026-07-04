import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import './App.css'

type BridgeWord = {
  id: string
  text: string
  country: string
  createdAt: number
  deliveredCount: number
  maxDeliveries: number
}

type ServerState = {
  type: 'state'
  words: BridgeWord[]
  activeListeners: number
}

type ServerWord = {
  type: 'word'
  word: BridgeWord
  activeListeners: number
}

type ServerStats = {
  type: 'stats'
  activeListeners: number
  wordsWaiting: number
}

type ServerPosted = {
  type: 'posted'
}

type ServerError = {
  type: 'error'
  code: string
  message: string
}

type ServerPayload = ServerState | ServerWord | ServerStats | ServerPosted | ServerError

type SpeechRecognitionResultLike = {
  0: { transcript: string }
}

type SpeechRecognitionEventLike = {
  resultIndex: number
  results: {
    length: number
    [index: number]: SpeechRecognitionResultLike
  }
}

type SpeechRecognitionLike = {
  lang: string
  interimResults: boolean
  continuous: boolean
  start: () => void
  stop: () => void
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onend: (() => void) | null
  onerror: (() => void) | null
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor
    webkitSpeechRecognition?: SpeechRecognitionConstructor
  }
}

const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000
const MAX_LOCAL_WORDS = 5
const SAFETY_RULES = [
  {
    message: 'リンクやリンクのような文字列は送信できません。',
    pattern:
      /\b(?:https?|ftps?|file|data|blob|javascript|vbscript|chrome|edge|about|ws|wss|magnet|ipfs|smb|ssh|git):|www\.|(?:[a-z0-9-]+\.)+(?:com|net|org|jp|co|io|ai|app|dev|site|xyz|info|biz|gov|edu|tv|me|ly|gg|to|ru|cn|uk|us|de|fr|kr|sg|au|ca|br|in|id|th|vn|ph|tw|hk)\b/i,
  },
  {
    message: 'メールアドレス、IPアドレス、ローカルホストは送信できません。',
    pattern:
      /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b|\blocalhost\b|\b127\.0\.0\.1\b|\b0\.0\.0\.0\b|\[[0-9a-f:]{3,}\]/i,
  },
  {
    message: 'ファイル名、ファイルパス、実行ファイルは送信できません。',
    pattern:
      /(?:[a-z]:\\|\\\\|~\/|\/(?:etc|home|users?|var|tmp|root|private|mnt|volumes)\/|\.{1,2}[\\/]|[\\/][\w .-]+[\\/]|[\w -]+\.(?:exe|dll|bat|cmd|ps1|sh|bash|zsh|msi|apk|ipa|dmg|pkg|zip|rar|7z|tar|gz|pdf|docx?|xlsx?|pptx?|sqlite|db|pem|key|p12|pfx|env|ini|conf|config|json|yaml|yml|log)\b)/i,
  },
  {
    message: '秘密情報、認証情報、キー、個人識別情報は送信できません。',
    pattern:
      /\b(?:password|passwd|passcode|pin|otp|mfa|2fa|api[_-]?key|access[_-]?key|secret|token|bearer|jwt|oauth|cookie|session[_-]?id|private[_-]?key|ssh[_-]?key|recovery[_-]?code|seed[_-]?phrase|mnemonic|credit[_-]?card|card[_-]?number|cvv|cvc|iban|swift|routing[_-]?number|ssn|social[_-]?security|my[_-]?number|passport|driver'?s?[_-]?license)\b|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  },
  {
    message: 'コード、コマンド、攻撃に使われる可能性がある文字列は送信できません。',
    pattern:
      /<\s*\/?\s*(?:script|iframe|object|embed|link|meta|img|svg|form|input|style)\b|on\w+\s*=|\b(?:eval|Function|setTimeout|setInterval|fetch|XMLHttpRequest|document\.cookie|localStorage|sessionStorage)\s*\(|\b(?:curl|wget|powershell|pwsh|cmd\.exe|bash|sh|python|perl|ruby|node|npm|npx|ssh|scp|sudo|chmod|chown|rm\s+-rf|del\s+\/|format\s+[a-z]:|reg\s+add|DROP\s+TABLE|UNION\s+SELECT|INSERT\s+INTO|DELETE\s+FROM)\b/i,
  },
]

function getIdleTimeoutMs() {
  const value = new URLSearchParams(location.search).get('idle')
  const seconds = Number(value)
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_IDLE_TIMEOUT_MS
}

function getRegion() {
  const locale = new Intl.Locale(navigator.language || 'ja-JP')
  return locale.region || 'JP'
}

function wsUrl() {
  const isDev = location.port === '5173'
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const host = isDev ? 'localhost:4173' : location.host
  return `${protocol}//${host}/ws`
}

function getSafetyBlock(value: string) {
  return SAFETY_RULES.find((rule) => rule.pattern.test(value))
}

function getSpeechRecognition() {
  return window.SpeechRecognition || window.webkitSpeechRecognition
}

function App() {
  const [words, setWords] = useState<BridgeWord[]>([])
  const [text, setText] = useState('')
  const [activeListeners, setActiveListeners] = useState(0)
  const [connected, setConnected] = useState(false)
  const [paused, setPaused] = useState(false)
  const [error, setError] = useState('')
  const [accepted, setAccepted] = useState(() => localStorage.getItem('wordbridge.accepted') === 'yes')
  const [listening, setListening] = useState(false)
  const [voicePlayback, setVoicePlayback] = useState(false)
  const socketRef = useRef<WebSocket | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const spokenIdsRef = useRef(new Set<string>())
  const idleTimerRef = useRef<number | null>(null)

  const region = getRegion()
  const speechRecognitionAvailable = Boolean(getSpeechRecognition())
  const speechSynthesisAvailable = 'speechSynthesis' in window
  const safetyBlock = getSafetyBlock(text)
  const hasWords = words.length > 0

  const statusText = useMemo(() => {
    if (paused) return '一時停止中'
    if (!connected) return '接続中'
    return `${activeListeners}人が受信中`
  }, [activeListeners, connected, paused])

  function disconnect() {
    socketRef.current?.close()
    socketRef.current = null
    setConnected(false)
  }

  function pauseForIdle() {
    setPaused(true)
    disconnect()
  }

  function resetIdleTimer() {
    if (paused) return
    scheduleIdleTimer()
  }

  function scheduleIdleTimer() {
    if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current)
    idleTimerRef.current = window.setTimeout(pauseForIdle, getIdleTimeoutMs())
  }

  function connect() {
    if (socketRef.current?.readyState === WebSocket.OPEN) return

    const socket = new WebSocket(wsUrl())
    socketRef.current = socket

    socket.addEventListener('open', () => {
      setConnected(true)
      setError('')
      socket.send(JSON.stringify({ type: 'presence', active: true }))
    })

    socket.addEventListener('close', () => {
      setConnected(false)
    })

    socket.addEventListener('message', (event) => {
      const payload = JSON.parse(event.data) as ServerPayload
      if (payload.type === 'state') {
        setActiveListeners(payload.activeListeners)
        if (payload.words.length) {
          setWords((current) => [...current, ...payload.words].slice(-MAX_LOCAL_WORDS))
        }
      }
      if (payload.type === 'stats') {
        setActiveListeners(payload.activeListeners)
      }
      if (payload.type === 'word') {
        setActiveListeners(payload.activeListeners)
        setWords((current) => [...current, payload.word].slice(-MAX_LOCAL_WORDS))
      }
      if (payload.type === 'error') {
        setError(payload.message)
      }
    })
  }

  useEffect(() => {
    connect()
    resetIdleTimer()
    return () => {
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current)
      disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const wakeEvents = ['pointerdown', 'pointermove', 'keydown', 'scroll', 'touchstart']
    for (const eventName of wakeEvents) {
      window.addEventListener(eventName, resetIdleTimer, { passive: true })
    }

    function onVisibilityChange() {
      if (document.hidden) pauseForIdle()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      for (const eventName of wakeEvents) {
        window.removeEventListener(eventName, resetIdleTimer)
      }
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  })

  useEffect(() => {
    if (!voicePlayback || !speechSynthesisAvailable) return

    for (const word of words) {
      if (spokenIdsRef.current.has(word.id)) continue
      spokenIdsRef.current.add(word.id)
      const utterance = new SpeechSynthesisUtterance(word.text)
      utterance.lang = 'ja-JP'
      window.speechSynthesis.speak(utterance)
    }
  }, [speechSynthesisAvailable, voicePlayback, words])

  useEffect(() => {
    const activeIds = new Set(words.map((word) => word.id))
    for (const id of spokenIdsRef.current) {
      if (!activeIds.has(id)) spokenIdsRef.current.delete(id)
    }
  }, [words])

  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = '0px'
    textarea.style.height = `${Math.min(textarea.scrollHeight, 132)}px`
  }, [text])

  function acceptNotice() {
    localStorage.setItem('wordbridge.accepted', 'yes')
    setAccepted(true)
  }

  function continueBridge() {
    setPaused(false)
    setWords([])
    connect()
    scheduleIdleTimer()
  }

  function updateText(value: string) {
    setText(value)
    const block = getSafetyBlock(value)
    if (block) {
      setError(block.message)
    } else if (SAFETY_RULES.some((rule) => rule.message === error)) {
      setError('')
    }
  }

  function toggleListening() {
    if (!speechRecognitionAvailable) {
      setError('このブラウザでは音声入力を利用できません。')
      return
    }

    if (listening) {
      recognitionRef.current?.stop()
      setListening(false)
      return
    }

    const Recognition = getSpeechRecognition()
    if (!Recognition) return

    const recognition = new Recognition()
    recognition.lang = navigator.language || 'ja-JP'
    recognition.interimResults = true
    recognition.continuous = true
    recognition.onresult = (event) => {
      let transcript = ''
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        transcript += event.results[index][0].transcript
      }
      updateText(transcript.trim().slice(0, 220))
    }
    recognition.onend = () => setListening(false)
    recognition.onerror = () => {
      setListening(false)
      setError('音声入力が停止しました。')
    }
    recognitionRef.current = recognition
    recognition.start()
    setListening(true)
  }

  function sendCurrentWord() {
    if (paused) return
    const cleanText = text.trim()
    const block = getSafetyBlock(cleanText)
    if (block) {
      setError(block.message)
      return
    }
    if (!cleanText || socketRef.current?.readyState !== WebSocket.OPEN) return
    socketRef.current.send(
      JSON.stringify({
        type: 'post',
        text: cleanText,
        country: region,
      }),
    )
    setText('')
    setError('')
    resetIdleTimer()
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    sendCurrentWord()
  }

  return (
    <main
      className="app-shell"
      onCopy={(event) => {
        if ((event.target as HTMLElement).closest('.word-stream')) event.preventDefault()
      }}
      onCut={(event) => {
        if ((event.target as HTMLElement).closest('.word-stream')) event.preventDefault()
      }}
      onContextMenu={(event) => {
        if ((event.target as HTMLElement).closest('.word-stream')) event.preventDefault()
      }}
    >
      {!accepted && (
        <section className="notice" aria-labelledby="notice-title">
          <div>
            <p className="eyebrow">国内向けサンプル</p>
            <h1 id="notice-title">WordBridgeを使う前に</h1>
            <p>
              ここは公開に近い言葉の流れです。個人情報、機密情報、パスワード、
              業務秘密、違法または有害な内容は入力しないでください。
            </p>
          </div>
          <button type="button" onClick={acceptNotice}>
            理解してはじめる
          </button>
        </section>
      )}

      {paused && (
        <section className="idle-modal" aria-labelledby="idle-title" role="dialog" aria-modal="true">
          <div>
            <p className="eyebrow">受信を一時停止しました</p>
            <h2 id="idle-title">まだ見ていますか？</h2>
            <p>
              しばらく操作がなかったため、言葉の受信を止めています。
              続けるまで、この画面には新しい言葉は届きません。
            </p>
            <button type="button" onClick={continueBridge}>
              続ける
            </button>
          </div>
        </section>
      )}

      <header className="topbar">
        <div>
          <p className="brand">WordBridge</p>
          <p className="tagline">言葉は少しだけ届いて、静かに消える</p>
        </div>
        <div className="top-right">
          <div className="live-status" aria-live="polite">
            <span className={connected && !paused ? 'dot online' : 'dot'} />
            {statusText}
          </div>
          <div className="top-actions" aria-label="WordBridge controls">
            <button
              className={voicePlayback ? 'top-icon active' : 'top-icon'}
              type="button"
              disabled={!speechSynthesisAvailable}
              onClick={() => setVoicePlayback((value) => !value)}
              title={voicePlayback ? '自動読み上げオン' : '自動読み上げオフ'}
              aria-pressed={voicePlayback}
            >
              )))
            </button>
          </div>
        </div>
      </header>

      <section className="stage" aria-label="届いた言葉">
        {hasWords ? (
          <div className="word-stream">
            {words.map((word) => (
              <article className="word-item" key={word.id} tabIndex={-1} aria-label="届いた言葉">
                <p>{word.text}</p>
                <div className="word-meta">
                  <span>{word.country || 'JP'}</span>
                  <span>
                    {word.deliveredCount}/{word.maxDeliveries}人に届きました
                  </span>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <h1>どんな言葉が届くでしょう？</h1>
            <p>発言していなくても受信できます。同じ画面に連続では届きにくい設計です。</p>
          </div>
        )}
      </section>

      <form className="composer" onSubmit={submit} aria-label="言葉を送る">
        <div className="composer-main">
          <textarea
            ref={textareaRef}
            id="word-input"
            maxLength={220}
            value={text}
            placeholder={paused ? '受信を一時停止中です...' : '言葉を送る...'}
            rows={1}
            disabled={paused}
            onChange={(event) => updateText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                sendCurrentWord()
              }
            }}
          />
          <button
            className={listening ? 'icon-button active' : 'icon-button'}
            type="button"
            disabled={paused || !speechRecognitionAvailable}
            onClick={toggleListening}
            title={speechRecognitionAvailable ? '音声入力' : '音声入力は利用できません'}
          >
            音声
          </button>
          <button
            className="send-button"
            type="submit"
            disabled={paused || !connected || !text.trim() || Boolean(safetyBlock)}
          >
            送信
          </button>
        </div>
        {error && (
          <div className="composer-footer">
            <span className="error">{error}</span>
          </div>
        )}
      </form>
    </main>
  )
}

export default App
