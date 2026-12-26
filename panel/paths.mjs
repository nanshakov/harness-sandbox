// Read-only names for the authenticated loopback panel. Selection never imports or mounts anything.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import { lstat, readdir } from 'node:fs/promises'
import { readLimits } from '../runtime/limits.mjs'

const windows = process.platform === 'win32'
const home = homedir()
const byName = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' })
let disks

async function localDrives(timeout) {
  if (!windows) return ['/']
  // No user input is passed to the shell. Skip network mappings and UNC shares.
  try {
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '[IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -in "Fixed","Removable","Ram" } | ForEach-Object { $_.Name }'],
    { windowsHide: true, timeout })
    const roots = stdout.split(/\r?\n/).filter(value => /^[A-Za-z]:\\$/.test(value))
    if (roots.length) return roots
  } catch {}
  return [parse(home).root].filter(root => /^[A-Za-z]:\\$/.test(root))
}

async function folder(path, roots, initial) {
  if (!isAbsolute(path) || /[\x00-\x1f]/.test(path) ||
      (windows && (!/^[a-z]:[\\/]/i.test(path) || /[:*?"<>|]/.test(path.slice(2))))) {
    throw Error('Выберите локальный диск и абсолютный путь')
  }
  path = resolve(path)
  const root = parse(path).root
  if (!roots.some(drive => drive.toLowerCase() === root.toLowerCase())) throw Error('Выберите локальный диск')
  let current = root
  for (const part of path.slice(root.length).split(sep).filter(Boolean)) {
    const next = join(current, part)
    const stat = await lstat(next).catch(() => null)
    if (!stat?.isDirectory() || stat.isSymbolicLink()) {
      if (initial) return current
      throw Error('Папка недоступна. Выберите другой путь.')
    }
    current = next
  }
  return current
}

export async function listPaths({ path = '', initial = false, mode, page = 0, filter = '', hidden = false }) {
  if (!['directory', 'either'].includes(mode) || typeof path !== 'string' || typeof initial !== 'boolean' ||
      !Number.isSafeInteger(page) || page < 0 || typeof hidden !== 'boolean' ||
      typeof filter !== 'string' || filter.length > 255) throw Error('Проверьте параметры выбора пути')
  const { filePageRows: rows, statusSeconds } = readLimits()
  if (initial || !disks) disks = localDrives(statusSeconds * 1000)
  const roots = await disks
  const current = await folder(path || home, roots, initial)
  const query = filter.toLowerCase()
  const items = await readdir(current, { withFileTypes: true }).catch(() => {
    throw Error('Не удалось открыть папку. Проверьте права доступа.')
  })
  const matches = items.filter(item => (item.isDirectory() || mode === 'either' && item.isFile()) &&
    !item.isSymbolicLink() && (hidden || !item.name.startsWith('.')) && !/[\x00-\x1f]/.test(item.name) &&
    item.name.toLowerCase().includes(query))
    .sort((a,b) => Number(b.isDirectory()) - Number(a.isDirectory()) || byName.compare(a.name, b.name))
  let places
  if (initial) {
    places = [{ name: 'Домашняя папка', path: home }, ...roots.map(path => ({ name: path, path, drive: true }))]
    for (const [dir,name] of [['Desktop','Рабочий стол'],['Downloads','Загрузки'],['Documents','Документы']]) {
      const shortcut = join(home, dir)
      if ((await lstat(shortcut).catch(() => null))?.isDirectory()) places.push({ name, path: shortcut })
    }
  }
  return { path: current, parent: dirname(current), places, sep, rows, total: matches.length,
    entries: matches.slice(page * rows, (page + 1) * rows).map(item => ({ name: item.name, kind: item.isDirectory() ? 'dir' : 'file' })) }
}
