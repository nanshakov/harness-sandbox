import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { formatPrompt } from '../runtime/prompt.mjs'
import { readLimits } from '../runtime/limits.mjs'

const settings = { ...readLimits(), featuredRows: 2, uploadMiB: 93, toolSeconds: 0, previewKiB: 0 }
const extra = { box: 'extra', count: 3, tools: ['a','b','c'], featured: ['a','b','c'] }
const python = { box: 'dev', count: 2, tools: ['python','pip'], venv: '/work/.venv', pypi: false }
for (const [lang, file] of [['en','../runtime/instructions.md'], ['ru','../docs/instructions.ru.md']]) {
  const template = readFileSync(new URL(file, import.meta.url), 'utf8')
  const render = items => formatPrompt(template, items, settings, lang)
  const prompt = render([extra, python])
  assert.match(prompt, /internet access is off|Интернет для самого Harness отключён/)
  const allow = formatPrompt(template, [], settings, lang, {mode:'allowlist', domains:['registry.npmjs.org']})
  assert.match(allow, /registry\.npmjs\.org/)
  assert.match(formatPrompt(template, [], settings, lang, {mode:'public'}), /public domains|публичным доменам/)
  assert.match(prompt, /extra` \(3\) — a, b\n/)
  assert.match(prompt, /envtool dev pip -- install PACKAGE/)
  assert.match(prompt, /envtool search \[BOX\] TERM/)
  assert.match(prompt, /93 (MiB|МиБ)/)
  assert.match(prompt, /0 (KiB|КиБ)/)
  assert.doesNotMatch(prompt, /PyPI|\{(?!file\})\w+\}/)
  assert.match(render([{ ...python, pypi: true }]), /PyPI/)
  assert.doesNotMatch(render([]), /envtool dev |envtool python |PyPI|\{reports\}/)
}
console.log('OK · инструкции на двух языках, новый контейнер, пустой каталог, лимиты и PyPI')
