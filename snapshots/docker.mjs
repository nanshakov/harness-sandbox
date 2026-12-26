import { fork, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, open, readFile, rename, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { readLimits } from '../runtime/limits.mjs'
import { archiveVolume } from './docker-archive.mjs'
import { assertImageArchive } from './docker-images.mjs'

const projectLabel = 'com.docker.compose.project'
const serviceLabel = 'com.docker.compose.service'
const volumeLabel = 'com.docker.compose.volume'
const operationLabel = 'io.harness-sandbox.snapshot.operation'
const helperImage = 'node:24-trixie-slim'
const idPattern = /^[a-f0-9]{64}$/
const imagePattern = /^sha256:[a-f0-9]{64}$/
const targetPattern = /^[a-z][a-z0-9-]{0,30}$/
const tokenPattern = /^[a-f0-9-]{36}$/
const helperPrefix = 'harness-snapshot-'
const inspectFormat = `[{{json .Id}},{{json .Image}},{{json .Name}},{{json (index .Config.Labels "${projectLabel}")}},{{json (index .Config.Labels "${serviceLabel}")}},{{json .State}},{{json .Mounts}}]`

function projectName(project) {
  if (typeof project !== 'string' || !/^harness-sandbox(?:-[a-z0-9][a-z0-9-]{0,31})?$/.test(project)) {
    throw new Error('Некорректное имя проекта Docker')
  }
  return project
}

function volumeEntries(project, volumes) {
  projectName(project)
  const entries = Object.entries(volumes)
  if (!entries.length || entries.some(([target, volume]) => !targetPattern.test(target) ||
      target === 'gateway' || typeof volume !== 'string' ||
      !new RegExp('^' + project + '_(?:snap-[a-f0-9-]{36}-)?' + composeVolume(target) + '$').test(volume)) ||
      new Set(entries.map(([, volume]) => volume)).size !== entries.length) {
    throw new Error('Некорректный список томов проекта Docker')
  }
  return entries
}

function docker(args, { input, output, signal, limits = readLimits() } = {}) {
  signal?.throwIfAborted()
  const child = spawn('docker', args, {
    stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  const cancel = () => child.kill()
  signal?.addEventListener('abort', cancel, { once: true })
  const stderr = []
  const stdout = []
  let errors = 0
  let size = 0
  child.stderr.on('data', bytes => {
    if (errors < limits.panelLogKiB * 1024) stderr.push(bytes)
    errors += bytes.length
  })
  if (!output) child.stdout.on('data', bytes => {
    size += bytes.length
    if (size <= 8 * limits.frameKiB * 1024) stdout.push(bytes)
    else child.kill()
  })
  const complete = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, terminatingSignal) => {
      if (signal?.aborted) return reject(signal.reason)
      if (code !== 0) {
        const detail = Buffer.concat(stderr).toString().trim()
        return reject(new Error('Docker ' + args[0] + ' ' + args[1] + ' · ' + (detail || terminatingSignal || code)))
      }
      resolve(Buffer.concat(stdout).toString().trim())
    })
  })
  const streams = [complete]
  if (input) streams.push(pipeline(input, child.stdin).catch(error => { child.kill(); throw error }))
  if (output) streams.push(pipeline(child.stdout, output).catch(error => { child.kill(); throw error }))
  return Promise.allSettled(streams).then(results => {
    signal?.removeEventListener('abort', cancel)
    // Surface a file write failure and Docker's diagnostics before an EPIPE
    // caused by the failed command closing stdin.
    const failure = results.find(result => result.status === 'rejected' && result.reason?.code !== 'EPIPE') ??
      results.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
    return results[0].value
  })
}

function control(args, signal) {
  const limits = readLimits()
  const timeout = AbortSignal.timeout(limits.dockerInfoSeconds * 1000)
  return docker(args, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, limits })
}

const lines = output => output.split(/\r?\n/).filter(Boolean)

function containers({ project, volume, all = true }, signal) {
  return control(['container', 'ls', '-q', '--no-trunc', ...(all ? ['-a'] : []), '--filter',
    project ? 'label=' + projectLabel + '=' + project : 'volume=' + volume], signal).then(lines)
}

async function inspectContainers(ids, signal) {
  if (ids.length === 0) return []
  const output = await control(['container', 'inspect', '--format', inspectFormat, ...ids], signal)
  return lines(output).map(line => {
    const [id, image, name, project, service, state, mounts] = JSON.parse(line)
    return { id, image, name, project, service, state, mounts }
  })
}

async function inspectContainer(id, signal) {
  try { return (await inspectContainers([id], signal))[0] }
  catch (error) {
    if (/no such (?:container|object)/i.test(error.message)) return
    throw error
  }
}

function live(state) {
  return state.Running || state.Paused || state.Restarting
}

export async function assertStopped(project) {
  const ids = await containers({ project: projectName(project) })
  if ((await inspectContainers(ids)).some(row => live(row.state))) {
    throw new Error('Остановите контейнеры проекта ' + project + ' перед восстановлением')
  }
}

export async function assertNew(project) {
  projectName(project)
  const [ids, labeled, named] = await Promise.all([
    containers({ project }),
    control(['volume', 'ls', '-q', '--filter', 'label=' + projectLabel + '=' + project]),
    control(['volume', 'ls', '-q', '--filter', 'name=^' + project + '_']),
  ])
  if (ids.length || labeled || named) throw new Error('Контейнеры или тома проекта ' + project + ' уже существуют')
}

async function writers(project, entries, signal) {
  const results = await Promise.all(entries.map(([, volume]) => containers({ volume, all: false }, signal)))
  const names = new Set(entries.map(([, volume]) => volume))
  const rows = await inspectContainers([...new Set(results.flat())], signal)
  return rows.filter(row => live(row.state) && row.mounts.some(mount => mount.Type === 'volume' && mount.RW && names.has(mount.Name)))
    .map(row => {
      if (row.project !== project) throw new Error('К выбранному тому подключён посторонний контейнер ' + row.name)
      if (row.state.Restarting) throw new Error('Контейнер перезапускается · ' + row.name)
      return row
    })
}

async function inspectVolume(volume, signal) {
  try {
    return JSON.parse(await control(['volume', 'inspect', '--format', '{{json .}}', volume], signal))
  } catch (error) {
    if (/no such (?:resource|volume)|volume .* not found/i.test(error.message)) return
    throw error
  }
}

async function localVolume(volume, signal) {
  const info = await inspectVolume(volume, signal)
  if (!info) throw new Error('Том Docker отсутствует · ' + volume)
  if (info.Name !== volume || info.Driver !== 'local' || Object.keys(info.Options ?? {}).length) {
    throw new Error('Нужен локальный именованный том без внешнего подключения · ' + volume)
  }
  return info
}

async function localHelper() {
  try {
    const id = await control(['image', 'inspect', '--format', '{{.Id}}', helperImage])
    if (imagePattern.test(id)) return id
  } catch (error) {
    if (!/no such (?:image|object)/i.test(error.message)) throw error
  }
  throw new Error('Для доступа к томам нужен локальный образ ' + helperImage)
}

// File access uses the same restrictions as snapshot capture. Never let
// docker run implicitly create a missing project volume on first access.
export async function fileVolume(project, target, volume, signal) {
  volumeEntries(project, {[target]:volume})
  const info = await localVolume(volume, signal)
  if (info.Labels?.[projectLabel] !== project) throw Error('Том принадлежит другому проекту')
  return localHelper()
}

const engine = () => control(['info', '--format', '{{.ID}}'])

async function readJournal(journal, project) {
  let state
  try {
    if (!(await lstat(journal)).isFile()) throw new Error('Некорректный журнал Docker pause')
    state = JSON.parse(await readFile(journal, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  if (state.project !== project || typeof state.engine !== 'string' || !state.engine ||
      !tokenPattern.test(state.token) || !Array.isArray(state.pauses) ||
      !state.pauses.every(row => idPattern.test(row.id) && typeof row.startedAt === 'string' &&
        (row.pending === undefined || typeof row.pending === 'boolean')) ||
      !Array.isArray(state.helpers) || !state.helpers.every(name => name.startsWith(helperPrefix) && tokenPattern.test(name.slice(helperPrefix.length)))) {
    throw new Error('Некорректный журнал Docker pause')
  }
  return state
}

async function saveJournal(journal, state, create = false) {
  const path = journal + '.' + randomUUID()
  const handle = await open(path, 'wx', 0o600)
  try {
    try { await handle.writeFile(JSON.stringify(state)); await handle.sync() }
    finally { await handle.close() }
    if (create) await link(path, journal)
    else await rename(path, journal)
  } finally { await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error }) }
}

async function resume(state, log) {
  const results = await Promise.allSettled(state.pauses.slice().reverse().map(async pause => {
    let row = await inspectContainer(pause.id)
    // Docker may have accepted the pause request just before an interrupted
    // CLI lost its response. Give its pending transition a chance to settle.
    if (pause.pending && row?.project === state.project && row.state.StartedAt === pause.startedAt && !row.state.Paused) {
      await sleep(readLimits().jobPollMs)
      row = await inspectContainer(pause.id)
    }
    if (row?.project !== state.project || !row.state.Paused || row.state.StartedAt !== pause.startedAt) return
    try { await control(['container', 'unpause', pause.id]) }
    catch (error) {
      const current = await inspectContainer(pause.id)
      if (current?.state.Paused && current.state.StartedAt === pause.startedAt) throw error
    }
    log?.('Docker unpause · ' + row.name)
  }))
  const errors = results.filter(result => result.status === 'rejected').map(result => result.reason)
  if (errors.length) throw new AggregateError(errors, 'Не удалось снять паузу Docker · ' + errors.map(error => error.message).join(' · '))
}

async function removeHelpers(state) {
  const results = await Promise.allSettled(state.helpers.map(async name => {
    let token
    try { token = await control(['container', 'inspect', '--format', `{{index .Config.Labels "${operationLabel}"}}`, name]) }
    catch (error) {
      if (/no such (?:container|object)/i.test(error.message)) return
      throw error
    }
    if (token === state.token) {
      try { await control(['container', 'rm', '-f', name]) }
      catch (error) { if (!/no such (?:container|object)/i.test(error.message)) throw error }
    }
  }))
  const errors = results.filter(result => result.status === 'rejected').map(result => result.reason)
  if (errors.length) throw new AggregateError(errors, 'Не удалось убрать вспомогательные контейнеры · ' + errors.map(error => error.message).join(' · '))
}

export async function recover({ project, journal, log, token }) {
  projectName(project)
  if (!isAbsolute(journal)) throw new Error('Нужен абсолютный путь к журналу Docker pause')
  const state = await readJournal(journal, project)
  if (!state || (token && state.token !== token)) return
  if (state.engine !== await engine()) throw new Error('Журнал Docker pause создан в другом Docker Engine')
  await resume(state, log)
  // A later manual recovery must not undo a new pause set by the user
  // after the watchdog resumed an interrupted capture.
  if (state.pauses.length && (await readJournal(journal,project))?.token === state.token) {
    await saveJournal(journal,{...state,pauses:[]})
  }
  await removeHelpers(state)
  // The watchdog leaves the journal for recovery under the project lock.
  if (!token) await unlink(journal).catch(error => { if (error.code !== 'ENOENT') throw error })
}

async function startWatchdog(project, journal, token) {
  const child = fork(fileURLToPath(new URL('./docker-watch.mjs', import.meta.url)), [project, journal, token], {
    detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
  })
  await new Promise((resolve, reject) => {
    child.once('message', resolve)
    child.once('error', reject)
    child.once('exit', code => reject(new Error('Не запустилось восстановление Docker pause · ' + code)))
  })
  child.unref()
  child.channel?.unref()
  return child
}

async function pauseWriters(project, entries, journal, state, log, signal) {
  for (const candidate of await writers(project, entries, signal)) {
    signal.throwIfAborted()
    const row = await inspectContainer(candidate.id, signal)
    if (!row?.state.Running || row.state.Paused || row.project !== project) continue
    const pause = { id: row.id, startedAt: row.state.StartedAt, pending: true }
    state.pauses.push(pause)
    await saveJournal(journal, state)
    try { await control(['container', 'pause', row.id], signal) }
    catch (error) {
      if (/already paused/i.test(error.message)) {
        state.pauses.pop()
        await saveJournal(journal, state)
      }
      throw error
    }
    pause.pending = false
    await saveJournal(journal, state)
    log?.('Docker pause · ' + row.name)
  }
}

async function assertFrozen(project, entries, signal) {
  if ((await writers(project, entries, signal)).some(row => !row.state.Paused)) {
    throw new Error('К выбранным томам подключился работающий контейнер')
  }
}

function helperArgs({ name, token, volume, helper, writable, pids, measure }) {
  return ['container', 'run', '--rm', '--name', name, '--label', operationLabel + '=' + token,
    '--pull=never', '--network=none', '--read-only', '--user=0:0', '--cap-drop=ALL',
    '--cap-add=DAC_OVERRIDE', ...(writable ? ['--cap-add=CHOWN', '--cap-add=FOWNER', '--cap-add=FSETID'] : []),
    '--security-opt=no-new-privileges', '--pids-limit=' + pids,
    '--mount', 'type=volume,source=' + volume + ',target=/snapshot,volume-nocopy' + (writable ? '' : ',readonly'),
    ...(writable ? ['-i', '--entrypoint=/usr/bin/tar'] : [measure ? '--entrypoint=/usr/bin/du' : '--entrypoint=/usr/local/bin/node']), helper]
}

// This optional estimate is deliberately separate from capture. The volume is
// live and read-only; nothing is frozen while walking its directory tree.
export async function estimate({project,volumes,options}) {
  const entries = volumeEntries(project,volumes)
  const helper = await localHelper()
  const limits = readLimits()
  const signal = AbortSignal.timeout(limits.composeSeconds * 1000)
  const state = {token:randomUUID(),helpers:[]}
  let bytes = 0
  try {
    for (const [,volume] of entries) {
      await localVolume(volume,signal)
      const name = helperPrefix + randomUUID()
      state.helpers.push(name)
      const args = helperArgs({name, token:state.token, volume, helper, pids:limits.pids, measure:true})
      const result = await docker([...args,'-sb','/snapshot'],{signal})
      bytes += Number.parseInt(result,10)
    }
    if (options.images) {
      const images = await captureImages(project,entries,options.full)
      for (const id of new Set(Object.values(images))) {
        bytes += Number(await control(['image','inspect','--format','{{.Size}}',id],signal))
      }
    }
    if (!Number.isSafeInteger(bytes)) throw Error('Не удалось оценить объём томов')
    return bytes
  } catch (e) { await removeHelpers(state); throw e }
}

function composeService(target) { return target === 'harness' ? 'harness' : target + '-tools' }
function composeVolume(target) { return target === 'harness' ? 'node-home' : target + '-work' }

async function captureImages(project, entries, full) {
  const rows = await inspectContainers(await containers({ project }))
  const services = [...entries.map(([target]) => composeService(target)), ...(full ? ['gateway'] : [])]
  const images = {}
  for (const service of services) {
    const ids = new Set(rows.filter(row => row.project === project && row.service === service).map(row => row.image))
    if (!ids.size) {
      // Compose uses this name for the locally built image, even if its
      // containers have already been removed.
      const id = await control(['image', 'inspect', '--format', '{{.Id}}', project + '-' + service])
      if (imagePattern.test(id)) ids.add(id)
    }
    const [id] = ids
    if (ids.size !== 1 || !imagePattern.test(id)) throw new Error('Не удалось однозначно определить образ · ' + service)
    images[service] = id
  }
  return images
}

async function directory(dir) {
  if (!isAbsolute(dir) || !(await lstat(dir)).isDirectory()) throw new Error('Некорректная папка снимка')
}

async function writeArchive(path, args, signal) {
  const file = await open(path, 'wx', 0o600)
  const output = file.createWriteStream({ autoClose: false })
  try {
    await docker(args, { output, signal })
    await file.sync()
  } finally {
    output.destroy()
    await file.close()
  }
}

export async function capture({ project, volumes, dir, options = {}, log, journal = join(dir, '.paused.json') }) {
  const entries = volumeEntries(project, volumes)
  const limits = readLimits()
  await directory(dir)
  if (!isAbsolute(journal)) throw new Error('Нужен абсолютный путь к журналу Docker pause')
  const [helper, engineId] = await Promise.all([localHelper(), engine(), ...entries.map(([, volume]) => localVolume(volume))])
  const images = options.images ? await captureImages(project, entries, options.full) : {}
  const state = { project, engine: engineId, token: randomUUID(), pauses: [], helpers: entries.map(() => helperPrefix + randomUUID()) }
  await saveJournal(journal, state, true)
  let watchdog
  let operationError
  try {
    watchdog = await startWatchdog(project, journal, state.token)
    const timeout = AbortSignal.timeout(limits.snapshotPauseSeconds * 1000)
    await pauseWriters(project, entries, journal, state, log, timeout)
    await assertFrozen(project, entries, timeout)
    const cancel = new AbortController()
    const signal = AbortSignal.any([timeout, cancel.signal])
    const flags = JSON.stringify({ chats: !!options.chats, history: !!options.history, cache: !!options.cache,
      recordBytes: Math.max(limits.frameKiB, 12 * limits.previewKiB + 64) * 1024 })
    const results = await Promise.allSettled(entries.map(async ([target, volume], index) => {
      try {
        await localVolume(volume, signal)
        log?.('Сохраняю том · ' + target)
        const args = helperArgs({ name: state.helpers[index], token: state.token, volume, helper, pids: limits.pids })
        await writeArchive(join(dir, target + '.tar.gz'), [...args, '-e', '(' + archiveVolume.toString() + ')()', target, flags], signal)
      } catch (error) { cancel.abort(error); throw error }
    }))
    const failure = results.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
    await assertFrozen(project, entries, timeout)
  } catch (error) { operationError = error }
  finally {
    try { await recover({ project, journal, log }) }
    catch (error) {
      throw operationError ? new AggregateError([operationError, error], operationError.message + ' · ' + error.message) : error
    } finally { if (watchdog?.connected) watchdog.disconnect() }
  }
  if (operationError) {
    if (operationError.name === 'TimeoutError') throw new Error('Истёк лимит времени снимка Docker', { cause: operationError })
    throw operationError
  }

  if (options.images) {
    log?.('Сохраняю образы Docker')
    await writeArchive(join(dir, 'images.tar'), ['image', 'save', ...new Set(Object.values(images))])
  }
  return { images }
}

async function openArchive(dir, filename) {
  const path = join(dir, filename)
  const expected = await lstat(path)
  if (!expected.isFile()) throw new Error('Ожидался файл архива · ' + filename)
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const actual = await file.stat()
    if (actual.isFile() && actual.dev === expected.dev && actual.ino === expected.ino) return file
    throw new Error('Ожидался файл архива · ' + filename)
  } catch (error) {
    await file.close()
    throw error
  }
}

async function readArchive(file, args, signal) {
  const input = file.createReadStream({ start: 0, autoClose: false })
  try { return await docker(args, { input, signal }) }
  finally { input.destroy() }
}

async function createVolume(project, target, volume, token) {
  await control(['volume', 'create', '--driver', 'local', '--label', projectLabel + '=' + project,
    '--label', volumeLabel + '=' + composeVolume(target), '--label', operationLabel + '=' + token, volume])
  const info = await localVolume(volume)
  if (info.Labels?.[operationLabel] !== token) throw new Error('Том уже существует · ' + volume)
}

function imageIds(images, entries, options) {
  const allowed = new Set([...entries.map(([target]) => composeService(target)), ...(options.full ? ['gateway'] : [])])
  if (Object.entries(images).some(([service, id]) => !allowed.has(service) || typeof id !== 'string' || !imagePattern.test(id))) {
    throw new Error('Некорректный список образов в снимке')
  }
  return [...new Set(Object.values(images))]
}

export async function unpack({ project, volumes, dir, options = {}, images = {}, log }) {
  const entries = volumeEntries(project, volumes)
  const limits = readLimits()
  await directory(dir)
  await assertStopped(project)
  const existing = await Promise.all(entries.map(([, volume]) => inspectVolume(volume)))
  if (existing.some(Boolean)) throw new Error('Для восстановления нужны новые тома Docker')
  const helper = await localHelper()
  const ids = imageIds(images, entries, options)
  const state = { token: randomUUID(), helpers: entries.map(() => helperPrefix + randomUUID()) }
  const files = []
  let imageFile
  try {
    for (const [target] of entries) files.push(await openArchive(dir, target + '.tar.gz'))
    if (ids.length) {
      imageFile = await openArchive(dir, 'images.tar')
      await assertImageArchive(imageFile, ids)
    }
    for (const [target, volume] of entries) {
      await createVolume(project, target, volume, state.token)
    }
    const cancel = new AbortController()
    const results = await Promise.allSettled(entries.map(async ([target, volume], index) => {
      try {
        const info = await localVolume(volume, cancel.signal)
        if (info.Labels?.[operationLabel] !== state.token || (await containers({ volume }, cancel.signal)).length) {
          throw new Error('Том занят другим контейнером · ' + volume)
        }
        log?.('Восстанавливаю том · ' + target)
        const args = helperArgs({ name: state.helpers[index], token: state.token, volume, helper, writable: true, pids: limits.pids })
        await readArchive(files[index], [...args, '--extract', '--gzip', '--file=-', '--directory=/snapshot', '--numeric-owner',
          '--same-owner', '--same-permissions', '--delay-directory-restore'], cancel.signal)
      } catch (error) { cancel.abort(error); throw error }
    }))
    const failure = results.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
    if (imageFile) {
      log?.('Загружаю образы Docker без тегов')
      await readArchive(imageFile, ['image', 'load', '--quiet'])
      const loaded = lines(await control(['image', 'inspect', '--format', '{{.Id}}', ...ids]))
      if (ids.some(id => !loaded.includes(id))) throw new Error('В Docker отсутствует один из образов снимка')
    }
    await assertStopped(project)
    return { images }
  } catch (error) {
    // An interrupted extract only touched newly created volumes. Keep them
    // if anything else started using them, preserving both versions.
    const cleanup = []
    try { await removeHelpers(state) }
    catch (failure) { cleanup.push(failure) }
    const removed = await Promise.allSettled(entries.map(async ([, volume]) => {
      const info = await inspectVolume(volume)
      if (info?.Labels?.[operationLabel] === state.token) await control(['volume', 'rm', volume])
    }))
    cleanup.push(...removed.filter(result => result.status === 'rejected').map(result => result.reason))
    if (cleanup.length) throw new AggregateError([error, ...cleanup], [error, ...cleanup].map(failure => failure.message).join(' · '))
    throw error
  } finally {
    for (const file of [...files, ...(imageFile ? [imageFile] : [])]) await file.close()
  }
}
