import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep, basename } from 'node:path'
import test from 'node:test'
import { authorization, callbackCode, callbackUrl, scopes, tokenRequest } from './connect-x.mjs'
import { publishPost, validatePost } from './publish-x.mjs'

const posts = JSON.parse(await readFile(new URL('../marketing/x-posts.json', import.meta.url), 'utf8'))

async function cleanup(directory) {
  const absolute = resolve(directory)
  assert.ok(absolute.startsWith(`${resolve(tmpdir())}${sep}`) && basename(absolute).startsWith('aw-x-test-'))
  await rm(absolute, { recursive: true })
}

test('X launch copy fits a normal English post', () => {
  assert.equal(new Set(posts.map(post => post.id)).size, posts.length)
  for (const post of posts) validatePost(post)
  assert.throws(() => validatePost({ id: '../escape', text: posts[0].text }))
  assert.throws(() => validatePost({ ...posts[0], text: posts[0].text.repeat(4) }))
})

test('OAuth uses S256 PKCE, distinct state and an exact loopback callback', () => {
  const auth = authorization('public-client-id')
  const url = new URL(auth.url)
  assert.equal(url.origin, 'https://x.com')
  assert.equal(url.searchParams.get('redirect_uri'), callbackUrl)
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('code_challenge'), createHash('sha256').update(auth.verifier).digest('base64url'))
  assert.notEqual(auth.state, authorization('public-client-id').state)
  assert.equal(url.searchParams.get('scope'), scopes.join(' '))
})

test('callback rejects missing, duplicated and incorrect state/code', () => {
  assert.equal(callbackCode('/callback?state=right&code=code', 'right'), 'code')
  for (const url of ['/callback?code=code', '/callback?state=wrong&code=code', '/callback?state=right&state=right&code=code', '/callback?state=right&code=one&code=two', '/other?state=right&code=code', '/callback?state=right&error=access_denied']) {
    assert.throws(() => callbackCode(url, 'right'))
  }
})

test('authorization errors never expose a remote secret', async () => {
  await assert.rejects(tokenRequest({ client_id: 'public' }, async () => new Response('secret-token', { status: 401 })), error => {
    assert.doesNotMatch(error.message, /secret-token/)
    return /401/.test(error.message)
  })
})

test('a successful post has a durable receipt and reruns send nothing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aw-x-test-'))
  try {
    let calls = 0
    const options = { token: 'test-token', directory, fetchImpl: async () => { calls++; return Response.json({ data: { id: '12345' } }) } }
    assert.equal((await publishPost(posts[0], options)).status, 'published')
    assert.equal((await publishPost(posts[0], options)).status, 'already-published')
    assert.equal(calls, 1)
    const receipt = await readFile(join(directory, `${posts[0].id}.json`), 'utf8')
    assert.doesNotMatch(receipt, /test-token/)
    await assert.rejects(publishPost({ ...posts[0], text: `${posts[0].text}\nHello` }, options), /differs/)
  } finally { await cleanup(directory) }
})

test('an ambiguous send cannot automatically become a duplicate', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aw-x-test-'))
  try {
    let calls = 0
    const options = { token: 'test-token', directory, fetchImpl: async () => { calls++; throw new Error('secret-token') } }
    await assert.rejects(publishPost(posts[0], options), /uncertain/)
    await assert.rejects(publishPost(posts[0], options), /reconciliation/)
    assert.equal(calls, 1)
  } finally { await cleanup(directory) }
})
