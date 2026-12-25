import { constants, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync,
  statfsSync, unlinkSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readLimits } from '../runtime/limits.mjs'
import { configPath } from '../workspace.mjs'
import { checkMounts, contains, local, projectPattern, read, savePath, storagePath, write } from './state.mjs'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const target = /^[a-z][a-z0-9-]{0,30}$/
const folder = 'harness-snapshots-v1'
const marker = 'manifest.json'
export function ensure(ok, text) { if (!ok) throw Error(text) }
function plain(path, directory = false) {
  const stat = lstatSync(path)
  ensure(directory ? stat.isDirectory() : stat.isFile(), 'Ожидался обычный файл или каталог · ' + path)
  return stat
}
function destination(path) {
  ensure(path && isAbsolute(path), 'Укажите абсолютный путь на компьютере')
  const dir = resolve(path)
  ensure(dir !== parse(dir).root, 'Используйте отдельную папку, не корень диска')
  let base = dir
  while (!existsSync(base)) {
    ensure(base !== dirname(base), 'Диск недоступен')
    base = dirname(base)
  }
  const canonical = resolve(realpathSync.native(base), relative(base,dir))
  ensure(!contains(local, canonical) && !contains(canonical, local), 'Выберите папку вне служебных данных панели')
  checkMounts(configPath, canonical)
  return canonical
}
export function configure(path) {
  const dir = destination(path)
  mkdirSync(dir, {recursive:true, mode:0o700})
  const root = join(dir, folder)
  mkdirSync(root, {recursive:true, mode:0o700})
  plain(root,true)
  const probe = join(root, '.probe-' + randomUUID())
  mkdirSync(probe)
  rmdirSync(probe)
  savePath(dir)
  return dir
}
export function repository() {
  const path = storagePath()
  ensure(path, 'Сначала выберите папку хранения снапшотов')
  const root = join(path, folder)
  ensure(existsSync(root), 'Хранилище недоступно · ' + path)
  plain(root, true)
  checkMounts(configPath, realpathSync.native(path))
  return root
}
export function freeBytes(root) {
  const fs = statfsSync(root)
  return fs.bavail * fs.bsize
}
export function reserve(root) {
  const mib = readLimits().snapshotReserveMiB
  ensure(freeBytes(root) >= mib * 1024 ** 2, 'В хранилище осталось меньше ' + mib + ' МиБ')
}

export function manifest(dir) {
  plain(dir,true)
  const file = join(dir, marker)
  ensure(plain(file).size <= readLimits().frameKiB * 1024, 'Слишком большой манифест')
  const m = read(file)
  ensure(m?.version === 1 && uuid.test(m.id) && projectPattern.test(m.project) &&
    typeof m.name === 'string' && m.name.trim() && typeof m.note === 'string' &&
    typeof m.created === 'string' && Number.isFinite(Date.parse(m.created)) &&
    (m.parent === null || uuid.test(m.parent)) && m.parent !== m.id &&
    Number.isSafeInteger(m.bytes) && m.bytes >= 0 && typeof m.protected === 'boolean' &&
    Array.isArray(m.targets) && m.targets.length && m.targets.every(t => typeof t === 'string' && target.test(t)) &&
    new Set(m.targets).size === m.targets.length && (m.scope === 'all' || m.scope === m.targets.toSorted().join(',')) &&
    ['chats','history','cache','images','full'].every(k => typeof m.options?.[k] === 'boolean') &&
    m.options.full === (m.scope === 'all') &&
    m.images && Object.entries(m.images).every(([service,id]) =>
      ['gateway',...m.targets.map(serviceFor)].includes(service) && typeof id === 'string' && /^sha256:[a-f0-9]{64}$/.test(id)),
    'Неверный манифест снапшота · ' + dir)
  return m
}
export const serviceFor = t => t === 'harness' ? t : t + '-tools'
export function summary(m) {
  const {id,project,created,name,note,targets,scope,parent,bytes,protected:pin,options} = m
  return {id,project,created,name,note,targets,scope,parent,bytes,protected:pin,options}
}
export function inventory(root) {
  const items = []
  for (const id of readdirSync(root)) {
    if (!uuid.test(id)) continue
    const m = manifest(join(root,id))
    ensure(m.id === id, 'Некорректная запись каталога · ' + id)
    items.push(summary(m))
  }
  return items.sort((a,b) => b.created.localeCompare(a.created))
}
export function lookup(root, project, id) {
  ensure(uuid.test(id), 'Неверный идентификатор снапшота')
  const item = manifest(join(root,id))
  ensure(item.project === project && item.id === id, 'Снапшот другого проекта')
  return item
}
function files(m) {
  return [...m.targets.map(t => t + '.tar.gz'), ...(m.options.images ? ['images.tar'] : [])]
}
export const payloadBytes = (dir,m) => files(m).reduce((n,f) => n + plain(join(dir,f)).size, 0)
export const saveManifest = (dir, m) => write(join(dir,marker),m)
export function staging(root) {
  const dir = join(root, '.writing-' + randomUUID())
  mkdirSync(dir, {mode:0o700})
  return dir
}
// Only remove our own archive files. Never recursively delete a user-provided directory.
export function discard(dir, m) {
  for (const name of [...files(m),marker]) {
    const file = join(dir,name)
    try { unlinkSync(file) } catch (e) { if (e.code !== 'ENOENT') throw e }
  }
  rmdirSync(dir)
}
export function erase(root, m) {
  ensure(!m.protected,'Сначала снимите защиту со снапшота')
  const tomb = join(root,'.deleting-' + m.id)
  renameSync(join(root,m.id),tomb)
  discard(tomb,m)
}
export function candidates(items, heads, {keep,days}, now=Date.now()) {
  const seen = new Map()
  return items.filter(m => {
    const n = (seen.get(m.scope) || 0) + 1
    seen.set(m.scope,n)
    return !m.protected && heads[m.scope] !== m.id &&
      ((keep > 0 && n > keep) || (days > 0 && Date.parse(m.created) < now - days * 86400000))
  })
}
async function transfer(src, dest, item) {
  for (const f of files(item)) {
    const from = join(src, f)
    plain(from)
    await copyFile(from, join(dest, f), constants.COPYFILE_EXCL)
  }
  saveManifest(dest,item)
}
export async function exportItem(root, m, path) {
  const dest = destination(path)
  ensure(!contains(root,dest),'Выберите новую папку вне каталога снапшотов')
  mkdirSync(dest,{mode:0o700})
  await transfer(join(root,m.id),dest,m)
  return dest
}
export async function importItem(root, project, path) {
  ensure(path && isAbsolute(path),'Укажите папку экспорта')
  reserve(root)
  const source = manifest(path)
  const m = {...source, project, id:randomUUID(), parent:null, protected:true, created:new Date().toISOString()}
  const dir = staging(root)
  try {
    await transfer(path,dir,m)
    renameSync(dir, join(root,m.id))
    return m
  } catch (e) {
    discard(dir,m)
    throw e
  }
}
