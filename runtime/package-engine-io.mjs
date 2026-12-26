import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat, mkdir, open, opendir, realpath, rm } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import tls from 'node:tls'

export async function inspect(path) {
  try { return await lstat(path) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

export function within(root, path) {
  const child = relative(root, path)
  return child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child)
}

export async function directory(root, path, create = true) {
  if (!within(root, path)) throw new Error('path outside workspace')
  let current = root
  for (const part of relative(root, path).split(sep).filter(Boolean)) {
    current = join(current, part)
    if (create) await mkdir(current, { mode: 0o700 }).catch(error => {
      if (error.code !== 'EEXIST') throw error
    })
    if (!(await inspect(current))?.isDirectory()) throw new Error('unsafe directory: ' + part)
  }
  return current
}

export async function erase(root, path) {
  if (root === path || !within(root, path)) throw new Error('invalid removal path')
  await directory(root, dirname(path), false)
  await rm(path, { recursive: true, force: true })
}

export async function bytes(path) {
  const entry = await inspect(path)
  if (!entry || entry.isSymbolicLink()) return 0
  if (entry.isFile()) return entry.size
  if (!entry.isDirectory()) return 0
  let total = 0
  for await (const child of await opendir(path)) total += await bytes(join(path, child.name))
  return total
}

export async function tool(name) {
  for (const root of ['/usr/local/bin', '/usr/bin', '/bin', '/usr/local/go/bin', '/usr/local/cargo/bin', '/opt/box']) {
    const path = join(root, name)
    try { await access(path, constants.X_OK); return path } catch { /* try next directory */ }
  }
}

export function shorten(value, limit) {
  const data = Buffer.from(String(value))
  return data.length <= limit ? data.toString() : data.subarray(0, Math.max(0, limit - 3)).toString().replace(/\uFFFD$/, '') + '...'
}

export function execute(path, args, { cwd, env, signal, log, maxOutput = 0 }) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(path, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const output = []
    let remaining = maxOutput
    let overflow = false
    const stop = () => {
      if (!child.pid) return
      try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
    }
    const cleanup = () => signal.removeEventListener('abort', stop)
    signal.addEventListener('abort', stop, { once: true })
    child.stdout.on('data', chunk => {
      if (!maxOutput) return log(chunk)
      if (chunk.length > remaining) { overflow = true; stop(); return }
      remaining -= chunk.length
      output.push(chunk)
    })
    child.stderr.on('data', log)
    child.once('error', error => { cleanup(); reject(error) })
    child.once('exit', stop)
    child.once('close', code => {
      cleanup()
      if (overflow) reject(new Error('package manager returned too much data'))
      else if (signal.aborted) reject(new Error('package operation timed out'))
      else if (code !== 0) reject(new Error(`package command failed (${code ?? 'terminated'})`))
      else resolve(Buffer.concat(output).toString())
    })
  })
}

export async function relay(socketPath, signal) {
  if (!(await inspect(socketPath))?.isSocket()) throw new Error('package gateway is unavailable')
  const sockets = new Set()
  const server = net.createServer(client => {
    const upstream = net.createConnection(socketPath)
    sockets.add(client)
    sockets.add(upstream)
    const close = () => { client.destroy(); upstream.destroy() }
    for (const socket of [client, upstream]) {
      socket.on('error', close)
      socket.on('close', () => { sockets.delete(socket); close() })
    }
    client.pipe(upstream).pipe(client)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = 'http://127.0.0.1:' + server.address().port
  const close = () => {
    signal.removeEventListener('abort', close)
    server.close()
    for (const socket of sockets) socket.destroy()
  }
  signal.addEventListener('abort', close, { once: true })
  if (signal.aborted) close()
  return { address, close }
}

function requestThroughProxy(url, socketPath, signal) {
  return new Promise((resolve, reject) => {
    const authority = url.hostname + ':443'
    const proxy = http.request({
      socketPath, method: 'CONNECT', path: authority, headers: { Host: authority }, signal, agent: false,
    })
    proxy.once('error', reject)
    proxy.once('connect', (response, socket, head) => {
      if (response.statusCode !== 200 || head.length) {
        socket.destroy()
        return reject(new Error('package gateway rejected the connection'))
      }
      const agent = new https.Agent({ keepAlive: false })
      agent.createConnection = () => tls.connect({ socket, servername: url.hostname, rejectUnauthorized: true })
      const request = https.get(url, { agent, signal, headers: { 'User-Agent': 'harness-package-engine/1' } }, resolve)
      request.once('error', error => { agent.destroy(); reject(error) })
      request.once('close', () => agent.destroy())
    })
    proxy.end()
  })
}

export function httpsUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\]/u.test(value)) throw new Error('invalid HTTPS URL')
  let url
  try { url = new URL(value) } catch { throw new Error('invalid HTTPS URL') }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(url.hostname)) {
    throw new Error('HTTPS download requires a public hostname on port 443')
  }
  return url
}

export async function download(url, socketPath, file, executable, limit, signal) {
  if (!(await inspect(socketPath))?.isSocket()) throw new Error('package gateway is unavailable')
  for (let redirects = 0; redirects < 6; redirects++) {
    const response = await requestThroughProxy(url, socketPath, signal)
    if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
      response.destroy()
      url = httpsUrl(new URL(response.headers.location, url).href)
      continue
    }
    if (response.statusCode !== 200 || Number(response.headers['content-length']) > limit) {
      response.destroy()
      throw new Error('download failed or exceeded its size limit')
    }
    let received = 0
    const bounded = new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length
        callback(received > limit ? new Error('download exceeded its size limit') : null, chunk)
      },
    })
    const handle = await open(file, 'wx', executable ? 0o755 : 0o644).catch(error => {
      response.destroy()
      throw error
    })
    try { await pipeline(response, bounded, handle.createWriteStream(), { signal }) }
    finally { await handle.close() }
    return received
  }
  throw new Error('too many download redirects')
}

export async function binary(root, path) {
  const location = await realpath(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!location || !within(root, location) || !(await inspect(location))?.isFile()) return
  await access(location, constants.X_OK)
  return location
}
