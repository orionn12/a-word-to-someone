import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import './App.css'

type BridgeWord = {
  id: string
  text: string
  sourceLanguage: string
  targetLanguage: string
  country: string
  createdAt: number
  deliveredCount: number
  maxDeliveries: number
}

type ServerState = {
  type: 'state'
  words: BridgeWord[]
  serverTime: number
  maxWords: number
  maxDeliveriesPerWord: number
  activeListeners: number
  active: boolean
}

type ServerWord = {
  type: 'word'
  word: BridgeWord
  serverTime: number
  activeListeners: number
}

type ServerStats = {
  type: 'stats'
  serverTime: number
  maxWords: number
  maxDeliveriesPerWord: number
  activeListeners: number
  wordsWaiting: number
}

type ServerPosted = {
  type: 'posted'
  serverTime: number
}

type ServerError = {
  type: 'error'
  code: string
  message: string
}

type ServerPayload = ServerState | ServerWord | ServerStats | ServerPosted | ServerError

type TranslationStatus = 'idle' | 'translated' | 'unavailable' | 'failed'

type DisplayWord = BridgeWord & {
  displayText: string
  translationStatus: TranslationStatus
}

type TranslatorCtor = {
  availability?: (options: {
    sourceLanguage: string
    targetLanguage: string
  }) => Promise<'readily' | 'after-download' | 'no'>
  create: (options: {
    sourceLanguage: string
    targetLanguage: string
  }) => Promise<{ translate: (text: string) => Promise<string> }>
}

type LanguageDetectorCtor = {
  availability?: () => Promise<'readily' | 'after-download' | 'no'>
  create: () => Promise<{
    detect: (text: string) => Promise<Array<{ detectedLanguage: string; confidence: number }>>
  }>
}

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
    Translator?: TranslatorCtor
    LanguageDetector?: LanguageDetectorCtor
    SpeechRecognition?: SpeechRecognitionConstructor
    webkitSpeechRecognition?: SpeechRecognitionConstructor
  }
}

const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000
const MAX_LOCAL_WORDS = 5
const SAFETY_RULES = [
  {
    message: 'Links and link-like text cannot be sent.',
    pattern:
      /\b(?:https?|ftps?|file|data|blob|javascript|vbscript|chrome|edge|about|ws|wss|magnet|ipfs|smb|ssh|git):|www\.|(?:[a-z0-9-]+\.)+(?:com|net|org|jp|co|io|ai|app|dev|site|xyz|info|biz|gov|edu|tv|me|ly|gg|to|ru|cn|uk|us|de|fr|kr|sg|au|ca|br|in|id|th|vn|ph|tw|hk)\b/i,
  },
  {
    message: 'Email addresses, IP addresses, and local hosts cannot be sent.',
    pattern:
      /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b|\blocalhost\b|\b127\.0\.0\.1\b|\b0\.0\.0\.0\b|\[[0-9a-f:]{3,}\]/i,
  },
  {
    message: 'File names, file paths, and executable file references cannot be sent.',
    pattern:
      /(?:[a-z]:\\|\\\\|~\/|\/(?:etc|home|users?|var|tmp|root|private|mnt|volumes)\/|\.{1,2}[\\/]|[\\/][\w .-]+[\\/]|[\w -]+\.(?:exe|dll|bat|cmd|ps1|sh|bash|zsh|msi|apk|ipa|dmg|pkg|zip|rar|7z|tar|gz|pdf|docx?|xlsx?|pptx?|sqlite|db|pem|key|p12|pfx|env|ini|conf|config|json|yaml|yml|log)\b)/i,
  },
  {
    message: 'Secrets, credentials, keys, and personal identifiers cannot be sent.',
    pattern:
      /\b(?:password|passwd|passcode|pin|otp|mfa|2fa|api[_-]?key|access[_-]?key|secret|token|bearer|jwt|oauth|cookie|session[_-]?id|private[_-]?key|ssh[_-]?key|recovery[_-]?code|seed[_-]?phrase|mnemonic|credit[_-]?card|card[_-]?number|cvv|cvc|iban|swift|routing[_-]?number|ssn|social[_-]?security|my[_-]?number|passport|driver'?s?[_-]?license)\b|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  },
  {
    message: 'Code, commands, and injection-like text cannot be sent.',
    pattern:
      /<\s*\/?\s*(?:script|iframe|object|embed|link|meta|img|svg|form|input|style)\b|on\w+\s*=|\b(?:eval|Function|setTimeout|setInterval|fetch|XMLHttpRequest|document\.cookie|localStorage|sessionStorage)\s*\(|\b(?:curl|wget|powershell|pwsh|cmd\.exe|bash|sh|python|perl|ruby|node|npm|npx|ssh|scp|sudo|chmod|chown|rm\s+-rf|del\s+\/|format\s+[a-z]:|reg\s+add|DROP\s+TABLE|UNION\s+SELECT|INSERT\s+INTO|DELETE\s+FROM)\b/i,
  },
]

const uiMessageTranslations: Record<string, Record<string, string>> = {
  ja: {
    'Links and link-like text cannot be sent.':
      '\u30ea\u30f3\u30af\u3084\u30ea\u30f3\u30af\u306e\u3088\u3046\u306a\u6587\u5b57\u5217\u306f\u9001\u4fe1\u3067\u304d\u307e\u305b\u3093\u3002',
    'Email addresses, IP addresses, and local hosts cannot be sent.':
      '\u30e1\u30fc\u30eb\u30a2\u30c9\u30ec\u30b9\u3001IP\u30a2\u30c9\u30ec\u30b9\u3001\u30ed\u30fc\u30ab\u30eb\u30db\u30b9\u30c8\u306f\u9001\u4fe1\u3067\u304d\u307e\u305b\u3093\u3002',
    'File names, file paths, and executable file references cannot be sent.':
      '\u30d5\u30a1\u30a4\u30eb\u540d\u3001\u30d5\u30a1\u30a4\u30eb\u30d1\u30b9\u3001\u5b9f\u884c\u30d5\u30a1\u30a4\u30eb\u306f\u9001\u4fe1\u3067\u304d\u307e\u305b\u3093\u3002',
    'Secrets, credentials, keys, and personal identifiers cannot be sent.':
      '\u79d8\u5bc6\u60c5\u5831\u3001\u8a8d\u8a3c\u60c5\u5831\u3001\u30ad\u30fc\u3001\u500b\u4eba\u8b58\u5225\u60c5\u5831\u306f\u9001\u4fe1\u3067\u304d\u307e\u305b\u3093\u3002',
    'Code, commands, and injection-like text cannot be sent.':
      '\u30b3\u30fc\u30c9\u3001\u30b3\u30de\u30f3\u30c9\u3001\u653b\u6483\u306b\u4f7f\u308f\u308c\u308b\u53ef\u80fd\u6027\u304c\u3042\u308b\u6587\u5b57\u5217\u306f\u9001\u4fe1\u3067\u304d\u307e\u305b\u3093\u3002',
    'No active listeners are here right now.':
      '\u4eca\u306f\u53d7\u3051\u53d6\u308c\u308b\u4eba\u304c\u3044\u307e\u305b\u3093\u3002',
    'Please wait a moment before sending more words.':
      '\u9023\u7d9a\u9001\u4fe1\u3092\u907f\u3051\u308b\u305f\u3081\u3001\u5c11\u3057\u5f85\u3063\u3066\u304f\u3060\u3055\u3044\u3002',
    'Voice input is not supported in this browser.':
      '\u3053\u306e\u30d6\u30e9\u30a6\u30b6\u3067\u306f\u97f3\u58f0\u5165\u529b\u3092\u5229\u7528\u3067\u304d\u307e\u305b\u3093\u3002',
    'Voice input stopped.': '\u97f3\u58f0\u5165\u529b\u304c\u505c\u6b62\u3057\u307e\u3057\u305f\u3002',
    'Write a word before sending.':
      '\u9001\u4fe1\u3059\u308b\u524d\u306b\u8a00\u8449\u3092\u5165\u529b\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
  },
}

function getIdleTimeoutMs() {
  const value = new URLSearchParams(location.search).get('idle')
  const seconds = Number(value)
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_IDLE_TIMEOUT_MS
}

function normalizeLanguage(locale: string) {
  return locale.toLowerCase().split('-')[0] || 'en'
}

function getBrowserLanguage() {
  return normalizeLanguage(navigator.language || 'ja')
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

function toSpeechLocale(language: string) {
  if (language === 'ja') return 'ja-JP'
  if (language === 'ko') return 'ko-KR'
  if (language === 'zh') return 'zh-CN'
  if (language === 'es') return 'es-ES'
  return 'en-US'
}

function inferLanguage(text: string) {
  if (/[\uac00-\ud7af]/.test(text)) return 'ko'
  if (/[\u3040-\u30ff]/.test(text)) return 'ja'
  if (/[\u3400-\u9fff]/.test(text)) return 'zh'
  if (/[\u00e1\u00e9\u00ed\u00f3\u00fa\u00fc\u00f1\u00bf\u00a1]/i.test(text)) return 'es'
  return 'en'
}

async function detectLanguage(text: string) {
  if (!window.LanguageDetector) return inferLanguage(text)

  try {
    const availability = await window.LanguageDetector.availability?.()
    if (availability === 'no') return inferLanguage(text)
    const detector = await window.LanguageDetector.create()
    const results = await detector.detect(text)
    return normalizeLanguage(results[0]?.detectedLanguage || inferLanguage(text))
  } catch {
    return inferLanguage(text)
  }
}

async function translateText(
  text: string,
  sourceLanguage: string,
  targetLanguage: string,
): Promise<{ text: string; status: TranslationStatus }> {
  if (!targetLanguage || targetLanguage === 'auto') return { text, status: 'idle' }
  if (!window.Translator) return { text, status: 'unavailable' }

  try {
    const source = sourceLanguage === 'auto' ? await detectLanguage(text) : sourceLanguage
    if (source === targetLanguage) return { text, status: 'idle' }
    const options = { sourceLanguage: source, targetLanguage }
    const availability = await window.Translator.availability?.(options)
    if (availability === 'no') return { text, status: 'unavailable' }
    const translator = await window.Translator.create(options)
    return { text: await translator.translate(text), status: 'translated' }
  } catch {
    return { text, status: 'failed' }
  }
}

async function translateUiMessage(message: string, targetLanguage: string) {
  const fallback = uiMessageTranslations[targetLanguage]?.[message] || message
  if (!message || targetLanguage === 'en') return message
  const result = await translateText(message, 'en', targetLanguage)
  return result.status === 'translated' ? result.text : fallback
}

function App() {
  const [words, setWords] = useState<BridgeWord[]>([])
  const [displayWords, setDisplayWords] = useState<DisplayWord[]>([])
  const [text, setText] = useState('')
  const [activeListeners, setActiveListeners] = useState(0)
  const [connected, setConnected] = useState(false)
  const [paused, setPaused] = useState(false)
  const [error, setError] = useState('')
  const [translatedError, setTranslatedError] = useState('')
  const [accepted, setAccepted] = useState(() => localStorage.getItem('wordbridge.accepted') === 'yes')
  const [targetLanguage] = useState(getBrowserLanguage)
  const [listening, setListening] = useState(false)
  const [translationEnabled, setTranslationEnabled] = useState(false)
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
  const hasWords = displayWords.length > 0

  const statusText = useMemo(() => {
    if (paused) return 'paused'
    if (!connected) return 'connecting'
    return `${activeListeners} active`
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
      if (document.hidden) {
        pauseForIdle()
      }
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
    let cancelled = false
    async function runTranslations() {
      if (!translationEnabled) {
        setDisplayWords(words.map((word) => ({ ...word, displayText: word.text, translationStatus: 'idle' })))
        return
      }

      const translated = await Promise.all(
        words.map(async (word) => {
          const result = await translateText(word.text, word.sourceLanguage, targetLanguage)
          return { ...word, displayText: result.text, translationStatus: result.status }
        }),
      )
      if (!cancelled) setDisplayWords(translated)
    }
    runTranslations()
    return () => {
      cancelled = true
    }
  }, [targetLanguage, translationEnabled, words])

  useEffect(() => {
    if (!voicePlayback || !speechSynthesisAvailable) return

    for (const word of displayWords) {
      if (spokenIdsRef.current.has(word.id)) continue
      spokenIdsRef.current.add(word.id)
      const utterance = new SpeechSynthesisUtterance(word.displayText)
      utterance.lang = toSpeechLocale(targetLanguage)
      window.speechSynthesis.speak(utterance)
    }
  }, [displayWords, speechSynthesisAvailable, targetLanguage, voicePlayback])

  useEffect(() => {
    const activeIds = new Set(words.map((word) => word.id))
    for (const id of spokenIdsRef.current) {
      if (!activeIds.has(id)) spokenIdsRef.current.delete(id)
    }
  }, [words])

  useEffect(() => {
    let cancelled = false
    async function translateError() {
      if (!error) {
        setTranslatedError('')
        return
      }

      const result = await translateUiMessage(error, targetLanguage)
      if (!cancelled) setTranslatedError(result)
    }
    translateError()
    return () => {
      cancelled = true
    }
  }, [error, targetLanguage])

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
    setDisplayWords([])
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
      setError('Voice input is not supported in this browser.')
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
      setError('Voice input stopped.')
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
        sourceLanguage: 'auto',
        targetLanguage,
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
            <p className="eyebrow">Japan-only sample</p>
            <h1 id="notice-title">Before using WordBridge</h1>
            <p>
              WordBridge is a public-like flow of words. Do not enter personal data,
              secrets, passwords, business confidential information, or illegal or harmful
              content.
            </p>
          </div>
          <button type="button" onClick={acceptNotice}>
            I understand
          </button>
        </section>
      )}

      {paused && (
        <section className="idle-modal" aria-labelledby="idle-title" role="dialog" aria-modal="true">
          <div>
            <p className="eyebrow">Bridge paused</p>
            <h2 id="idle-title">Still here?</h2>
            <p>
              WordBridge paused receiving because there was no activity. Words will not be
              delivered to this screen until you continue.
            </p>
            <button type="button" onClick={continueBridge}>
              Continue
            </button>
          </div>
        </section>
      )}

      <header className="topbar">
        <div>
          <p className="brand">WordBridge</p>
          <p className="tagline">A word reaches a few people, then fades</p>
        </div>
        <div className="top-right">
          <div className="live-status" aria-live="polite">
            <span className={connected && !paused ? 'dot online' : 'dot'} />
            {statusText}
          </div>
          <div className="top-actions" aria-label="WordBridge controls">
            <button
              className={translationEnabled ? 'top-icon active' : 'top-icon'}
              type="button"
              onClick={() => setTranslationEnabled((value) => !value)}
              title={translationEnabled ? 'Automatic translation on' : 'Automatic translation off'}
              aria-pressed={translationEnabled}
            >
              Aa
            </button>
            <button
              className={voicePlayback ? 'top-icon active' : 'top-icon'}
              type="button"
              disabled={!speechSynthesisAvailable}
              onClick={() => setVoicePlayback((value) => !value)}
              title={voicePlayback ? 'Automatic voice playback on' : 'Automatic voice playback off'}
              aria-pressed={voicePlayback}
            >
              )))
            </button>
          </div>
        </div>
      </header>

      <section className="stage" aria-label="Live words">
        {hasWords ? (
          <div className="word-stream">
            {displayWords.map((word) => (
              <article className="word-item" key={word.id} tabIndex={-1} aria-label="Received word">
                <p>{word.displayText}</p>
                <div className="word-meta">
                  <span>{word.country || 'JP'}</span>
                  <span>
                    {word.deliveredCount}/{word.maxDeliveries} reached
                  </span>
                  <span>{word.translationStatus === 'translated' ? 'translated' : 'original'}</span>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <h1>What will cross the bridge?</h1>
            <p>Five words can stay here. Each word disappears after reaching a few people.</p>
          </div>
        )}
      </section>

      <form className="composer" onSubmit={submit} aria-label="Send a word">
        <div className="composer-main">
          <textarea
            ref={textareaRef}
            id="word-input"
            maxLength={220}
            value={text}
            placeholder={paused ? 'Receiving is paused...' : 'Send a word to the room...'}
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
            title={speechRecognitionAvailable ? 'Voice input' : 'Voice input is not supported'}
          >
            Mic
          </button>
          <button
            className="send-button"
            type="submit"
            disabled={paused || !connected || !text.trim() || Boolean(safetyBlock)}
          >
            Send
          </button>
        </div>
        {translatedError && (
          <div className="composer-footer">
            <span className="error">{translatedError}</span>
          </div>
        )}
      </form>
    </main>
  )
}

export default App
