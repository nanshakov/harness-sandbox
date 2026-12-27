import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import { once } from 'node:events'
import { assertPrivate } from './snapshots/state.mjs'

const root = import.meta.dirname
export const configPath = resolve(root, process.env.BOX_WORKSPACE_CONFIG || 'workspace.local.json')

export function mountsFor(project) {
  if(process.env.BOX_MULTIUSER)return {}
  if (!existsSync(configPath) && !process.env.BOX_WORKSPACE_CONFIG) return {}
  let data
  try { data = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '')) }
  catch (error) { throw new Error(configPath + ' · ' + error.message) }
  return validateMounts(project, data)
}

export function validateMounts(project, data) {
  const object = x => x && typeof x === 'object' && !Array.isArray(x)
  if (!object(data)) throw new Error('В конфиге нужен объект с именами проектов')
  if (!Object.hasOwn(data, project)) return {}
  const config = data[project]
  if (!object(config) || Object.keys(config).some(k => k !== 'harness')) {
    throw new Error('Подключения Windows задаются в секции harness')
  }
  const services = {}
  const box = 'harness'
  if (config[box] !== undefined) {
    const targets = new Set()
    if (!Array.isArray(config[box])) throw new Error('Для ' + box + ' нужен массив подключений')
    const volumes = config[box].map(item => {
      if (!object(item) || Object.keys(item).some(k => !['source', 'as', 'mode'].includes(k)) ||
          typeof item.source !== 'string' || !isAbsolute(item.source)) {
        throw new Error('Укажите абсолютный путь source, при необходимости as и mode')
      }
      const source = realpathSync.native(item.source)
      assertPrivate(source)
      const info = statSync(source)
      if (!info.isFile() && !info.isDirectory()) throw new Error('Нужен файл или папка')
      const name = item.as ?? basename(source)
      if (typeof name !== 'string' || !name.trim() || /[/\\:\x00-\x1f]/.test(name) ||
          name === '.' || name === '..' || targets.has(name)) throw new Error('Некорректное или повторное имя as')
      targets.add(name)
      const mode = item.mode ?? 'ro'
      if (!['ro', 'rw'].includes(mode)) throw new Error('Режим должен быть ro или rw')
      return { type: 'bind', source, target: '/home/node/workspace/host/' + name,
        read_only: mode === 'ro', bind: { create_host_path: false } }
    })
    if (volumes.length) services[box] = { volumes }
  }
  return services
}

export function printMounts(services) {
  for (const [box, { volumes }] of Object.entries(services)) {
    for (const v of volumes) console.log(box, v.read_only ? 'RO' : 'RW · запись в оригинал', v.source, '→', v.target)
  }
}

// Stream the directory once. The receiver creates a new directory and never
// merges into an existing project. No temporary archive or host mount is needed.
export async function sendDirectory(source, box, dockerArgs) {
  const name = basename(source)
  if (!name || ['host', 'tools', '.envtool', 'bin', 'src', 'downloads', 'packages', '.cache'].includes(name)) throw new Error('Выберите отдельную папку проекта')
  const target = '/home/node/workspace/' + name
  const destination = spawn('docker', [...dockerArgs, 'exec', '-T', box, 'sh', '-ec',
    'umask 077 && mkdir -- "$1" && exec tar --no-same-owner --no-same-permissions -xf - -C "$1"', 'import', target],
    { cwd: root, windowsHide: true, stdio: ['pipe', 'ignore', 'inherit'] })
  const archive = spawn(process.platform === 'win32' ? resolve(process.env.SystemRoot, 'System32/tar.exe') : 'tar',
    ['-cf', '-', '.'], { cwd: source, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] })
  try {
    const [out, input] = await Promise.all([once(destination, 'close'), once(archive, 'close'),
      pipeline(archive.stdout, destination.stdin)])
    if (out[0] !== 0 || input[0] !== 0) throw new Error('Ошибка tar или Docker')
  } catch (error) {
    archive.kill()
    destination.kill()
    throw new Error(error.message + ' · Импорт прерван. Исходная папка сохранена. Проверьте, свободно ли имя в проекте.')
  }
  console.log('Папка передана в ' + box + ' · ' + target)
}
