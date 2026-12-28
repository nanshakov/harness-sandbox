import { startScheduler } from './jobs.mjs'
import { L } from './limits.mjs'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { relay } from './relay.mjs'
import { formatPrompt } from './prompt.mjs'
import { boxes, request } from './rpc.mjs'
import { buildRoutes, routingPrompt } from './worker-routing.mjs'

const { DSH_HOME, MODEL_ID } = process.env
const contextWindow = L.contextTokens
if (!MODEL_ID || !Number.isSafeInteger(contextWindow) || contextWindow < 1024) {
  throw new Error('Invalid model configuration')
}
mkdirSync(DSH_HOME, { recursive: true })
const network = JSON.parse(process.env.HARNESS_NETWORK || '{"mode":"off","domains":[]}')
for (const name of ['bin', 'src', 'downloads', 'packages/bin', '.cache/npm']) {
  mkdirSync('/home/node/workspace/' + name, { recursive: true })
}
if (network.mode !== 'off') relay({ host: '127.0.0.1', port: 8138 }, '/links/egress/proxy.sock')
console.log('Harness HTTPS · ' + network.mode)
if (!process.env.TOOL_BOXES && process.env.TOOL_BOXES !== '') throw new Error('Start the configured project via Start.bat or node manager.mjs start')
const reports = await Promise.all(boxes.map(async box => {
  const inventory = await request(box, '/tools')
  if (!Array.isArray(inventory.tools)) throw new Error('Rebuild ' + box + '-tools')
  console.log('envtool · ' + box + ' · ' + inventory.count + ' commands')
  return inventory
}))
startScheduler(reports)
const strict = process.env.HARNESS_WORKER_ROUTING==='strict'
const instructions = formatPrompt(readFileSync(new URL('./instructions.md', import.meta.url), 'utf8'), reports, L, 'en', network) +
  (strict ? '\n\n'+routingPrompt : '')
const plugin = {instructions, ...(strict ? {routes:buildRoutes(reports)} : {})}
const config = [
  { insert: [{ id: 'harness-spaces', name: '/opt/box/spaces-plugin.mjs' },
    { id: 'harness-environments', name: '/opt/box/environment-plugin.mjs', config: plugin }] },
  { id: 'ui-sidebar-browser', disabled: false },
  { id: 'bash-sandbox', config: { timeoutMs: L.bashSeconds * 1000, maxTimeoutMs: L.bashMaxSeconds * 1000 } },
  { id: 'llm-pi-ai', config: { providers: { strata: {
    displayName: process.env.BOX_SHARED_SKILLS?'Harness · Выбор в панели':'Strata · Harness', api: 'openai-completions',
    baseURL: 'http://127.0.0.1:8091/v1', apiKeyEnv: 'BOX_MODEL_KEY',
    compat: { supportsDeveloperRole: false, maxTokensField: 'max_tokens' },
    models: [{ id: MODEL_ID, name: MODEL_ID, contextWindow, maxTokens: L.replyTokens }],
  } } } },
  { id: 'agent-default-model', config: { provider: 'strata', model: MODEL_ID } },
]
if (process.env.BOX_MOBILE === '1') {
  config[0].insert.push({
    id: 'mobile-remote', name: '/opt/harness/mobile/node_modules/@dsh-mobile/mobile-remote/lib/index.js',
    config: {
      path: '/m', authToken: '@auto', printConnectionInfo: false, openPairPage: false, warmUpOnStart: false,
      lanBridge: { enabled: true, host: '127.0.0.1', port: 3081, ipv6: false },
      relay: { enabled: false, urls: [] }, p2p: { enabled: false, stun: [] },
      agentHub: { enabled: false }, pushUrls: [], notifyPhone: { enabled: false },
      liveActivityPush: { endpoint: '' }, phonePush: { endpoint: '' }, maxConnections: L.mobileConnections,
    },
  })
  relay('/links/web/mobile.sock', { host: '127.0.0.1', port: 3081 })
}
writeFileSync('/tmp/strata.yml', JSON.stringify(config))
relay({ host: '127.0.0.1', port: 8091 }, '/links/model/strata.sock')
relay('/links/web/harness.sock', { host: '127.0.0.1', port: 3080 })

const dsh = spawn(process.execPath, [
  '/opt/harness/node_modules/@deepseek-ai/dsh/lib/bin.js',
  'web', '--patch', '/tmp/strata.yml', '--host', '127.0.0.1', '--port', '3080', '--no-open',
], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, BOX_MODEL_KEY: 'local-gateway' } })
for (const stream of [dsh.stdout, dsh.stderr]) {
  createInterface({ input: stream }).on('line', line => {
    const clean = line.replace(/\x1b\[[0-9;]*m/g, '')
    const login = clean.match(/https?:\/\/[^\s]+?\?token=([\w.-]+)/)
    if (login) writeFileSync('/tmp/harness-token', login[1], { mode: 0o600 })
    console.log(clean.replace(/([?&]token=)[^\s&]+/gi, '$1[hidden]'))
  })
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => dsh.kill(signal))
dsh.on('exit', code => process.exit(code ?? 1))
