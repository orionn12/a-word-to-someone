import { createHash } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { accessToken, authDirectory } from './connect-x.mjs'
import { sampleHealth } from './launch.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))

export function validatePost(post) {
  // These reviewed launch posts use ASCII. Count the full URL conservatively.
  if (!/^[a-z0-9-]+$/.test(post.id) || typeof post.text !== 'string' ||
      !/^[\x20-\x7e\n]+$/.test(post.text) || post.text.length > 280 ||
      !post.text.includes('https://a-word-to-someone.studio-orionn.com/')) {
    throw new Error('Invalid English X launch post.')
  }
  return post
}

export async function publishPost(post, { token, directory, fetchImpl = fetch }) {
  validatePost(post)
  if (!token) throw new Error('Missing user authorization. No X post sent.')
  await mkdir(directory, { recursive: true })
  const receiptFile = resolve(directory, `${post.id}.json`)
  const digest = createHash('sha256').update(post.text).digest('hex')
  let claim
  try { claim = await open(receiptFile, 'wx', 0o600) }
  catch (error) {
    if (error.code !== 'EEXIST') throw error
    const prior = JSON.parse(await readFile(receiptFile, 'utf8'))
    if (prior.digest !== digest) throw new Error('Post copy differs from its existing receipt. No overwrite or repost.')
    if (prior.status === 'published') return { ...prior, status: 'already-published' }
    throw new Error('An earlier X attempt needs reconciliation. Check the account before any retry; no duplicate sent.')
  }
  const base = { id: post.id, digest, attemptedAt: new Date().toISOString() }
  try { await claim.writeFile(JSON.stringify({ ...base, status: 'pending' })); await claim.sync() }
  finally { await claim.close() }
  // Once attempted, never automatically retry an ambiguous remote write.
  // This receipt directory must persist between runs (not an ephemeral CI disk).
  let response
  try {
    response = await fetchImpl('https://api.x.com/2/tweets', {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: post.text }),
      signal: AbortSignal.timeout(20_000), redirect: 'error',
    })
  } catch { throw new Error('X posting result is uncertain. Inspect the account; automatic retry is disabled.') }
  if (!response.ok) throw new Error(`X posting failed (HTTP ${response.status}). Resolve the receipt before retrying.`)
  let data
  try { data = await response.json() } catch { throw new Error('X response was unreadable. Inspect the account before retrying.') }
  if (!/^\d+$/.test(data?.data?.id)) throw new Error('X response has no valid post ID. Inspect the account before retrying.')
  const result = { ...base, status: 'published', postId: data.data.id, url: `https://x.com/i/web/status/${data.data.id}` }
  const temporary = `${receiptFile}.tmp`
  await writeFile(temporary, JSON.stringify(result), { mode: 0o600 })
  await rename(temporary, receiptFile)
  return result
}

export async function main(args = process.argv.slice(2)) {
  const [command = 'preview', id, ...extra] = args
  const posts = JSON.parse(await readFile(resolve(root, 'marketing/x-posts.json'), 'utf8')).map(validatePost)
  if (extra.length || !['preview', 'publish'].includes(command)) throw new Error('Usage: publish-x.mjs preview | publish POST_ID')
  if (command === 'preview') { console.log(JSON.stringify(posts, null, 2)); return }
  const post = posts.find(item => item.id === id)
  if (!post) throw new Error('Choose an existing reviewed POST_ID.')
  await mkdir(authDirectory, { recursive: true })
  const lockFile = resolve(authDirectory, 'publish.lock')
  let lock
  try { lock = await open(lockFile, 'wx', 0o600) }
  catch { throw new Error('Another X run is active or interrupted. Reconcile it before publishing.') }
  try {
    const token = await accessToken()
    await sampleHealth()
    console.log(JSON.stringify(await publishPost(post, {
      token, directory: resolve(root, 'marketing/x-receipts.local'),
    })))
  } finally { await lock.close(); await unlink(lockFile) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
