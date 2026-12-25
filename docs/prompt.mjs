import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { formatPrompt } from '../runtime/prompt.mjs'

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')
const project = process.env.BOX_PROJECT || 'default'
const prefix = project === 'default' ? 'harness-sandbox' : 'harness-sandbox-' + project
const query = (...args) => JSON.parse(execFileSync('docker',
  ['compose', '-p', prefix, 'exec', '-T', 'harness', ...args], { cwd: import.meta.dirname + '/..', windowsHide: true, encoding: 'utf8' }))
const limits = query('printenv', 'BOX_LIMITS')
const network = query('printenv', 'HARNESS_NETWORK')
const inventories = query('envtool', 'boxes').map(({ box }) => query('envtool', 'list', box))
for (const [lang, file] of [['en', '../runtime/instructions.md'], ['ru', './instructions.ru.md']]) {
  const prompt = formatPrompt(read(file), inventories, limits, lang, network)
  writeFileSync(new URL('./System-Prompt.' + lang + '.md', import.meta.url), prompt + '\n')
  console.log(lang, prompt.length)
}
