import { spawn } from 'node:child_process'
import { access, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
export const profile = resolve(root, 'marketing/accounts.local')
export const endpoint = 'http://127.0.0.1:9430'

export async function chromePath() {
  for (const candidate of [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    process.env.LOCALAPPDATA && resolve(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'),
  ].filter(Boolean)) {
    try { await access(candidate); return candidate } catch { /* Try next installation. */ }
  }
  throw new Error('Google Chrome was not found.')
}

export async function openLaunchBrowser(url) {
  const executable = await chromePath()
  await mkdir(profile, { recursive: true })
  const child = spawn(executable, [
    `--user-data-dir=${profile}`,
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=9430',
    '--no-first-run', '--no-default-browser-check',
    url || pathToFileURL(resolve(root, 'marketing/first-launch.html')).href,
  ], { detached: true, stdio: 'ignore', windowsHide: true })
  await new Promise((done, reject) => { child.once('spawn', done); child.once('error', reject) })
  child.unref()
}

async function main() {
  if (process.argv[2] === '--check') {
    await chromePath()
    await access(resolve(root, 'marketing/first-launch.html'))
    console.log('Ready: Chrome and the first-launch guide are available. No browser opened.')
    return
  }
  if (process.argv.length > 2) throw new Error('Usage: node scripts/launch-browser.mjs [--check]')
  await openLaunchBrowser()
  console.log('Opened the first-launch guide in the dedicated Chrome profile.')
  console.log('Complete sign-in yourself, then tell Codex which services are ready.')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
