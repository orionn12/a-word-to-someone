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
  expiresAt: number
}

type ServerState = {
  type: 'state'
  words: BridgeWord[]
  serverTime: number
  maxWords: number
  ttlMs: number
  clients: number
}

type ServerError = {
  type: 'error'
  code: string
  message: string
}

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
  isFinal: boolean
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

const disclaimerCopy: Record<string, { title: string; body: string; accept: string }> = {
  ja: {
    title: '\u0057\u006f\u0072\u0064\u0042\u0072\u0069\u0064\u0067\u0065 \u3092\u4f7f\u3046\u524d\u306b',
    body:
      '\u3053\u3053\u306f\u516c\u958b\u306b\u8fd1\u3044\u8a00\u8449\u306e\u6d41\u308c\u3067\u3059\u3002\u500b\u4eba\u60c5\u5831\u3001\u6a5f\u5bc6\u60c5\u5831\u3001\u30d1\u30b9\u30ef\u30fc\u30c9\u3001\u696d\u52d9\u79d8\u5bc6\u3001\u9055\u6cd5\u30fb\u6709\u5bb3\u306a\u5185\u5bb9\u306f\u5165\u529b\u3057\u306a\u3044\u3067\u304f\u3060\u3055\u3044\u3002\u6295\u7a3f\u5185\u5bb9\u306e\u8cac\u4efb\u306f\u6295\u7a3f\u8005\u672c\u4eba\u306b\u3042\u308a\u3001\u904b\u55b6\u8005\u306f\u5185\u5bb9\u306e\u4fdd\u5b58\u3001\u79d8\u5bc6\u4fdd\u6301\u3001\u640d\u5bb3\u88dc\u511f\u3092\u7d04\u675f\u3057\u307e\u305b\u3093\u3002',
    accept: '\u7406\u89e3\u3057\u3066\u306f\u3058\u3081\u308b',
  },
  en: {
    title: 'Before using WordBridge',
    body:
      'This is a public-like flow of words. Do not enter personal data, secrets, passwords, business confidential information, or illegal or harmful content. You are responsible for what you post. The operator does not promise storage, confidentiality, or compensation for damages.',
    accept: 'I understand',
  },
  ko: {
    title: 'Before using WordBridge',
    body:
      'Do not enter personal data, secrets, passwords, confidential information, or illegal or harmful content. You are responsible for what you post. The operator does not promise storage, confidentiality, or compensation for damages.',
    accept: 'I understand',
  },
  zh: {
    title: 'Before using WordBridge',
    body:
      'Do not enter personal data, secrets, passwords, confidential information, or illegal or harmful content. You are responsible for what you post. The operator does not promise storage, confidentiality, or compensation for damages.',
    accept: 'I understand',
  },
  es: {
    title: 'Antes de usar WordBridge',
    body:
      'Este es un flujo de palabras casi publico. No introduzcas datos personales, secretos, contrasenas, informacion confidencial comercial ni contenido ilegal o danino. Eres responsable de lo que publicas. El operador no promete almacenamiento, confidencialidad ni compensacion por danos.',
    accept: 'Entiendo',
  },
}

const supportedNoticeLanguages = Object.keys(disclaimerCopy)
const regionNames = new Intl.DisplayNames(['en'], { type: 'region' })
const uiMessageTranslations: Record<string, Record<string, string>> = {
  ja: {
    'Links and link-like text cannot be sent.': 'リンクやリンクのような文字列は送信できません。',
    'Email addresses, IP addresses, and local hosts cannot be sent.':
      'メールアドレス、IPアドレス、ローカルホストは送信できません。',
    'File names, file paths, and executable file references cannot be sent.':
      'ファイル名、ファイルパス、実行ファイルへの参照は送信できません。',
    'Secrets, credentials, keys, and personal identifiers cannot be sent.':
      '秘密情報、認証情報、キー、個人識別情報は送信できません。',
    'Code, commands, and injection-like text cannot be sent.':
      'コード、コマンド、攻撃に使われる可能性がある文字列は送信できません。',
    'Voice input is not supported in this browser.': 'このブラウザでは音声入力を利用できません。',
    'Voice input stopped.': '音声入力が停止しました。',
    'Please wait a moment before sending more words.': '連続送信を避けるため、少し待ってから送信してください。',
    'Write a word before sending.': '送信する前に言葉を入力してください。',
  },
}

function normalizeLanguage(locale: string) {
  return locale.toLowerCase().split('-')[0] || 'en'
}

function getBrowserLanguage() {
  return normalizeLanguage(navigator.language || 'en')
}

function getNoticeLanguage() {
  const language = getBrowserLanguage()
  return supportedNoticeLanguages.includes(language) ? language : 'en'
}

function getRegion() {
  const locale = new Intl.Locale(navigator.language || 'en')
  return locale.region || 'unknown'
}

function getRegionLabel(region: string) {
  if (!region || region === 'unknown') return 'Unknown'
  return regionNames.of(region.toUpperCase()) || region.toUpperCase()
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
  if (/[áéíóúüñ¿¡]/i.test(text)) return 'es'
  return 'en'
}

async function detectLanguage(text: string) {
  if (!window.LanguageDetector) {
    return inferLanguage(text)
  }

  try {
    const availability = await window.LanguageDetector.availability?.()
    if (availability === 'no') {
      return inferLanguage(text)
    }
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
  if (!targetLanguage || targetLanguage === 'auto') {
    return { text, status: 'idle' }
  }

  if (!window.Translator) {
    return { text, status: 'unavailable' }
  }

  try {
    const source = sourceLanguage === 'auto' ? await detectLanguage(text) : sourceLanguage
    if (source === targetLanguage) {
      return { text, status: 'idle' }
    }
    const options = { sourceLanguage: source, targetLanguage }
    const availability = await window.Translator.availability?.(options)
    if (availability === 'no') {
      return { text, status: 'unavailable' }
    }
    const translator = await window.Translator.create(options)
    const translated = await translator.translate(text)
    return { text: translated, status: 'translated' }
  } catch {
    return { text, status: 'failed' }
  }
}

async function translateUiMessage(message: string, targetLanguage: string) {
  const fallback = uiMessageTranslations[targetLanguage]?.[message] || message
  if (!message || targetLanguage === 'en') {
    return message
  }

  const result = await translateText(message, 'en', targetLanguage)
  return result.status === 'translated' ? result.text : fallback
}

function App() {
  const [words, setWords] = useState<BridgeWord[]>([])
  const [displayWords, setDisplayWords] = useState<DisplayWord[]>([])
  const [text, setText] = useState('')
  const [clients, setClients] = useState(0)
  const [connected, setConnected] = useState(false)
  const [error, setError] = useState('')
  const [translatedError, setTranslatedError] = useState('')
  const [accepted, setAccepted] = useState(() => localStorage.getItem('wordbridge.accepted') === 'yes')
  const [targetLanguage] = useState(getBrowserLanguage)
  const [serverNow, setServerNow] = useState(Date.now())
  const [listening, setListening] = useState(false)
  const [translationEnabled, setTranslationEnabled] = useState(true)
  const [voicePlayback, setVoicePlayback] = useState(false)
  const socketRef = useRef<WebSocket | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const spokenIdsRef = useRef(new Set<string>())

  const notice = disclaimerCopy[getNoticeLanguage()] ?? disclaimerCopy.en
  const region = getRegion()
  const speechRecognitionAvailable = Boolean(getSpeechRecognition())
  const speechSynthesisAvailable = 'speechSynthesis' in window
  const safetyBlock = getSafetyBlock(text)

  useEffect(() => {
    const socket = new WebSocket(wsUrl())
    socketRef.current = socket

    socket.addEventListener('open', () => {
      setConnected(true)
      setError('')
    })

    socket.addEventListener('close', () => {
      setConnected(false)
    })

    socket.addEventListener('message', (event) => {
      const payload = JSON.parse(event.data) as ServerState | ServerError
      if (payload.type === 'state') {
        setWords(payload.words)
        setClients(payload.clients)
        setServerNow(payload.serverTime)
      }
      if (payload.type === 'error') {
        setError(payload.message)
      }
    })

    return () => {
      socket.close()
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    async function runTranslations() {
      if (!translationEnabled) {
        setDisplayWords(
          words.map((word) => ({
            ...word,
            displayText: word.text,
            translationStatus: 'idle',
          })),
        )
        return
      }

      const translated = await Promise.all(
        words.map(async (word) => {
          const result = await translateText(word.text, word.sourceLanguage, targetLanguage)
          return {
            ...word,
            displayText: result.text,
            translationStatus: result.status,
          }
        }),
      )
      if (!cancelled) {
        setDisplayWords(translated)
      }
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
      utterance.rate = 1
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
    const timer = window.setInterval(() => setServerNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    let cancelled = false
    async function translateError() {
      if (!error) {
        setTranslatedError('')
        return
      }

      const result = await translateUiMessage(error, targetLanguage)
      if (!cancelled) {
        setTranslatedError(result)
      }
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

  const hasWords = displayWords.length > 0

  const statusText = useMemo(() => {
    if (!connected) return 'reconnecting'
    return `${clients} online`
  }, [clients, connected])

  function acceptNotice() {
    localStorage.setItem('wordbridge.accepted', 'yes')
    setAccepted(true)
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
    recognition.lang = navigator.language || 'en-US'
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
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    sendCurrentWord()
  }

  return (
    <main
      className="app-shell"
      onCopy={(event) => {
        if ((event.target as HTMLElement).closest('.word-stream')) {
          event.preventDefault()
        }
      }}
      onCut={(event) => {
        if ((event.target as HTMLElement).closest('.word-stream')) {
          event.preventDefault()
        }
      }}
      onContextMenu={(event) => {
        if ((event.target as HTMLElement).closest('.word-stream')) {
          event.preventDefault()
        }
      }}
    >
      {!accepted && (
        <section className="notice" aria-labelledby="notice-title">
          <div>
            <p className="eyebrow">Words Connecting the World</p>
            <h1 id="notice-title">{notice.title}</h1>
            <p>{notice.body}</p>
          </div>
          <button type="button" onClick={acceptNotice}>
            {notice.accept}
          </button>
        </section>
      )}

      <header className="topbar">
        <div>
          <p className="brand">WordBridge</p>
          <p className="tagline">Words Connecting the World</p>
        </div>
        <div className="top-right">
          <div className="live-status" aria-live="polite">
            <span className={connected ? 'dot online' : 'dot'} />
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
            {displayWords.map((word) => {
              const secondsLeft = Math.max(0, Math.ceil((word.expiresAt - serverNow) / 1000))
              return (
                <article className="word-item" key={word.id} tabIndex={-1} aria-label="Received word">
                  <p>{word.displayText}</p>
                  <div className="word-meta">
                    <span>{getRegionLabel(word.country)}</span>
                    <span>{secondsLeft}s</span>
                    <span>{word.translationStatus === 'translated' ? 'translated' : 'original'}</span>
                  </div>
                </article>
              )
            })}
          </div>
        ) : (
          <div className="empty-state">
            <h1>What will cross the bridge?</h1>
            <p>Five words stay visible. Each fades after three minutes.</p>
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
            placeholder="Send a word to the room..."
            rows={1}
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
            disabled={!speechRecognitionAvailable}
            onClick={toggleListening}
            title={speechRecognitionAvailable ? 'Voice input' : 'Voice input is not supported'}
          >
            Mic
          </button>
          <button className="send-button" type="submit" disabled={!connected || !text.trim() || Boolean(safetyBlock)}>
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
