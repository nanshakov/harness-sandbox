import { L } from './limits.mjs'
import http from 'node:http'

export const boxes = (process.env.TOOL_BOXES || '').split(',').filter(Boolean)
export const limit = L.uploadMiB * 1024 * 1024
export const validArgs = args => Array.isArray(args) && args.length <= L.argCount &&
  args.every(a => typeof a === 'string' && !a.includes('\0')) &&
  Buffer.byteLength(JSON.stringify(args)) <= L.argKiB * 1024

export function seconds(value) {
  if (!/^\d+$/.test(String(value)) || Number(value) > 2147483) {
    throw new Error('Timeout must be 0 (unlimited) or 1–2147483 seconds')
  }
  return Number(value)
}

async function readReply(peer, res, onRecord) {
  const stream = res.headers['content-type'] === 'application/x-ndjson'
  let buffer = ''
  res.setEncoding('utf8')
  for await (const chunk of res) {
    buffer += chunk
    if (stream) {
      let index
      while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        await onRecord(JSON.parse(line))
      }
    }
    if (buffer.length > L.frameKiB * 1024) throw new Error('Invalid worker frame')
  }
  if (stream) {
    if (buffer || !res.complete) throw new Error('Interrupted output')
    return
  }
  const value = JSON.parse(buffer)
  if (res.statusCode !== 200 || value.box !== peer) throw Object.assign(new Error(value.error || 'wrong worker'), {statusCode:res.statusCode})
  return value
}

export function request(peer, path, job, onRecord) {
  if (!boxes.includes(peer)) throw new Error('Unknown environment. See envtool boxes')
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: '/links/tools/' + peer + '/rpc.sock', path, method: job ? 'POST' : 'GET',
      agent: false, signal: job?.signal, timeout: job ? 0 : L.catalogSeconds * 1000,
      headers: job ? {
        'content-length': job.size,
        'x-envtool-file': job.file ? '1' : '0',
        ...(job.space ? {'x-envtool-space': job.space} : {}),
        'x-envtool-argv': Buffer.from(JSON.stringify(job.args)).toString('base64url'),
        ...(job.timeout !== undefined ? { 'x-envtool-timeout': job.timeout } : {}),
      } : {},
    }, res => { resolve(readReply(peer, res, onRecord)) })
    req.on('timeout', () => req.destroy(new Error('worker timeout')))
    req.on('error', reject)
    if (job?.size) {
      const stream = job.file.createReadStream({ end: job.size - 1, autoClose: false })
      stream.on('error', err => req.destroy(err)).pipe(req)
      req.on('close', () => stream.destroy())
    } else req.end()
  })
}
