import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { duePosts, parseStart, planCampaign, publishBluesky, recordKey, sampleHealth, validateCampaign } from './launch.mjs'

const campaign = JSON.parse(await readFile(new URL('../marketing/campaign.json', import.meta.url), 'utf8'))
const start = parseStart('2026-09-19T16:00:00Z')
const plan = planCampaign(campaign, start)
const post = plan[0]
const did = 'did:plc:testaccount'
const uri = `at://${did}/app.bsky.feed.post/${post.rkey}`
const session = { accessJwt: 'test-secret', did, active: true }
const json = (body, status = 200) => new Response(JSON.stringify(body), { status })

function mockRpc(responses) {
  const calls = []
  return {
    calls,
    fetchImpl: async (url, options) => {
      const method = new URL(url).pathname.split('/').at(-1)
      calls.push({ method, options })
      const next = responses.shift()
      assert.ok(next, `Unexpected external request: ${method}`)
      assert.equal(method, next.method)
      if (next.throw) throw new Error('Simulated network failure containing test-secret')
      return json(next.body, next.status ?? 200)
    },
  }
}

const auth = { identifier: 'test.bsky.social', password: 'app-password' }
const sessionResponse = { method: 'com.atproto.server.createSession', body: session }
const absent = { method: 'com.atproto.repo.getRecord', body: { error: 'RecordNotFound' }, status: 400 }
const existing = { method: 'com.atproto.repo.getRecord', body: { uri, value: post.record } }

test('campaign uses English, distinct copy and spaced UTC slots', () => {
  assert.equal(validateCampaign(campaign), campaign)
  assert.equal(plan.length, 4)
  assert.equal(plan[1].scheduledAt, '2026-09-21T16:00:00.000Z')
  const link = new URL(post.record.embed.external.uri)
  assert.equal(link.searchParams.get('utm_source'), 'bluesky')
  assert.equal(link.searchParams.get('utm_content'), 'introduce')
  assert.deepEqual(post.record.langs, ['en'])
})

test('future and stale posts never publish in a catch-up burst', () => {
  assert.equal(duePosts(plan, new Date('2026-09-19T15:59:59Z')).length, 0)
  assert.equal(duePosts(plan, start).length, 1)
  assert.equal(duePosts(plan, new Date('2026-09-19T21:59:59Z')).length, 1)
  assert.equal(duePosts(plan, new Date('2026-09-19T22:00:00Z')).length, 0)
  assert.equal(duePosts(plan, new Date('2027-01-01T00:00:00Z')).length, 0)
})

test('stable AT Protocol keys survive rescheduling and distinguish posts', () => {
  const keys = plan.map(item => item.rkey)
  assert.equal(new Set(keys).size, keys.length)
  for (const key of keys) assert.match(key, /^[234567abcdefghij][234567a-z]{12}$/)
  assert.equal(recordKey(campaign.id, post.id), post.rkey)
  assert.equal(planCampaign(campaign, parseStart('2026-10-01T16:00:00Z'))[0].rkey, post.rkey)
})

test('reject invalid dates, duplicate copy, too-close schedules and long posts', () => {
  for (const value of ['', '2026-09-19', '2026-02-30T16:00:00Z', '2026-09-19T16:00:00+09:00']) {
    assert.throws(() => parseStart(value))
  }
  const modified = () => structuredClone(campaign)
  const duplicate = modified()
  duplicate.posts[1].text = duplicate.posts[0].text
  assert.throws(() => validateCampaign(duplicate), /duplicate/)
  const tooClose = modified()
  tooClose.posts[1].offsetHours = 1
  assert.throws(() => validateCampaign(tooClose), /48 hours/)
  const tooLong = modified()
  tooLong.posts[0].text = 'x'.repeat(301)
  assert.throws(() => validateCampaign(tooLong), /limit/)
})

test('dry credentials failure makes no external request', async () => {
  await assert.rejects(publishBluesky(post, { fetchImpl: () => assert.fail('No request expected') }), /Missing/)
})

test('publishing sends a create-only record and returns a public receipt', async () => {
  const mock = mockRpc([sessionResponse, absent, { method: 'com.atproto.repo.putRecord', body: { uri, cid: 'test-cid' } }])
  const result = await publishBluesky(post, { ...auth, fetchImpl: mock.fetchImpl })
  assert.equal(result.status, 'published')
  assert.equal(result.url, `https://bsky.app/profile/${did}/post/${post.rkey}`)
  const body = JSON.parse(mock.calls[2].options.body)
  assert.equal(body.swapRecord, null)
  assert.equal(body.validate, true)
  assert.equal(body.rkey, post.rkey)
  assert.deepEqual(body.record, post.record)
})

test('rerunning a published post does not write again, even after date edits', async () => {
  const mock = mockRpc([sessionResponse, existing])
  const rescheduled = structuredClone(post)
  rescheduled.record.createdAt = '2026-09-20T16:00:00.000Z'
  const result = await publishBluesky(rescheduled, { ...auth, fetchImpl: mock.fetchImpl })
  assert.equal(result.status, 'already-published')
  assert.equal(mock.calls.length, 2)
})

test('a concurrent successful write is reconciled without overwriting it', async () => {
  const mock = mockRpc([
    sessionResponse, absent,
    { method: 'com.atproto.repo.putRecord', status: 400, body: { error: 'InvalidSwap' } }, existing,
  ])
  assert.equal((await publishBluesky(post, { ...auth, fetchImpl: mock.fetchImpl })).status, 'already-published')
})

test('server JSON key ordering does not turn a retry into a false conflict', async () => {
  const reordered = structuredClone(existing)
  const link = post.record.embed.external
  reordered.body.value.embed = {
    external: { description: link.description, title: link.title, uri: link.uri },
    $type: post.record.embed.$type,
  }
  const mock = mockRpc([sessionResponse, reordered])
  assert.equal((await publishBluesky(post, { ...auth, fetchImpl: mock.fetchImpl })).status, 'already-published')
})

test('changed live content is never silently overwritten', async () => {
  const changed = structuredClone(existing)
  changed.body.value.text = 'Someone edited this post.'
  const mock = mockRpc([sessionResponse, changed])
  await assert.rejects(publishBluesky(post, { ...auth, fetchImpl: mock.fetchImpl }), /refusing to overwrite/)
  assert.equal(mock.calls.length, 2)
})

test('a failed lookup cannot be mistaken for an absent post', async () => {
  const mock = mockRpc([sessionResponse, { method: 'com.atproto.repo.getRecord', status: 429, body: { error: 'RateLimitExceeded' } }])
  await assert.rejects(publishBluesky(post, { ...auth, fetchImpl: mock.fetchImpl }), /429/)
  assert.equal(mock.calls.length, 2)
})

test('network ambiguity is retried with the same key and errors omit secrets', async () => {
  const mock = mockRpc([sessionResponse, absent, { method: 'com.atproto.repo.putRecord', throw: true }])
  await assert.rejects(publishBluesky(post, { ...auth, fetchImpl: mock.fetchImpl }), error => {
    assert.doesNotMatch(error.message, /test-secret/)
    return /Retry the same campaign/.test(error.message)
  })
  const retry = mockRpc([sessionResponse, existing])
  assert.equal((await publishBluesky(post, { ...auth, fetchImpl: retry.fetchImpl })).status, 'already-published')
})

test('health samples include aggregate counters only', async () => {
  const result = await sampleHealth({ fetchImpl: async () => json({ ok: true, activeListeners: 2, connections: 3, words: 1, unexpectedPrivateData: 'excluded' }) })
  assert.deepEqual(Object.keys(result), ['checkedAt', 'ok', 'activeListeners', 'connections', 'words'])
  await assert.rejects(sampleHealth({ fetchImpl: async () => json({ ok: false }) }), /not OK/)
})
