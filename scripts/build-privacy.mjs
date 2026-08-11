// Generates public/privacy.html from the policy text in src/App.tsx.
//
// Google's OAuth consent screen needs a privacy policy at a real URL that works without
// JavaScript, but the policy shown inside the app is a React dialog. Rather than keeping two
// copies in step by hand, the page is generated from the same source on every build.
import { readFileSync, writeFileSync } from 'node:fs'

const SOURCE = new URL('../src/App.tsx', import.meta.url)
const TARGET = new URL('../public/privacy.html', import.meta.url)

function readPolicy(source, name) {
  const start = source.indexOf(`const ${name} = [`)
  if (start < 0) throw new Error(`${name} not found in src/App.tsx`)
  const open = source.indexOf('[', start)
  const close = source.indexOf('\n]', open)
  if (close < 0) throw new Error(`${name} is not terminated`)

  const paragraphs = source
    .slice(open + 1, close)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith("'"))
    .map((line) => line.replace(/^'/, '').replace(/',?$/, ''))

  if (!paragraphs.length) throw new Error(`${name} has no paragraphs`)
  return paragraphs
}

function escapeHtml(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const source = readFileSync(SOURCE, 'utf8')
const japanese = readPolicy(source, 'CURRENT_PRIVACY_POLICY_JA')
const english = readPolicy(source, 'CURRENT_PRIVACY_POLICY_EN')
const paragraphs = (items) => items.map((item) => `      <p>${escapeHtml(item)}</p>`).join('\n')

writeFileSync(
  TARGET,
  `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>プライバシーポリシー | A Word to Someone</title>
    <meta name="description" content="Privacy policy for A Word to Someone." />
    <style>
      body { margin: 0; background: #050505; color: #dcdcd4; font-family: system-ui, sans-serif; line-height: 1.8; }
      main { max-width: 760px; margin: 0 auto; padding: 48px 24px 96px; }
      h1 { color: #f7f7f2; font-size: 28px; margin: 0 0 8px; }
      h2 { color: #f7f7f2; font-size: 20px; margin: 48px 0 12px; }
      p { margin: 0 0 16px; }
      a { color: #bfe3c4; }
    </style>
  </head>
  <body>
    <main>
      <h1>プライバシーポリシー</h1>
      <p><a href="/">A Word to Someone</a></p>
${paragraphs(japanese)}
      <h2>Privacy policy (English)</h2>
${paragraphs(english)}
    </main>
  </body>
</html>
`,
  'utf8',
)

console.log(`privacy.html generated (${japanese.length} ja / ${english.length} en paragraphs)`)
