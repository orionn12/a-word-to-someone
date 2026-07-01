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
    SpeechRecognition?: SpeechRecognitionConstructor
    webkitSpeechRecognition?: SpeechRecognitionConstructor
  }
}

const EXTERNAL_LINK_PATTERN = /\b(?:https?:\/\/|www\.)/i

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

function containsExternalLink(value: string) {
  return EXTERNAL_LINK_PATTERN.test(value)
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

async function translateText(
  text: string,
  sourceLanguage: string,
  targetLanguage: string,
): Promise<{ text: string; status: TranslationStatus }> {
  if (!targetLanguage || targetLanguage === 'auto' || sourceLanguage === targetLanguage) {
    return { text, status: 'idle' }
  }

  if (!window.Translator) {
    return { text, status: 'unavailable' }
  }

  try {
    const source = sourceLanguage === 'auto' ? 'en' : sourceLanguage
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

function App() {
  const [words, setWords] = useState<BridgeWord[]>([])
  const [displayWords, setDisplayWords] = useState<DisplayWord[]>([])
  const [text, setText] = useState('')
  const [clients, setClients] = useState(0)
  const [connected, setConnected] = useState(false)
  const [error, setError] = useState('')
  const [accepted, setAccepted] = useState(() => localStorage.getItem('wordbridge.accepted') === 'yes')
  const [targetLanguage, setTargetLanguage] = useState(getBrowserLanguage)
  const [sourceLanguage, setSourceLanguage] = useState('auto')
  const [serverNow, setServerNow] = useState(Date.now())
  const [listening, setListening] = useState(false)
  const [voicePlayback, setVoicePlayback] = useState(true)
  const socketRef = useRef<WebSocket | null>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const spokenIdsRef = useRef(new Set<string>())

  const notice = disclaimerCopy[getNoticeLanguage()] ?? disclaimerCopy.en
  const region = getRegion()
  const speechRecognitionAvailable = Boolean(getSpeechRecognition())
  const speechSynthesisAvailable = 'speechSynthesis' in window
  const inputHasExternalLink = containsExternalLink(text)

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
  }, [targetLanguage, words])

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

  const remainingCharacters = 220 - text.length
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
    if (containsExternalLink(value)) {
      setError('External links cannot be sent.')
    } else if (error === 'External links cannot be sent.') {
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
    recognition.lang = sourceLanguage === 'auto' ? navigator.language || 'en-US' : toSpeechLocale(sourceLanguage)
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

  function submit(event: FormEvent) {
    event.preventDefault()
    const cleanText = text.trim()
    if (!cleanText || inputHasExternalLink || socketRef.current?.readyState !== WebSocket.OPEN) return
    socketRef.current.send(
      JSON.stringify({
        type: 'post',
        text: cleanText,
        sourceLanguage,
        targetLanguage,
        country: region,
      }),
    )
    setText('')
    setError('')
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
        <div className="live-status" aria-live="polite">
          <span className={connected ? 'dot online' : 'dot'} />
          {statusText}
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
            id="word-input"
            maxLength={220}
            value={text}
            placeholder="Send a word to the room..."
            rows={1}
            onChange={(event) => updateText(event.target.value)}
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
          <button
            className={voicePlayback ? 'icon-button active' : 'icon-button'}
            type="button"
            disabled={!speechSynthesisAvailable}
            onClick={() => setVoicePlayback((value) => !value)}
            title={speechSynthesisAvailable ? 'Read received words aloud' : 'Speech playback is not supported'}
          >
            Voice
          </button>
          <button className="send-button" type="submit" disabled={!connected || !text.trim() || inputHasExternalLink}>
            Send
          </button>
        </div>
        <div className="composer-footer">
          <label>
            From
            <select value={sourceLanguage} onChange={(event) => setSourceLanguage(event.target.value)}>
              <option value="auto">Auto</option>
              <option value="en">English</option>
              <option value="ja">Japanese</option>
              <option value="ko">Korean</option>
              <option value="zh">Chinese</option>
              <option value="es">Spanish</option>
            </select>
          </label>
          <label>
            Read in
            <select value={targetLanguage} onChange={(event) => setTargetLanguage(event.target.value)}>
              <option value="en">English</option>
              <option value="ja">Japanese</option>
              <option value="ko">Korean</option>
              <option value="zh">Chinese</option>
              <option value="es">Spanish</option>
            </select>
          </label>
          <span>{remainingCharacters} left</span>
          {error && <span className="error">{error}</span>}
        </div>
      </form>
    </main>
  )
}

export default App
