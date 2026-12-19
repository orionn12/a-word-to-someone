import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const COLLECTION = 'app.bsky.feed.post'
const PDS = 'https://bsky.social'
const HOUR = 3_600_000
const WINDOW = 6 * HOUR
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' })

export function validateCampaign(campaign) {
  if (!/^[a-z0-9-]+$/.test(campaign.id) || campaign.language !== 'en') {
    throw new Error('Campaign needs a stable lowercase id and English language.')
  }
  if (campaign.site !== 'https://a-word-to-someone.studio-orionn.com/') {
    throw new Error('Unexpected campaign destination.')
  }
  if (!Array.isArray(campaign.posts) || campaign.posts.length === 0) throw new Error('Empty campaign.')
  const ids = new Set()
  const texts = new Set()
  let previous = -48
  for (const post of campaign.posts) {
    if (!/^[a-z0-9-]+$/.test(post.id) || ids.has(post.id)) throw new Error('Invalid or repeated post id.')
    if (!Number.isInteger(post.offsetHours) || post.offsetHours < previous + 48) {
      throw new Error('Keep at least 48 hours between campaign posts, starting at hour zero or later.')
    }
    if (typeof post.text !== 'string' || !post.text.trim() || texts.has(post.text)) throw new Error('Empty or duplicate copy.')
    if ([...segmenter.segment(post.text)].length > 300 || Buffer.byteLength(post.text) > 3000) {
      throw new Error(`Bluesky text limit exceeded: ${post.id}`)
    }
    if (/[\u3040-\u30ff\u3400-\u9fff]/u.test(post.text)) throw new Error('Launch copy must be English.')
    ids.add(post.id)
    texts.add(post.text)
    previous = post.offsetHours
  }
  return campaign
}

export function parseStart(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) {
    throw new Error('Set LAUNCH_START_AT to a UTC date, for example 2026-09-19T16:00:00Z.')
  }
  const date = new Date(value)
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value.replace('Z', '.000Z')) {
    throw new Error('Invalid launch date.')
  }
  return date
}

// Stable, valid 13-character AT Protocol TIDs. Never change campaign/post ids
// to retry a failed run. Start-date edits do not change an existing record key.
export function recordKey(campaignId, postId) {
  const digest = createHash('sha256').update(`${campaignId}/${postId}`).digest()
  const micros = 1_767_225_600_000_000n + (digest.readBigUInt64BE() & ((1n << 40n) - 1n))
  let value = (micros << 10n) | BigInt(digest.readUInt16BE(8) & 1023)
  const alphabet = '234567abcdefghijklmnopqrstuvwxyz'
  let result = ''
  for (let i = 0; i < 13; i++) {
    result = alphabet[Number(value & 31n)] + result
    value >>= 5n
  }
  return result
}

export function planCampaign(campaign, start) {
  validateCampaign(campaign)
  return campaign.posts.map(post => {
    const url = new URL(campaign.site)
    url.searchParams.set('utm_source', 'bluesky')
    url.searchParams.set('utm_medium', 'social')
    url.searchParams.set('utm_campaign', campaign.id)
    url.searchParams.set('utm_content', post.id)
    const scheduledAt = new Date(start.getTime() + post.offsetHours * HOUR).toISOString()
    return {
      id: post.id,
      rkey: recordKey(campaign.id, post.id),
      scheduledAt,
      record: {
        $type: COLLECTION,
        text: post.text,
        langs: ['en'],
        createdAt: scheduledAt,
        embed: {
          $type: 'app.bsky.embed.external',
          external: { uri: url.href, title: campaign.title, description: campaign.description },
        },
      },
    }
  })
}

export function duePosts(plan, now) {
  return plan.filter(post => {
    const age = now.getTime() - Date.parse(post.scheduledAt)
    return age >= 0 && age < WINDOW
  })
}

class ApiError extends Error {
  constructor(method, status, code) {
    // Do not print remote bodies: authentication responses can contain secrets.
    super(`Bluesky ${method} failed (HTTP ${status}, ${code}).`)
    this.code = code
  }
}

async function rpc(fetchImpl, method, { token, data, query } = {}) {
  const url = new URL(`/xrpc/${method}`, PDS)
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value)
  let response
  try {
    response = await fetchImpl(url, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      signal: AbortSignal.timeout(20_000),
      redirect: 'error',
    })
  } catch {
    throw new Error(`Bluesky ${method} network failure. Retry the same campaign; keep its ids.`)
  }
  let body
  try { body = await response.json() } catch { throw new Error(`Bluesky ${method} returned invalid JSON.`) }
  if (!response.ok) {
    const code = /^[A-Za-z]{1,50}$/.test(body.error) ? body.error : 'UnknownError'
    throw new ApiError(method, response.status, code)
  }
  return body
}

function sameContent(existing, wanted) {
  const currentLink = existing?.embed?.external
  const wantedLink = wanted.embed.external
  return existing?.text === wanted.text &&
    JSON.stringify(existing?.langs) === JSON.stringify(wanted.langs) &&
    existing?.embed?.$type === wanted.embed.$type &&
    currentLink?.uri === wantedLink.uri &&
    currentLink?.title === wantedLink.title &&
    currentLink?.description === wantedLink.description
}

export async function publishBluesky(post, { identifier, password, fetchImpl = fetch }) {
  if (!identifier || !password) throw new Error('Missing BSKY_IDENTIFIER or BSKY_APP_PASSWORD. No post sent.')
  const session = await rpc(fetchImpl, 'com.atproto.server.createSession', {
    data: { identifier, password },
  })
  if (!session.accessJwt || !/^did:[a-z]+:[A-Za-z0-9:._%-]+$/.test(session.did) || session.active === false) {
    throw new Error('Bluesky did not return an active posting session.')
  }
  const query = { repo: session.did, collection: COLLECTION, rkey: post.rkey }
  const token = session.accessJwt
  const url = `https://bsky.app/profile/${session.did}/post/${post.rkey}`
  const readExisting = async () => {
    try { return await rpc(fetchImpl, 'com.atproto.repo.getRecord', { token, query }) }
    catch (error) { if (error.code === 'RecordNotFound') return null; throw error }
  }
  const verifyExisting = existing => {
    if (!sameContent(existing.value, post.record)) {
      throw new Error(`Existing post ${post.id} has different content; refusing to overwrite it.`)
    }
    return { id: post.id, status: 'already-published', url, uri: existing.uri }
  }
  const existing = await readExisting()
  if (existing) return verifyExisting(existing)
  try {
    // swapRecord:null is create-only. A concurrent runner cannot overwrite a post.
    const result = await rpc(fetchImpl, 'com.atproto.repo.putRecord', {
      token, data: { ...query, record: post.record, validate: true, swapRecord: null },
    })
    if (result.uri !== `at://${session.did}/${COLLECTION}/${post.rkey}` || !result.cid) {
      throw new Error('Unexpected posting response. Retry the same campaign to reconcile it.')
    }
    return { id: post.id, status: 'published', url, uri: result.uri }
  } catch (error) {
    if (error.code === 'InvalidSwap') {
      const raced = await readExisting()
      if (raced) return verifyExisting(raced)
    }
    throw error
  }
}

export async function sampleHealth({ fetchImpl = fetch } = {}) {
  const response = await fetchImpl('https://a-word-to-someone.studio-orionn.com/health', {
    signal: AbortSignal.timeout(15_000), redirect: 'error',
  })
  if (!response.ok) throw new Error(`Site health failed (HTTP ${response.status}).`)
  const body = await response.json()
  if (body.ok !== true) throw new Error('Site health is not OK.')
  const sample = { checkedAt: new Date().toISOString(), ok: true }
  for (const key of ['activeListeners', 'connections', 'words']) {
    if (!Number.isInteger(body[key]) || body[key] < 0) throw new Error(`Invalid health counter: ${key}`)
    sample[key] = body[key]
  }
  return sample
}

async function writeLog(filename, result) {
  const directory = resolve(ROOT, 'marketing/results.local')
  await mkdir(directory, { recursive: true })
  await appendFile(resolve(directory, filename), `${JSON.stringify(result)}\n`)
}

export async function main(args = process.argv.slice(2), env = process.env) {
  const [command = 'preview', ...extra] = args
  if (extra.length || !['preview', 'publish', 'health'].includes(command)) {
    throw new Error('Usage: node scripts/launch.mjs [preview|publish|health]')
  }
  if (command === 'health') {
    const sample = await sampleHealth()
    await writeLog('health.jsonl', sample)
    console.log(JSON.stringify(sample))
    return
  }
  const campaign = JSON.parse(await readFile(resolve(ROOT, 'marketing/campaign.json'), 'utf8'))
  const configured = Boolean(env.LAUNCH_START_AT)
  if (command === 'publish' && !configured) throw new Error('LAUNCH_START_AT is required. No post sent.')
  const start = parseStart(env.LAUNCH_START_AT || '2026-09-19T16:00:00Z')
  const plan = planCampaign(campaign, start)
  if (command === 'preview') {
    console.log(JSON.stringify({ mode: 'preview', dateIsExample: !configured, posts: plan }, null, 2))
    return
  }
  const candidates = duePosts(plan, new Date())
  if (candidates.length === 0) {
    console.log(JSON.stringify({ status: 'nothing-due', note: 'Future and more than six-hour-old slots are skipped.' }))
    return
  }
  if (!env.BSKY_IDENTIFIER || !env.BSKY_APP_PASSWORD) throw new Error('Set Bluesky credentials before publishing.')
  // Avoid inviting visitors while the deployed app is unhealthy.
  const sample = await sampleHealth()
  await writeLog('health.jsonl', sample)
  const result = await publishBluesky(candidates[0], {
    identifier: env.BSKY_IDENTIFIER, password: env.BSKY_APP_PASSWORD,
  })
  const entry = { checkedAt: new Date().toISOString(), campaign: campaign.id, ...result }
  await writeLog('posts.jsonl', entry)
  console.log(JSON.stringify(entry))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
