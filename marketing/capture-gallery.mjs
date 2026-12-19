// Run after `npm run dev`. Playwright is installed only in ignored browser.local.
// These captures use local demo messages, never production visitor content.
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from './browser.local/node_modules/playwright/index.mjs'

const output = new URL('./assets/', import.meta.url)
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1270, height: 760 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  await page.goto('http://localhost:5173/')
  await page.getByRole('button', { name: 'I understand, start', exact: true }).click()
  await page.getByPlaceholder('Send a word...').waitFor()
  await page.evaluate(() => {
    const label = document.createElement('div')
    label.textContent = 'Local demonstration · A Word to Someone'
    label.style.cssText = 'position:fixed;bottom:14px;left:18px;z-index:9999;font:12px system-ui;color:#aaa;background:#050505;padding:6px 9px;border-radius:5px;pointer-events:none'
    document.body.append(label)
  })
  await page.screenshot({ path: fileURLToPath(new URL('product-hunt-01.png', output)) })
  await page.getByPlaceholder('Send a word...').fill('Somewhere, someone is wishing you a good day.')
  await page.screenshot({ path: fileURLToPath(new URL('product-hunt-02.png', output)) })
  console.log('Two English gallery captures saved; demo message was not submitted.')
  const thumbnail = await context.newPage()
  await thumbnail.setViewportSize({ width: 240, height: 240 })
  await thumbnail.setContent('<!doctype html><html lang="en"><style>*{box-sizing:border-box}body{margin:0;width:240px;height:240px;background:#080808;color:#f7f7f2;font-family:Arial,sans-serif;display:flex;flex-direction:column;justify-content:center;padding:28px;letter-spacing:-2px}h1{font-size:49px;line-height:1;margin:0}p{font-size:15px;letter-spacing:0;margin:15px 0 0;color:#aaa}.dot{color:#f28c7c}</style><h1>A Word<span class="dot">.</span></h1><p>to Someone</p></html>')
  await thumbnail.screenshot({ path: fileURLToPath(new URL('product-hunt-thumbnail.png', output)) })
  console.log('240 x 240 typographic thumbnail saved.')
} finally {
  await browser.close()
}
