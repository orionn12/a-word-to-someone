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
  client?: {
    id: string
    country: string
  }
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

declare global {
  interface Window {
    Translator?: TranslatorCtor
  }
}

const disclaimerCopy: Record<string, { title: string; body: string; accept: string }> = {
  ja: {
    title: 'WordBridge を使う前に',
    body:
      'ここは公開に近い言葉の流れです。個人情報、機密情報、パスワード、業務秘密、違法・有害な内容は入力しないでください。投稿内容の責任は投稿者本人にあり、運営者は内容の保存、秘密保持、損害補償を約束しません。',
    accept: '理解してはじめる',
  },
  en: {
    title: 'Before using WordBridge',
    body:
      'This is a public-like flow of words. Do not enter personal data, secrets, passwords, business confidential information, or illegal or harmful content. You are responsible for what you post. The operator does not promise storage, confidentiality, or compensation for damages.',
    accept: 'I understand',
  },
  ko: {
    title: 'WordBridge 사용 전 안내',
    body:
      '이곳은 공개에 가까운 말의 흐름입니다. 개인정보, 기밀 정보, 비밀번호, 업무상 비밀, 불법 또는 유해한 내용을 입력하지 마세요. 게시 내용의 책임은 게시자에게 있으며 운영자는 저장, 비밀 유지, 손해 보상을 약속하지 않습니다.',
    accept: '이해하고 시작',
  },
  zh: {
    title: '使用 WordBridge 前',
    body:
      '这里接近公开的文字流。请勿输入个人信息、机密、密码、商业秘密、违法或有害内容。发布内容由发布者自行负责，运营方不承诺保存、保密或赔偿损失。',
    accept: '我已理解',
  },
  es: {
    title: 'Antes de usar WordBridge',
    body:
      'Este es un flujo de palabras casi publico. No introduzcas datos personales, secretos, contrasenas, informacion confidencial comercial ni contenido ilegal o danino. Eres responsable de lo que publicas. El operador no promete almacenamiento, confidencialidad ni compensacion por danos.',
    accept: 'Entiendo',
  },
}

const supportedNoticeLanguages = Object.keys(disclaimerCopy)
const languageNames = new Intl.DisplayNames(['en'], { type: 'language' })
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

function getLanguageLabel(language: string) {
  if (language === 'auto') return 'Auto'
  return languageNames.of(language) || language.toUpperCase()
}

function getRegionLabel(region: string) {
  if (!region || region === 'unknown') return 'Unknown region'
  return regionNames.of(region.toUpperCase()) || region.toUpperCase()
}

function wsUrl() {
  const isDev = location.port === '5173'
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const host = isDev ? 'localhost:4173' : location.host
  return `${protocol}//${host}/ws`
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
  const socketRef = useRef<WebSocket | null>(null)

  const notice = disclaimerCopy[getNoticeLanguage()] ?? disclaimerCopy.en
  const region = getRegion()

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

  function submit(event: FormEvent) {
    event.preventDefault()
    const cleanText = text.trim()
    if (!cleanText || socketRef.current?.readyState !== WebSocket.OPEN) return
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
  }

  return (
    <main className="app-shell">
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
          <p className="eyebrow">Words Connecting the World</p>
          <h1>WordBridge</h1>
        </div>
        <div className="live-status" aria-live="polite">
          <span className={connected ? 'dot online' : 'dot'} />
          {statusText}
        </div>
      </header>

      <section className="bridge-layout">
        <section className="word-stream" aria-label="Live words">
          {hasWords ? (
            displayWords.map((word) => {
              const secondsLeft = Math.max(0, Math.ceil((word.expiresAt - serverNow) / 1000))
              return (
                <article className="word-item" key={word.id}>
                  <div className="word-meta">
                    <span>{getRegionLabel(word.country)}</span>
                    <span>{secondsLeft}s</span>
                  </div>
                  <p>{word.displayText}</p>
                  <div className="word-foot">
                    <span>
                      {getLanguageLabel(word.sourceLanguage)} to {getLanguageLabel(targetLanguage)}
                    </span>
                    <span>
                      {word.translationStatus === 'translated'
                        ? 'translated'
                        : word.translationStatus === 'unavailable'
                          ? 'translation unavailable'
                          : word.translationStatus === 'failed'
                            ? 'translation failed'
                            : 'original'}
                    </span>
                  </div>
                </article>
              )
            })
          ) : (
            <div className="empty-state">
              <p>No words are crossing yet.</p>
              <span>Send the first one. It will stay for 3 minutes or until five newer words arrive.</span>
            </div>
          )}
        </section>

        <aside className="control-panel" aria-label="Send words">
          <form onSubmit={submit}>
            <label htmlFor="word-input">Your word</label>
            <textarea
              id="word-input"
              maxLength={220}
              value={text}
              placeholder="Write a short thought for someone in the room..."
              onChange={(event) => setText(event.target.value)}
            />
            <div className="form-row">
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
            </div>
            <div className="submit-row">
              <span>{remainingCharacters} left</span>
              <button type="submit" disabled={!connected || !text.trim()}>
                Send
              </button>
            </div>
            {error && <p className="error">{error}</p>}
          </form>

          <section className="rules" aria-label="Retention rules">
            <h2>Flow rules</h2>
            <p>Only five words are shown. Every word also expires after three minutes.</p>
            <p>No login and no database are used in this sample. Restarting the server clears the stream.</p>
          </section>
        </aside>
      </section>
    </main>
  )
}

export default App
