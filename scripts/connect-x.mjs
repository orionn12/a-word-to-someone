import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openLaunchBrowser } from './launch-browser.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
export const authDirectory = resolve(root, 'marketing/x-auth.local')
export const callbackUrl = 'http://127.0.0.1:9431/callback'
export const scopes = ['tweet.read', 'tweet.write', 'users.read', 'offline.access']

export function authorization(clientId) {
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  const url = new URL('https://x.com/i/oauth2/authorize')
  const values = {
    response_type: 'code', client_id: clientId, redirect_uri: callbackUrl,
    scope: scopes.join(' '), state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }
  for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value)
  return { state, verifier, url: url.href }
}

export function callbackCode(requestUrl, expectedState) {
  const url = new URL(requestUrl, callbackUrl)
  if (url.pathname !== '/callback' || url.searchParams.getAll('state').length !== 1 ||
      url.searchParams.get('state') !== expectedState) throw new Error('Invalid authorization callback.')
  if (url.searchParams.has('error')) throw new Error('Authorization was declined. No credentials saved.')
  const code = url.searchParams.get('code')
  if (!code || url.searchParams.getAll('code').length !== 1) throw new Error('Missing authorization code.')
  return code
}

export async function tokenRequest(parameters, fetchImpl = fetch) {
  let response
  try {
    response = await fetchImpl('https://api.x.com/2/oauth2/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(parameters), signal: AbortSignal.timeout(20_000), redirect: 'error',
    })
  } catch { throw new Error('X authorization request failed. Please reconnect; no secret has been printed.') }
  if (!response.ok) throw new Error(`X authorization failed (HTTP ${response.status}). Check the Native App and callback settings.`)
  let token
  try { token = await response.json() } catch { throw new Error('X returned an invalid authorization response.') }
  if (!token.access_token || !token.refresh_token || !Number.isFinite(token.expires_in) || token.expires_in <= 0 ||
      !scopes.every(scope => String(token.scope || '').split(' ').includes(scope))) {
    throw new Error('X did not grant all required posting/refresh scopes. Please reconnect.')
  }
  return { ...token, client_id: parameters.client_id, expires_at: Date.now() + token.expires_in * 1000 }
}

export async function saveToken(token) {
  await mkdir(authDirectory, { recursive: true })
  const temporary = resolve(authDirectory, `tokens-${randomBytes(8).toString('hex')}.tmp`)
  await writeFile(temporary, JSON.stringify(token), { mode: 0o600, flag: 'wx' })
  await rename(temporary, resolve(authDirectory, 'tokens.json'))
}

export async function accessToken() {
  let token
  try { token = JSON.parse(await readFile(resolve(authDirectory, 'tokens.json'), 'utf8')) }
  catch { throw new Error('X is not connected. Complete CONNECT-X.cmd first.') }
  if (!token.access_token || !Number.isFinite(token.expires_at)) throw new Error('Invalid saved X authorization. Reconnect.')
  if (token.expires_at < Date.now() + 60_000) {
    token = await tokenRequest({ grant_type: 'refresh_token', client_id: token.client_id, refresh_token: token.refresh_token })
    await saveToken(token)
  }
  return token.access_token
}

export async function main() {
  const clientId = (await readFile(resolve(root, 'marketing/x-client-id.txt'), 'utf8')).trim()
  if (!clientId || clientId.includes('PASTE_') || /\s/.test(clientId)) {
    throw new Error('Paste your public OAuth 2.0 Client ID into marketing/x-client-id.txt first. Do not paste an API key or secret.')
  }
  const auth = authorization(clientId)
  let exchanging = false
  let timer
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'text/plain; charset=utf-8')
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Referrer-Policy', 'no-referrer')
    if (request.method !== 'GET' || request.headers.host !== '127.0.0.1:9431' || exchanging) {
      response.writeHead(400).end('Invalid request.'); return
    }
    let code
    try { code = callbackCode(request.url, auth.state) }
    catch { response.writeHead(400).end('認証が完了していません。元のX認証画面からやり直してください。'); return }
    exchanging = true
    try {
      const token = await tokenRequest({
        grant_type: 'authorization_code', code, client_id: clientId,
        redirect_uri: callbackUrl, code_verifier: auth.verifier,
      })
      await saveToken(token)
      response.end('Xの接続が完了しました。投稿はまだしていません。Codexに「X接続済み」と伝えてください。')
      console.log('X connected. Credentials saved locally; no post was sent.')
    } catch {
      response.writeHead(502).end('接続に失敗しました。アプリ設定を確認してCONNECT-X.cmdを再実行してください。')
      console.error('X connection failed. No response body or credentials were logged.')
      process.exitCode = 1
    } finally { clearTimeout(timer); server.close() }
  })
  await new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(9431, '127.0.0.1', done)
  })
  timer = setTimeout(() => { console.error('Authorization timed out. Run CONNECT-X.cmd again.'); server.close() }, 10 * 60_000)
  try { await openLaunchBrowser(auth.url) }
  catch { clearTimeout(timer); server.close(); throw new Error('Could not open Chrome for X authorization.') }
  console.log('Finish authorizing in the X browser tab. This window waits up to 10 minutes.')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
