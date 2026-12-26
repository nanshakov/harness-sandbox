import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdirSync, lstatSync, readdirSync, readFileSync, writeFileSync, renameSync, constants, createReadStream } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { basename } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { once } from 'node:events'
import { L } from './limits.mjs'
import { listen } from './relay.mjs'
import { request, boxes, limit, validArgs, seconds } from './rpc.mjs'
import { runLogged } from './joblog.mjs'
import { cleanup, jobId, parseCleanupArgs } from './cleanup.mjs'
import { validKey, validSession } from './space-paths.mjs'
import { draining } from './package-policy.mjs'

const socketPath = '/tmp/envtool-jobs.sock'
export const workspace = '/home/node/workspace/'
export const folder = workspace + '.envtool'
const dir = folder + '/jobs'
const active = s => ['queued','running','cancelling'].includes(s)
const now = () => new Date().toISOString()

export async function execute({box, tool, args, timeout, path, space, sessionId}, id, signal) {
  const job = {args, timeout, id, signal, size: 0, space, sessionId}
  if(space && (!validKey(space) || !(await request(box,'/tools')).spaces))throw Error('Rebuild worker to enable workspaces')
  try {
    if (path) {
      const resolved = await realpath(path)
      if (!resolved.startsWith(workspace)) throw new Error('Select a file inside ' + workspace)
      job.file = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const info = await job.file.stat()
      if (!info.isFile() || info.size > limit) throw new Error('Expected a regular file up to ' + L.uploadMiB + ' MiB')
      job.size = info.size
    }
    return await runLogged(folder, box, tool, job, path ? basename(path) : null)
  } finally { await job.file?.close() }
}

function readStatus(id) {
  if (!jobId.test(id)) throw new Error('Invalid job ID')
  const path = dir + '/' + id + '.json'
  if (!lstatSync(path).isFile()) return
  return JSON.parse(readFileSync(path, {encoding:'utf8', flag:constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK}))
}

function status(id) {
  if (!jobId.test(id)) throw new Error('Invalid job ID')
  try {
    const row = readStatus(id)
    if (row?.id === id) return row
  }
  catch {}
  throw new Error('Unknown background job')
}

function save(row) {
  const dest = dir + '/' + row.id + '.json'
  const tmp = dest + '.' + randomUUID()
  writeFileSync(tmp, JSON.stringify(row), {flag:'wx', mode:0o600})
  renameSync(tmp, dest)
}

export function startScheduler(inventories) {
  mkdirSync(folder, {recursive:true, mode:0o700})
  if (!lstatSync(folder).isDirectory()) throw new Error('Unsafe envtool directory')
  try { writeFileSync(folder + '/.gitignore', '*\n', {flag:'wx'}) }
  catch (e) { if (e.code !== 'EEXIST') throw e }
  mkdirSync(dir, {recursive:true, mode:0o700})
  if (!lstatSync(dir).isDirectory()) throw new Error('Unsafe envtool jobs directory')
  const pending = new Map(), retries = new Map(), removing = new Set()
  let cleanupQueue = Promise.resolve()
  const capacity = new Map(inventories.map(x => [x.box, x.browser ? 1 : L.parallelJobs]))
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json') || !jobId.test(name.slice(0,-5))) continue
    let row
    try { row = status(name.slice(0,-5)) } catch { continue }
    if (row.id === name.slice(0,-5) && active(row.state)) {
      save({...row, state:'interrupted', finishedAt:now(), exitCode:126})
    }
  }

  function finish(item, state, exitCode, error) {
    const {row, spec} = item
    pending.delete(row.id)
    retries.set(row.id, spec)
    if (retries.size > L.retryJobs) retries.delete(retries.keys().next().value)
    Object.assign(row, {state, exitCode, finishedAt:now(), error})
    save(row)
  }

  async function run(item) {
    const {row, spec, controller:{signal}} = item
    try {
      for (;;) {
        signal.throwIfAborted()
        try {
          const result = await execute(spec, row.id, signal)
          const state = result.timeout ? 'timeout' : result.exitCode ? 'failed' : 'success'
          return signal.aborted ? finish(item,'cancelled',130) : finish(item,state,result.exitCode,result.error)
        } catch (e) {
          // A worker rejects before execution with 429 when a foreground command owns its slot.
          if (e.statusCode !== 429) throw e
          await sleep(L.jobPollMs, undefined, {signal})
        }
      }
    } catch (e) {
      if (pending.has(row.id)) finish(item,signal.aborted ? 'cancelled' : 'failed',signal.aborted ? 130 : 126,signal.aborted ? undefined : e.message)
      else throw e
    } finally { queueMicrotask(pump) }
  }
  function pump() {
    try { schedule() } catch { console.error('Cannot schedule job. Check journal storage.') }
  }
  function schedule() {
    const free = new Map(capacity)
    for (const {row} of pending.values()) if (row.state !== 'queued') free.set(row.box,free.get(row.box)-1)
    for (const item of pending.values()) {
      const {row} = item
      if (row.state !== 'queued' || !free.get(row.box)) continue
      free.set(row.box, free.get(row.box)-1)
      const started = { ...row, state:'running', startedAt:now() }
      save(started)
      Object.assign(row, started)
      run(item).catch(() => console.error('Background job journal write failed'))
    }
  }
  async function dispatch({action,id,spec}) {
    if(action==='environment-state')return {pending:pending.size}
    if(action==='package-state' && boxes.includes(id)){
      return {box:id,pending:[...pending.values()].filter(item=>item.row.box===id).length}
    }
    if (action === 'cleanup') {
      const options = parseCleanupArgs(id,spec)
      const operation = cleanupQueue.then(() => cleanup(folder,options,{pending,retries,removing}))
      cleanupQueue = operation.catch(() => {})
      return operation
    }
    if (action === 'cancel') {
      const item = pending.get(id)
      if (!item) return status(id)
      if (item.row.state === 'queued') finish(item,'cancelled',130)
      else {
        item.row.state = 'cancelling'
        save(item.row)
        item.controller.abort()
      }
      return item.row
    }
    if (action === 'retry') {
      spec = retries.get(id)
      if (!spec || removing.has(id)) throw new Error('Retry requires a recent completed job from this Harness session')
    } else if (action !== 'submit') throw new Error('Invalid job action')
    const {box,tool,args,path,timeout,space,sessionId} = spec
    if(space!==undefined&&!validKey(space)||sessionId!==undefined&&!validSession(sessionId))throw Error('Invalid job context')
    if (!boxes.includes(box) || !validArgs(args) || (path !== undefined && typeof path !== 'string') ||
        (!path && args.includes('{file}')) || (timeout !== undefined && seconds(timeout) !== timeout)) throw new Error('Invalid job')
    if (!(await request(box,'/tools')).tools.includes(tool)) throw new Error('Unknown command')
    if (action === 'retry' && (retries.get(id) !== spec || removing.has(id))) {
      throw new Error('Retry requires a recent completed job from this Harness session')
    }
    if (draining('/tmp/.harness-environment-drain') || draining('/tmp/.harness-package-drain-'+box)) throw new Error('Worker is updating. Retry after Builder finishes.')
    if (pending.size >= L.queueJobs) throw new Error('Background queue full')
    const row = {id:randomUUID(),box,tool,space,sessionId,state:'queued',submittedAt:now(),exitCode:null,
      ...(action === 'retry' ? {retryOf:id} : {})}
    save(row)
    pending.set(row.id,{row,spec,controller:new AbortController()})
    pump()
    return row
  }
  const server = http.createServer(async (req,res) => {
    try {
      let raw = ''
      req.setEncoding('utf8')
      for await (const part of req) {
        raw += part
        if (raw.length > L.frameKiB * 1024) throw new Error('Job too large')
      }
      res.end(JSON.stringify(await dispatch(JSON.parse(raw))))
    } catch (e) { res.writeHead(400).end(JSON.stringify({error:e.message})) }
  })
  server.maxConnections = L.workerConnections
  listen(server,socketPath)
}

export function control(action, id, spec) {
  return new Promise((resolve,reject) => {
    const req = http.request({socketPath,method:'POST',agent:false}, async res => {
      try {
        let data = ''
        for await (const chunk of res) data += chunk
        const result = JSON.parse(data)
        if (result.error && res.statusCode !== 200) throw new Error(result.error)
        resolve(result)
      } catch (e) { reject(e) }
    })
    req.on('error',reject).end(JSON.stringify({action,id,spec}))
  })
}

export function listJobs(matches=()=>true) {
  const rows = []
  for (const name of readdirSync(dir)) {
    const id = name.slice(0,-5)
    if (!name.endsWith('.json') || !jobId.test(id)) continue
    try {
      const row = readStatus(id)
      if (row?.id === id && matches(row)) rows.push(row)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  rows.sort((a,b) => b.submittedAt.localeCompare(a.submittedAt))
  return [...rows.filter(r => active(r.state)), ...rows.filter(r => !active(r.state)).slice(0,L.historyRows)]
}

export async function monitor(id, wait, channel) {
  let offset = 0
  for (;;) {
    const row = status(id)
    if (channel) {
      const file = createReadStream(folder + '/' + id + '.' + channel, {
        start:offset, flags:constants.O_RDONLY | constants.O_NOFOLLOW,
      })
      try {
        for await (const chunk of file) {
          offset += chunk.length
          if (!process.stdout.write(chunk)) await once(process.stdout,'drain')
        }
      } catch (e) { if (e.code !== 'ENOENT') throw e }
    }
    if (!wait || !active(row.state)) return row
    await sleep(L.jobPollMs)
  }
}
