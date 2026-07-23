import { useEffect, useState } from 'react'
import './AdminApp.css'

type AdminStats = {
  activeListeners: number
  activeBans: number
  connections: number
  feedbackWaiting: number
  likesTotal: number
  pendingDeliveries: number
  postsLastFiveMinutes: number
  queuedWords: number
  reportsLast24Hours: number
  updatedAt: number
}

type StatCard = {
  label: string
  value: keyof AdminStats
}

const CARDS: StatCard[] = [
  { label: '接続中', value: 'connections' },
  { label: '受信中', value: 'activeListeners' },
  { label: '配信待ち', value: 'queuedWords' },
  { label: '残り配信枠', value: 'pendingDeliveries' },
  { label: '未反応', value: 'feedbackWaiting' },
  { label: '投稿 5分', value: 'postsLastFiveMinutes' },
  { label: '禁止設定 24時間', value: 'reportsLast24Hours' },
  { label: '停止中', value: 'activeBans' },
  { label: '累計いいね', value: 'likesTotal' },
]

function formatTime(timestamp: number) {
  return new Intl.DateTimeFormat('ja-JP', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(timestamp)
}

function App() {
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function loadStats() {
    setLoading(true)
    setError('')
    try {
      const response = await fetch('/api/stats', { credentials: 'same-origin' })
      if (response.status === 401) throw new Error('Cloudflare Accessへのサインインが必要です。')
      if (response.status === 503) throw new Error('Cloudflare Accessの連携設定を待っています。')
      if (!response.ok) throw new Error('ステータスを取得できませんでした。')
      setStats((await response.json()) as AdminStats)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'ステータスを取得できませんでした。')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadStats()
  }, [])

  return (
    <main className="admin-shell">
      <header className="admin-topbar">
        <div>
          <p className="admin-brand">WordBridge</p>
          <p className="admin-title">運用状況</p>
        </div>
        <button className="admin-refresh" type="button" onClick={loadStats} disabled={loading}>
          {loading ? '更新中' : '更新'}
        </button>
      </header>

      <section className="admin-content" aria-live="polite">
        {error ? (
          <p className="admin-error">{error}</p>
        ) : (
          <>
            <div className="admin-grid">
              {CARDS.map((card) => (
                <article className="admin-stat" key={card.value}>
                  <p>{card.label}</p>
                  <strong>{stats?.[card.value] ?? '-'}</strong>
                </article>
              ))}
            </div>
            {stats && <p className="admin-updated">最終更新 {formatTime(stats.updatedAt)}</p>}
          </>
        )}
      </section>
    </main>
  )
}

export default App
