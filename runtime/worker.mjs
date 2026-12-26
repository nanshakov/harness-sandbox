import { L } from './limits.mjs'
import http from 'node:http'
import { createWriteStream } from 'node:fs'
import { statSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { workerPath, previewName } from './space-paths.mjs'
import { draining } from './package-policy.mjs'
import { runLocal, decode } from './package-runner.mjs'
import { validatePackageRequest } from './packages.mjs'
import { listen, relay } from './relay.mjs'
import { discover, search } from './catalog.mjs'
import { limit, validArgs, seconds } from './rpc.mjs'

const box = process.env.BOX
const gate = '/links/tools/.harness-package-drain'
const extra = ['/work/bin','/work/packages/bin','/work/packages/pip/bin']
process.env.PATH += ':' + extra.join(':')
const proxy = {}
if (process.env.BOX_PACKAGE_PROXY) {
  relay({host:'127.0.0.1', port:8138}, process.env.BOX_PACKAGE_PROXY)
  proxy.HTTPS_PROXY = proxy.https_proxy = 'http://127.0.0.1:8138'
  proxy.NO_PROXY = proxy.no_proxy = 'localhost,127.0.0.1'
}
await mkdir('/work/.home', { recursive: true, mode: 0o700 })
await mkdir('/work/.tmp', { recursive: true, mode: 0o700 })
const python = process.env.VIRTUAL_ENV === '/work/.venv'
const pythonEnv = python ? {
  VIRTUAL_ENV: process.env.VIRTUAL_ENV, PIP_PROXY: process.env.PIP_PROXY,
  PIP_NO_INDEX: process.env.PIP_NO_INDEX, PIP_FIND_LINKS: process.env.PIP_FIND_LINKS,
  PIP_DISABLE_PIP_VERSION_CHECK: process.env.PIP_DISABLE_PIP_VERSION_CHECK,
} : {}
// pip installs and removes entry points in the persistent virtual environment.
const binVersion = () => [...extra,'/work/.venv/bin'].map(dir => {
  try { return statSync(dir)?.mtimeMs } catch { return '' }
}).join(':')
let stamp = binVersion()
let catalog = discover()
const defaultSeconds = L.toolSeconds

// Each record is one line, independent of the child's encoding or line length.
// Await actual socket writes so a slow destination throttles the child.
function emit(res, record) {
  return new Promise((resolve, reject) => {
    res.write(JSON.stringify(record) + '\n', err => err ? reject(err) : resolve())
  })
}

async function execute(path, args, cwd, timeoutSeconds, res, work) {
  const child = spawn(path, args, {
    cwd: work, shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: '/work/.home', TMPDIR: cwd, HARNESS_WORK_DIR:work, ...pythonEnv, ...proxy,
      ...(process.env.BOX_WEB_PREVIEW==='1' ? {HARNESS_PREVIEW_SOCKET:'/links/preview/'+previewName(work)} : {}) },
  })
  let reason
  let stopped = false
  function stop(why) {
    if (stopped) return
    stopped = true
    reason = why
    if (child.pid) {
      try { process.kill(-child.pid, 'SIGKILL') } catch { /* already exited */ }
    }
  }
  function abort() {
    stop('client disconnected')
    child.stdout.destroy()
    child.stderr.destroy()
  }
  const timer = timeoutSeconds ? setTimeout(() => {
    stop('timeout')
    child.stdout.destroy()
    child.stderr.destroy()
  }, timeoutSeconds * 1000) : null
  const exit = new Promise(resolve => {
    child.once('error', error => { stop(error.code || 'spawn error'); resolve(126) })
    child.once('exit', code => { stop(); resolve(code) })
  })
  res.once('close', abort)
  if (res.destroyed) abort()
  async function pump(channel) {
    try {
      for await (const chunk of child[channel]) {
        await emit(res, { channel, data: chunk.toString('base64') })
      }
    } catch (error) {
      if (reason !== 'timeout' && !res.destroyed) throw error
    }
  }
  try {
    const [code] = await Promise.all([exit, pump('stdout'), pump('stderr')])
    const timeout = reason === 'timeout'
    const exitCode = timeout ? 124 : code === null || code < 0 ? 126 : code
    return { exitCode, ...(exitCode ? { error: reason || 'tool failed', timeout } : {}) }
  } finally {
    clearTimeout(timer)
    res.off('close', abort)
    stop('aborted')
  }
}

let busy = 0, changing = false
const server = http.createServer({ requestTimeout: L.uploadSeconds * 1000, maxHeaderSize: 16384 + L.argKiB * 2048 }, async (req, res) => {
  function send(status, value) {
    res.writeHead(status, { 'content-type': 'application/json', connection: 'close' })
    res.end(JSON.stringify({ box, ...value }))
  }
  if (req.method === 'GET' && req.url === '/busy') return send(200, { busy, draining: draining(gate) })
  if (req.method === 'POST' && (changing || draining(gate))) return send(429, {error:'worker busy or being updated'})
  if (req.method === 'POST' && req.url === '/packages') {
    let data,actor
    try {
      const [encoded,source] = decode(req.headers['x-envtool-argv'])
      actor = source === 'agent' ? 'agent' : 'user'
      data = validatePackageRequest(decode(encoded), L)
      if (data.box !== box || req.headers['content-length'] !== '0') throw Error('wrong worker')
    } catch { return send(400, {error:'invalid package request'}) }
    const change = !['list','refresh'].includes(data.action)
    if (busy >= L.parallelJobs || (busy && change)) return send(429, {error:'worker busy'})
    busy++
    if (change) changing = true
    try {
      const reply = await runLocal(data, actor)
      if (data.action !== 'list') { catalog = discover(); stamp = binVersion() }
      return send(200, reply)
    } catch (e) { return send(400, {error:e.message}) }
    finally { busy--; if (change) changing = false }
  }
  const version = binVersion()
  if (stamp !== version) {
    catalog = discover()
    stamp = version
  }
  const { names, tools, featured } = catalog
  if (req.method === 'GET') {
    if (req.url === '/tools') return send(200, { spaces:true, profile:process.env.BOX_PROFILE, count: names.length, tools: names, featured, limit, timeoutSeconds: defaultSeconds,
      ...(python ? { venv: '/work/.venv', pypi: process.env.PYPI_RELAY === '1' } : {}),
    })
    if (req.url.startsWith('/tools?q=')) {
      const q = new URLSearchParams(req.url.slice(7)).get('q')
      if (!q?.trim() || q.length > L.searchChars) return send(400, { error: 'invalid search' })
      return send(200, search(tools, q))
    }
    const entry = tools.get(req.url.match(/^\/tools\/([^/]+)$/)?.[1])
    if (entry) return send(200, { command: entry })
  }
  const tool = req.url.match(/^\/run\/([^/]+)$/)?.[1]
  if (req.method !== 'POST' || !tools.has(tool)) return send(404, { error: 'unknown tool' })
  if (!req.headers['content-length']) return send(411, { error: 'content-length required' })
  const size = Number(req.headers['content-length'])
  if (size > limit) return send(413, { error: 'file exceeds ' + L.uploadMiB + ' MiB' })
  const mode = req.headers['x-envtool-file']
  let args, timeoutSeconds, work
  try {
    work = workerPath(req.headers['x-envtool-space'])
    timeoutSeconds = seconds(req.headers['x-envtool-timeout'] ?? defaultSeconds)
    args = JSON.parse(Buffer.from(req.headers['x-envtool-argv'], 'base64url').toString())
  } catch { return send(400, { error: 'invalid argv or timeout' }) }
  if (!validArgs(args) || !['0', '1'].includes(mode) || (mode === '0' && (size || args.includes('{file}')))) {
    return send(400, { error: 'invalid arguments or missing file' })
  }
  if (busy >= L.parallelJobs) return send(429, { error: 'worker busy, try again' })
  busy++
  let dir
  try {
    dir = await mkdtemp('/work/.tmp/job-')
    if (mode === '1') {
      const file = dir + '/input'
      await pipeline(req, createWriteStream(file, { flags: 'wx', mode: 0o400 }))
      if (!args.includes('{file}')) args.push('{file}')
      args = args.map(a => a === '{file}' ? file : a)
    } else req.resume()
    if (res.destroyed) return
    const started = Date.now()
    const metadata = { id: randomUUID(), box, tool, cwd:work, startedAt: new Date(started).toISOString(), timeoutSeconds }
    res.writeHead(200, { 'content-type': 'application/x-ndjson', connection: 'close' })
    await emit(res, { start: metadata })
    const result = await execute(tools.get(tool).path, args, dir, timeoutSeconds, res, work)
    result.durationMs = Date.now() - started
    console.log(JSON.stringify({ ...metadata, ...result }))
    if (!res.destroyed) res.end(JSON.stringify({ end: result }) + '\n')
  } catch {
    if (!res.headersSent) send(500, { error: 'worker could not process request' })
    else res.destroy()
  } finally {
    try { if (dir) await rm(dir, { recursive: true, force: true }) }
    catch { console.error('temporary directory cleanup failed') }
    busy--
  }
})
server.maxConnections = L.workerConnections
listen(server, '/links/tools/rpc.sock')
