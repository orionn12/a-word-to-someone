import { useEffect, useState } from 'react'
import './AdminApp.css'

type DailyMetric = {
  day: string
  connections: number
  messages: number
  supportJpy: number
}

type AccountStateRow = {
  accountId: string
  likes: number
  createdAt: number
  lastSeenAt: number
}

type BanStateRow = {
  subjectType: string
  subjectId: string
  reportCount: number
  banLevel: number
  bannedUntil: number
  lastBanAt: number
  lastReportReceivedAt: number
  lastReportSentAt: number
}

type CreatorComment = {
  id: string
  body: string
  country: string
  ipAddress: string
  createdAt: number
}

type DisplayComment = CreatorComment & {
  japaneseBody: string
}

type PaymentComment = CreatorComment & {
  replyEmail: string | null
}

type DisplayPaymentComment = PaymentComment & {
  japaneseBody: string
  sourceLanguage: string
}

type AdminStats = {
  activeByCountry: Array<{ country: string; connections: number }>
  activeListeners: number
  activeBans: number
  connections: number
  dailyMetrics: DailyMetric[]
  accountStates: AccountStateRow[]
  banStates: BanStateRow[]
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

type StatCard = {
  label: string
  value: Exclude<keyof AdminStats, 'activeByCountry' | 'dailyMetrics' | 'accountStates' | 'banStates' | 'maintenanceMode' | 'updatedAt'>
}

const CARDS: StatCard[] = [
  { label: '\u63a5\u7d9a\u6570', value: 'connections' },
  { label: '\u53d7\u4fe1\u4e2d', value: 'activeListeners' },
  { label: '\u5f85\u6a5f\u30e1\u30c3\u30bb\u30fc\u30b8', value: 'queuedWords' },
  { label: '\u914d\u4fe1\u5f85\u3061', value: 'pendingDeliveries' },
  { label: '\u671f\u9650\u5f85\u3061\u8a55\u4fa1', value: 'feedbackWaiting' },
  { label: '\u904e\u53bb5\u5206\u306e\u6295\u7a3f', value: 'postsLastFiveMinutes' },
  { label: '\u7981\u6b62\u8a2d\u5b9a 24\u6642\u9593', value: 'reportsLast24Hours' },
  { label: '\u9001\u4fe1\u505c\u6b62\u4e2d', value: 'activeBans' },
  { label: '\u9001\u4fe1\u8005\u3078\u306e\u3044\u3044\u306d', value: 'likesTotal' },
  { label: '\u652f\u63f4\u4ef6\u6570', value: 'supportPaymentCount' },
  { label: '\u652f\u63f4\u5408\u8a08', value: 'supportTotalJpy' },
]

function formatStatValue(stats: AdminStats, value: StatCard['value']) {
  const amount = Number(stats[value] ?? 0)
  if (value === 'supportTotalJpy') {
    return new Intl.NumberFormat('ja-JP', {
      style: 'currency',
      currency: 'JPY',
      maximumFractionDigits: 0,
    }).format(amount)
  }
  return String(amount)
}

function formatTime(timestamp: number) {
  return new Intl.DateTimeFormat('ja-JP', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(timestamp)
}

function formatCountry(country: string) {
  if (country === 'unknown') return '\u4e0d\u660e'
  try {
    return new Intl.DisplayNames(['ja'], { type: 'region' }).of(country) ?? country
  } catch {
    return country
  }
}

async function translateToJapanese(value: string) {
  const Detector = window.LanguageDetector
  const Translator = window.Translator
  if (!Detector || !Translator || !value.trim()) return value
  try {
    const detector = await Detector.create()
    const results = await detector.detect(value)
    const sourceLanguage = results[0]?.detectedLanguage
    if (!sourceLanguage || sourceLanguage === 'ja') return value
    const translator = await Translator.create({ sourceLanguage, targetLanguage: 'ja' })
    return await translator.translate(value)
  } catch {
    return value
  }
}

async function translatePaymentComment(value: string) {
  const Detector = window.LanguageDetector
  const Translator = window.Translator
  if (!Detector || !Translator || !value.trim()) {
    return { japaneseBody: value, sourceLanguage: 'ja' }
  }
  try {
    const detector = await Detector.create()
    const results = await detector.detect(value)
    const sourceLanguage = results[0]?.detectedLanguage || 'ja'
    if (sourceLanguage === 'ja') {
      return { japaneseBody: value, sourceLanguage: 'ja' }
    }
    const translator = await Translator.create({ sourceLanguage, targetLanguage: 'ja' })
    const japaneseBody = await translator.translate(value)
    return { japaneseBody, sourceLanguage }
  } catch {
    return { japaneseBody: value, sourceLanguage: 'ja' }
  }
}

function formatLanguage(code: string) {
  if (!code || code === 'ja') return '\u65e5\u672c\u8a9e'
  try {
    return new Intl.DisplayNames(['ja'], { type: 'language' }).of(code) ?? code
  } catch {
    return code
  }
}

function formatCommentTime(timestamp: number) {
  return new Intl.DateTimeFormat('ja-JP', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(timestamp)
}

function apiUrl(path: string) {
  return path
}

function DailyChart({
  data,
  metric,
  title,
}: {
  data: DailyMetric[]
  metric: 'connections' | 'messages' | 'supportJpy'
  title: string
}) {
  const maximum = Math.max(1, ...data.map((item) => item[metric]))
  const latest = data.at(-1)

  return (
    <section className="admin-chart" aria-label={title}>
      <header className="admin-chart-heading">
        <p>{title}</p>
        <strong>
          {metric === 'supportJpy'
            ? new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY', maximumFractionDigits: 0 }).format(
                latest?.[metric] ?? 0,
              )
            : latest?.[metric] ?? 0}
        </strong>
      </header>
      {data.length ? (
        <>
          <div className="admin-chart-bars">
            {data.map((item) => {
              const value = item[metric]
              const height = Math.max(3, (value / maximum) * 100)
              return (
                <div className="admin-chart-column" key={item.day} title={item.day + ': ' + value}>
                  <svg className="admin-chart-bar" viewBox="0 0 1 100" preserveAspectRatio="none" aria-hidden="true">
                    <rect x="0" y={100 - height} width="1" height={height} />
                  </svg>
                </div>
              )
            })}
          </div>
          <div className="admin-chart-range">
            <span>{data[0].day}</span>
            <span>{latest?.day}</span>
          </div>
        </>
      ) : (
        <p className="admin-chart-empty">{'\u4eca\u65e5\u304b\u3089\u96c6\u8a08\u3092\u958b\u59cb\u3057\u307e\u3059\u3002'}</p>
      )}
    </section>
  )
}

function App() {
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [tab, setTab] = useState<'overview' | 'accounts' | 'bans' | 'comments' | 'payment-comments'>('overview')
  const [comments, setComments] = useState<DisplayComment[]>([])
  const [commentsLoaded, setCommentsLoaded] = useState(false)
  const [paymentComments, setPaymentComments] = useState<DisplayPaymentComment[]>([])
  const [paymentCommentsLoaded, setPaymentCommentsLoaded] = useState(false)
  const [commentsLoading, setCommentsLoading] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [changingMaintenance, setChangingMaintenance] = useState(false)
  const recentDailyMetrics = stats?.dailyMetrics.slice(-30) ?? []

  async function loadStats() {
    setLoading(true)
    setError('')
    try {
      const response = await fetch(apiUrl('/api/stats'), { credentials: 'same-origin' })
      if (response.status === 401) throw new Error('Cloudflare Access\u3078\u306e\u30b5\u30a4\u30f3\u30a4\u30f3\u304c\u5fc5\u8981\u3067\u3059\u3002')
      if (response.status === 503) throw new Error('Cloudflare Access\u306e\u78ba\u8a8d\u8a2d\u5b9a\u3092\u5f85\u3063\u3066\u3044\u307e\u3059\u3002')
      if (!response.ok) throw new Error('\u30b9\u30c6\u30fc\u30bf\u30b9\u3092\u53d6\u5f97\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f\u3002')
      setStats((await response.json()) as AdminStats)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '\u30b9\u30c6\u30fc\u30bf\u30b9\u3092\u53d6\u5f97\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f\u3002')
    } finally {
      setLoading(false)
    }
  }

  async function loadComments() {
    setCommentsLoading(true)
    setError('')
    try {
      const response = await fetch(apiUrl('/api/comments'), { credentials: 'same-origin' })
      if (response.status === 401) throw new Error('Cloudflare Access\u3078\u306e\u30b5\u30a4\u30f3\u30a4\u30f3\u304c\u5fc5\u8981\u3067\u3059\u3002')
      if (!response.ok) throw new Error('\u30b3\u30e1\u30f3\u30c8\u3092\u53d6\u5f97\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f\u3002')
      const rows = (await response.json()) as CreatorComment[]
      const localized = await Promise.all(
        rows.map(async (comment) => ({
          ...comment,
          japaneseBody: await translateToJapanese(comment.body),
        })),
      )
      setComments(localized)
      setCommentsLoaded(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '\u30b3\u30e1\u30f3\u30c8\u3092\u53d6\u5f97\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f\u3002')
    } finally {
      setCommentsLoading(false)
    }
  }

  async function loadPaymentComments() {
    setCommentsLoading(true)
    setError('')
    try {
      const response = await fetch(apiUrl('/api/payment-comments'), { credentials: 'same-origin' })
      if (response.status === 401) throw new Error('Cloudflare Access\u3078\u306e\u30b5\u30a4\u30f3\u30a4\u30f3\u304c\u5fc5\u8981\u3067\u3059\u3002')
      if (!response.ok) throw new Error('\u6c7a\u6e08\u30b3\u30e1\u30f3\u30c8\u3092\u53d6\u5f97\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f\u3002')
      const rows = (await response.json()) as PaymentComment[]
      const localized = await Promise.all(
        rows.map(async (comment) => ({ ...comment, ...(await translatePaymentComment(comment.body)) })),
      )
      setPaymentComments(localized)
      setPaymentCommentsLoaded(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '\u6c7a\u6e08\u30b3\u30e1\u30f3\u30c8\u3092\u53d6\u5f97\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f\u3002')
    } finally {
      setCommentsLoading(false)
    }
  }

  async function updateMaintenance(active: boolean) {
    const confirmation = active
      ? '\u516c\u958b\u3092\u4e00\u6642\u505c\u6b62\u3057\u307e\u3059\u304b\uff1f\n\u73fe\u5728\u306e\u5229\u7528\u8005\u306e\u63a5\u7d9a\u306f\u7d42\u4e86\u3055\u308c\u3001\u30e1\u30f3\u30c6\u30ca\u30f3\u30b9\u753b\u9762\u304c\u8868\u793a\u3055\u308c\u307e\u3059\u3002'
      : '\u516c\u958b\u3092\u518d\u958b\u3057\u307e\u3059\u304b\uff1f'

    if (!window.confirm(confirmation)) return

    setChangingMaintenance(true)
    setError('')
    try {
      const response = await fetch(apiUrl('/api/maintenance'), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ active }),
      })
      if (!response.ok) throw new Error('\u516c\u958b\u72b6\u614b\u3092\u66f4\u65b0\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f\u3002')
      await loadStats()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '\u516c\u958b\u72b6\u614b\u3092\u66f4\u65b0\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f\u3002')
    } finally {
      setChangingMaintenance(false)
    }
  }

  useEffect(() => {
    void loadStats()
  }, [])

  useEffect(() => {
    if (tab === 'comments' && !commentsLoaded) void loadComments()
    if (tab === 'payment-comments' && !paymentCommentsLoaded) void loadPaymentComments()
  }, [commentsLoaded, paymentCommentsLoaded, tab])

  return (
    <main className="admin-shell">
      <header className="admin-topbar">
        <div>
          <p className="admin-brand">A Word to Someone</p>
          <p className="admin-title">{'\u904b\u55b6\u72b6\u614b'}</p>
        </div>
        <button
          className="admin-refresh"
          type="button"
          onClick={() => void (tab === 'overview' ? loadStats() : tab === 'comments' ? loadComments() : loadPaymentComments())}
          disabled={loading || commentsLoading || changingMaintenance}
        >
          {loading || commentsLoading ? '\u66f4\u65b0\u4e2d' : '\u66f4\u65b0'}
        </button>
      </header>

      <section className="admin-content" aria-live="polite">
        <nav className="admin-tabs" aria-label="\u7ba1\u7406\u753b\u9762\u306e\u8868\u793a">
          <button
            className={tab === 'overview' ? 'admin-tab selected' : 'admin-tab'}
            type="button"
            onClick={() => setTab('overview')}
          >
            {'\u57fa\u672c\u60c5\u5831'}
          </button>
          <button
            className={tab === 'accounts' ? 'admin-tab selected' : 'admin-tab'}
            type="button"
            onClick={() => setTab('accounts')}
          >
            {'\u30a2\u30ab\u30a6\u30f3\u30c8'}
          </button>
          <button
            className={tab === 'bans' ? 'admin-tab selected' : 'admin-tab'}
            type="button"
            onClick={() => setTab('bans')}
          >
            {'\u7981\u6b62\u30fb\u901a\u5831'}
          </button>
          <button
            className={tab === 'comments' ? 'admin-tab selected' : 'admin-tab'}
            type="button"
            onClick={() => setTab('comments')}
          >
            {'\u30b3\u30e1\u30f3\u30c8'}
          </button>
          <button
            className={tab === 'payment-comments' ? 'admin-tab selected' : 'admin-tab'}
            type="button"
            onClick={() => setTab('payment-comments')}
          >
            {'\u6c7a\u6e08\u30b3\u30e1\u30f3\u30c8'}
          </button>
        </nav>
        {error ? (
          <p className="admin-error">{error}</p>
        ) : tab === 'accounts' ? (
          <section className="admin-comments" aria-label="アカウント一覧">
            <div className="admin-countries-heading">
              <p>{'アカウント（ログイン済みのみ）'}</p>
              <strong>{stats?.accountStates ? stats.accountStates.length + '件' : '-'}</strong>
            </div>
            {stats?.accountStates.length ? (
              <ul className="admin-sender-list">
                {stats.accountStates.map((account) => (
                  <li className="admin-sender-item" key={account.accountId}>
                    <span className="admin-sender-field key" title={account.accountId}>
                      ID: {account.accountId}
                    </span>
                    <span className="admin-sender-field likes">❤️ {account.likes}</span>
                    <span className="admin-sender-field status">
                      登録: {new Date(account.createdAt).toLocaleDateString('ja-JP')}
                    </span>
                    <span className="admin-sender-field report-sent">
                      最終: {account.lastSeenAt ? new Date(account.lastSeenAt).toLocaleDateString('ja-JP') : '-'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="admin-comments-empty">{'ログインした利用者はまだいません。'}</p>
            )}
          </section>
        ) : tab === 'bans' ? (
          <section className="admin-comments" aria-label="禁止・通報一覧">
            <div className="admin-countries-heading">
              <p>{'禁止・通報（回線・アカウント）'}</p>
              <strong>{stats?.banStates ? stats.banStates.length + '件' : '-'}</strong>
            </div>
            {stats?.banStates.length ? (
              <ul className="admin-sender-list">
                {stats.banStates.map((ban) => {
                  const isBanned = ban.bannedUntil > Date.now()
                  return (
                    <li className="admin-sender-item" key={ban.subjectType + ':' + ban.subjectId}>
                      <span className="admin-sender-field ip" title={ban.subjectId}>
                        {ban.subjectType === 'account' ? 'アカウント' : '回線'}: {ban.subjectId}
                      </span>
                      <span className="admin-sender-field report">⚠️ {ban.reportCount}/5</span>
                      <span className="admin-sender-field ban">BAN: Lv.{ban.banLevel}</span>
                      <span className="admin-sender-field status">
                        {isBanned ? `制限中 (${new Date(ban.bannedUntil).toLocaleDateString('ja-JP')}まで)` : '正常'}
                      </span>
                      {ban.lastReportSentAt ? (
                        <span className="admin-sender-field report-sent">
                          最終通報: {new Date(ban.lastReportSentAt).toLocaleTimeString('ja-JP')}
                        </span>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="admin-comments-empty">{'禁止・通報はまだありません。'}</p>
            )}
          </section>
        ) : tab === 'comments' ? (
          <section className="admin-comments" aria-label="\u5236\u4f5c\u8005\u3078\u306e\u30b3\u30e1\u30f3\u30c8">
            {commentsLoading ? (
              <p className="admin-comments-empty">{'\u8aad\u307f\u8fbc\u307f\u4e2d\u3067\u3059\u3002'}</p>
            ) : comments.length ? (
              <ul className="admin-comment-list">
                {comments.map((comment) => (
                  <li key={comment.id}>
                    <div className="admin-comment-meta">
                      <span>{formatCommentTime(comment.createdAt)}</span>
                      <span>{'\u56fd: ' + formatCountry(comment.country)}</span>
                      <span>{'IP: ' + comment.ipAddress}</span>
                    </div>
                    <p>{comment.japaneseBody}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="admin-comments-empty">{'\u30b3\u30e1\u30f3\u30c8\u306f\u307e\u3060\u3042\u308a\u307e\u305b\u3093\u3002'}</p>
            )}
          </section>
        ) : tab === 'payment-comments' ? (
          <section className="admin-comments" aria-label="\u6c7a\u6e08\u30fb\u8fd4\u91d1\u306b\u95a2\u3059\u308b\u30b3\u30e1\u30f3\u30c8">
            {commentsLoading ? (
              <p className="admin-comments-empty">{'\u8aad\u307f\u8fbc\u307f\u4e2d\u3067\u3059\u3002'}</p>
            ) : paymentComments.length ? (
              <ul className="admin-comment-list">
                {paymentComments.map((comment) => (
                  <li key={comment.id}>
                    <div className="admin-comment-meta">
                      <span>{formatCommentTime(comment.createdAt)}</span>
                      <span>{'\u56fd: ' + formatCountry(comment.country)}</span>
                      <span>{'IP: ' + comment.ipAddress}</span>
                    </div>
                    <p className="admin-comment-label">{'\u65e5\u672c\u8a9e\u8a33'}</p>
                    <p>{comment.japaneseBody}</p>
                    <p className="admin-comment-label">{'\u539f\u6587\uff08' + formatLanguage(comment.sourceLanguage) + '\uff09'}</p>
                    <p>{comment.body}</p>
                    <p className="admin-comment-label">{'\u8fd4\u4fe1\u5148\u30e1\u30fc\u30eb\u30a2\u30c9\u30ec\u30b9'}</p>
                    <p>{comment.replyEmail || '\u672a\u5165\u529b'}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="admin-comments-empty">{'\u6c7a\u6e08\u30b3\u30e1\u30f3\u30c8\u306f\u307e\u3060\u3042\u308a\u307e\u305b\u3093\u3002'}</p>
            )}
          </section>
        ) : (
          <>
            <div className="admin-grid">
              {CARDS.map((card) => (
                <article className="admin-stat" key={card.value}>
                  <p>{card.label}</p>
                  <strong>{stats ? formatStatValue(stats, card.value) : '-'}</strong>
                </article>
              ))}
            </div>

            <div className="admin-charts">
              <DailyChart
                data={recentDailyMetrics}
                metric="connections"
                title={'\u65e5\u5225\u63a5\u7d9a\u6570'}
              />
              <DailyChart
                data={recentDailyMetrics}
                metric="messages"
                title={'\u65e5\u5225\u9001\u4fe1\u30e1\u30c3\u30bb\u30fc\u30b8\u6570'}
              />
              <DailyChart
                data={recentDailyMetrics}
                metric="supportJpy"
                title={'\u65e5\u5225\u652f\u63f4\u91d1\u984d'}
              />
            </div>

            <section className="admin-countries" aria-label={'\u56fd\u5225\u306e\u63a5\u7d9a\u6570'}>
              <div className="admin-countries-heading">
                <p>{'\u56fd\u5225\u306e\u63a5\u7d9a\u6570'}</p>
                <strong>{stats ? String(stats.connections) + '\u4eba' : '-'}</strong>
              </div>
              {stats?.activeByCountry.length ? (
                <ul className="admin-country-list">
                  {stats.activeByCountry.map((entry) => (
                    <li key={entry.country}>
                      <span>{formatCountry(entry.country)}</span>
                      <strong>{entry.connections}</strong>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="admin-country-empty">{'\u63a5\u7d9a\u4e2d\u306e\u4eba\u306f\u3044\u307e\u305b\u3093\u3002'}</p>
              )}
            </section>

            <div className="admin-maintenance">
              <div>
                <p>{'\u516c\u958b\u72b6\u614b'}</p>
                <strong>{stats?.maintenanceMode ? '\u30e1\u30f3\u30c6\u30ca\u30f3\u30b9\u4e2d' : '\u516c\u958b\u4e2d'}</strong>
              </div>
              <button
                className={stats?.maintenanceMode ? 'admin-maintenance-button resume' : 'admin-maintenance-button'}
                type="button"
                disabled={!stats || changingMaintenance}
                onClick={() => void updateMaintenance(!stats?.maintenanceMode)}
              >
                {changingMaintenance ? '\u51e6\u7406\u4e2d' : stats?.maintenanceMode ? '\u516c\u958b\u3092\u518d\u958b' : '\u516c\u958b\u3092\u4e00\u6642\u505c\u6b62'}
              </button>
            </div>

            {stats && <p className="admin-updated">{'\u6700\u7d42\u66f4\u65b0'} {formatTime(stats.updatedAt)}</p>}
          </>
        )}
      </section>
    </main>
  )
}

export default App
