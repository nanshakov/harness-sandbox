import { constants } from 'node:fs'
import { lstat, open, readdir, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
export const jobId = new RegExp('^' + uuid + '$')
const statusName = new RegExp('^(' + uuid + ')\\.json$')
const journalName = new RegExp('^\\d{13}-(' + uuid + ')\\.json$')
const outputName = new RegExp('^(' + uuid + ')\\.(?:stdout|stderr)$')
const scopes = ['jobs', 'history', 'all']
const terminal = ['success', 'failed', 'timeout', 'cancelled', 'interrupted']
const dayMs = 86_400_000

function isoTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return NaN
  const date = Date.parse(value.slice(0, 10) + 'T00:00:00Z')
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0,10) !== value.slice(0,10)) return NaN
  return Date.parse(value)
}

export function parseCleanupArgs(scope, args) {
  if (!scopes.includes(scope)) throw new Error('Expected cleanup jobs, history or all')
  if (!Array.isArray(args)) throw new Error('Invalid cleanup options')
  const now = Date.now()
  let ageBound = now, before = now, id, apply = false
  const seen = new Set()
  for (let i = 0; i < args.length; i++) {
    const option = args[i]
    if (seen.has(option)) throw new Error('Duplicate cleanup option')
    seen.add(option)
    if (option === '--apply') apply = true
    else if (option === '--days') {
      const value = args[++i]
      if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error('Expected whole non-negative days')
      ageBound = now - Number(value) * dayMs
      if (ageBound < Date.parse('0000-01-01T00:00:00Z')) throw new Error('Day count is out of range')
    } else if (option === '--before') {
      before = isoTime(args[++i])
      if (!Number.isFinite(before) || before < Date.parse('0000-01-01T00:00:00Z')) {
        throw new Error('Expected an ISO timestamp with a time zone')
      }
    } else if (option === '--id') {
      const value = args[++i]
      if (typeof value !== 'string' || !jobId.test(value.toLowerCase())) throw new Error('Invalid job ID')
      id = value.toLowerCase()
    } else throw new Error('Unknown cleanup option')
  }
  return {scope, apply, before:new Date(Math.min(before, ageBound)).toISOString(), id}
}

async function stat(path) {
  try { return await lstat(path) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

function sameEntry(first, second) {
  return second && first.dev === second.dev && first.ino === second.ino
}

function sameFile(file, current) {
  return current?.isFile() && sameEntry(file, current) &&
    file.size === current.size && file.mtimeMs === current.mtimeMs && file.ctimeMs === current.ctimeMs
}

async function directory(path) {
  const info = await stat(path)
  if (!info) return
  if (!info.isDirectory()) throw new Error('Unsafe cleanup directory')
  // On Linux pin directories while reading and deleting their entries.
  const handle = process.platform === 'linux'
    ? await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    : undefined
  try {
    if (handle && !sameEntry(info, await handle.stat())) throw new Error('Cleanup directory changed')
    return {path, info, handle, entries:handle ? '/proc/self/fd/' + handle.fd : path}
  } catch (error) {
    await handle?.close()
    throw error
  }
}

async function inspect(dir, name, read = false) {
  const path = join(dir.entries,name)
  const info = await stat(path)
  if (!info) return
  if (!info.isFile()) throw new Error('Unsafe cleanup entry')
  if (!read) return {path, dir, info}
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!sameFile(info, await handle.stat())) throw new Error('Cleanup entry changed')
    return {path, dir, info, data:JSON.parse(await handle.readFile('utf8'))}
  } finally { await handle.close() }
}

export async function cleanup(folder, {scope, apply, before, id: selectedId}, {
  pending = new Map(), retries = new Map(), removing = new Set(),
} = {}) {
  const result = {scope, apply, before, records:0, jobs:0, history:0, bytes:0, files:0, skipped:0, errors:[]}
  const cutoff = isoTime(before)
  if (basename(folder) !== '.envtool' || !scopes.includes(scope) || typeof apply !== 'boolean' ||
      !Number.isFinite(cutoff) || (selectedId !== undefined && !jobId.test(selectedId))) throw new Error('Invalid cleanup request')
  const affected = new Map()
  const errors = new Map()
  let root, jobs

  function report(message) {
    errors.set(message,(errors.get(message) ?? 0) + 1)
  }
  function collect(name, pattern, key) {
    const id = name.match(pattern)?.[1]
    if (!id || (selectedId && id !== selectedId)) return
    if (!affected.has(id)) affected.set(id, {journals:[], outputs:[]})
    const row = affected.get(id)
    if (key === 'status') row.status = name
    else row[key].push(name)
  }
  async function remove(file) {
    if (apply) {
      if (!sameEntry(root.info, await stat(root.path)) ||
          !sameEntry(file.dir.info, await stat(file.dir.path)) ||
          !sameFile(file.info, await stat(file.path))) throw new Error('Cleanup entry changed')
      await unlink(file.path)
    }
    result.files++
    result.bytes += file.info.size
  }

  async function processRecord(id, names) {
    if (scope === 'jobs' && !names.status && !pending.has(id)) return
    if (pending.has(id)) return result.skipped++
    const previousFiles = result.files
    let history = false, removedJob = false
    try {
      const status = names.status && await inspect(jobs,names.status,true)
      const row = status?.data
      if (names.status) {
        if (row?.id !== id) throw new Error('Unknown job record')
        const finished = isoTime(row.finishedAt)
        if (!terminal.includes(row.state) || !Number.isFinite(finished) || finished > cutoff) return result.skipped++
      }
      const journals = []
      for (const name of names.journals) {
        const file = await inspect(root,name,true)
        if (!file) continue
        const row = file.data
        if (row?.id !== id || typeof row.box !== 'string' || typeof row.tool !== 'string' ||
            !Number.isFinite(isoTime(row.startedAt))) throw new Error('Unknown invocation record')
        journals.push(file)
      }
      if (!status) {
        // A foreground invocation publishes its final record after closing both streams.
        const [journal] = journals
        if (journals.length !== 1 || 'workerId' in journal.data || journal.data.incomplete ||
            !Number.isInteger(journal.data.exitCode) || journal.info.mtimeMs > cutoff) return result.skipped++
      } else if (journals.some(file => !jobId.test(file.data.workerId ?? ''))) {
        throw new Error('Unknown background invocation record')
      }
      const outputs = []
      for (const name of names.outputs) {
        const file = await inspect(root,name)
        if (file) outputs.push(file)
      }
      for (const file of [...outputs, ...journals]) {
        await remove(file)
        history = true
      }
      if (status && scope !== 'history') {
        if (apply) removing.add(id)
        try {
          await remove(status)
          if (apply) retries.delete(id)
          removedJob = true
        } finally { removing.delete(id) }
      }
    } catch {
      result.skipped++
      report('Could not clean record safely')
    } finally {
      if (result.files > previousFiles) result.records++
      if (removedJob) result.jobs++
      if (history) result.history++
    }
  }

  try {
    root = await directory(folder)
    if (!root) return result
    jobs = await directory(join(root.entries,'jobs'))
    for (const name of jobs ? await readdir(jobs.entries) : []) collect(name,statusName,'status')
    for (const name of await readdir(root.entries)) {
      collect(name,journalName,'journals')
      collect(name,outputName,'outputs')
    }
    for (const [id, names] of affected) await processRecord(id,names)
  } catch {
    report('Could not access cleanup directory safely')
  } finally {
    await jobs?.handle?.close()
    await root?.handle?.close()
    result.errors = [...errors].map(([message, count]) => count === 1 ? message : message + ' (' + count + ')')
  }
  return result
}
