import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'

export const local = resolve(import.meta.dirname, '..', process.env.BOX_SNAPSHOT_STATE || '.local/snapshots')
const projects = join(local, 'projects')
const settings = join(local, 'settings.json')
export const projectPattern = /^[a-z0-9][a-z0-9-]{0,31}$/
export const composeName = project => project === 'default' ? 'harness-sandbox' : 'harness-sandbox-' + project
export const volumeKey = target => target === 'harness' ? 'node-home' : target + '-work'
export const journalFor = project => join(local, project + '.paused.json')
export function read(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) }
  catch (e) { if (e.code === 'ENOENT' && fallback !== undefined) return fallback; throw e }
}
export function write(file, value) {
  mkdirSync(dirname(file), {recursive:true, mode:0o700})
  const tmp = file + '.' + randomUUID() + '.tmp'
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', {mode:0o600, flag:'wx', flush:true})
  renameSync(tmp, file)
}
export const storagePath = () => read(settings, {}).path || null
export const savePath = path => write(settings, {path})
export function contains(parent, child) {
  const part = relative(parent, child)
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep)
}
export function assertPrivate(source, path = storagePath()) {
  if (contains(source, local) || contains(local, source) ||
      (path && (contains(source, path) || contains(path, source)))) {
    throw Error('Хранилище и служебные данные снапшотов должны быть вне подключённых папок Harness')
  }
}
export function checkMounts(config, path) {
  const data = read(config, {})
  for (const project of Object.values(data)) {
    for (const {source} of project.harness ?? []) {
      assertPrivate(existsSync(source) ? realpathSync.native(source) : resolve(source), path)
    }
  }
}

function stateFile(project) {
  if (!projectPattern.test(project)) throw Error('Некорректный проект')
  return join(projects, 'project-' + project + '.json')
}
export const localProjects = () => existsSync(projects) ? readdirSync(projects)
  .flatMap(file => /^project-([a-z0-9-]+)\.json$/.exec(file)?.slice(1) ?? []).filter(p => projectPattern.test(p)) : []
export function state(project) {
  const data = read(stateFile(project), {})
  return {volumes:{}, images:{}, heads:{}, policy:{keep:0, days:0, hours:0, auto:false}, ...data}
}
export const saveState = (project, data) => write(stateFile(project), data)
export function applyVolumes(graph, project) {
  const active = state(project)
  for (const [target, name] of Object.entries(active.volumes)) {
    const key = volumeKey(target)
    if (target !== 'harness' && !Object.hasOwn(graph.volumes, key)) continue
    if (!name.startsWith(composeName(project) + '_') || !/^[a-z0-9_-]+$/.test(name)) throw Error('Недопустимый том ' + target)
    graph.volumes[key] = {external:true, name}
  }
  for (const [service, image] of Object.entries(active.images)) {
    if(process.env.BOX_MULTIUSER){
      const record=active.packageBuilder?.[service]
      if(![record?.current,record?.previous].some(r=>r?.image===image&&image.startsWith('localhost/harness-packages/'+project+'/')))throw Error('Неизвестный проектный образ')
    }
    if (Object.hasOwn(graph.services, service)) Object.assign(graph.services[service], {image, pull_policy:'never'})
  }
  return graph
}

// CLI and panel processes share the lock. Never reclaim a lock from a live PID.
export async function locked(operation) {
  mkdirSync(local, {recursive:true, mode:0o700})
  const file = join(local, 'operation.lock')
  const claim = () => writeFileSync(file, String(process.pid), {flag:'wx', mode:0o600})
  try { claim() } catch (e) {
    if (e.code !== 'EEXIST') throw e
    const pid = Number(readFileSync(file,'utf8'))
    let alive = true
    if (pid > 0) try { process.kill(pid, 0) } catch (err) { alive = err.code !== 'ESRCH' }
    if (alive) throw Error('Дождитесь завершения операции со снапшотами или службами')
    unlinkSync(file)
    claim()
  }
  try { return await operation() } finally { unlinkSync(file) }
}
