import {managed,installed} from './system/host.mjs'
import {queueKey,composeFile} from './system/plan.mjs'
import { openLocal } from './panel/platform.mjs'
import { readLimits } from './runtime/limits.mjs'
import { environments, toolServices, composePlan } from './environments.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, openSync, closeSync, fstatSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { configPath, mountsFor, printMounts, sendDirectory } from './workspace.mjs'
import { parseBlocks } from './runtime/browser-profiles.mjs'
import { basename, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { projectPattern, composeName, journalFor, locked, saveState, state } from './snapshots/state.mjs'
import { routingEnabled, setRouting } from './routing.mjs'

const cwd = import.meta.dirname
const keyPath = process.env.STRATA_KEY_FILE
const box = 'harness'
let project = 'default'
const limits = () => readLimits()

function command(bin, args, { quiet, input, fd, env, timeout } = {}) {
  const result = spawnSync(bin, args, {
    cwd, input, encoding: 'utf8', windowsHide: true, timeout, env,
    stdio: [fd ?? (input === undefined ? 'ignore' : 'pipe'), quiet ? 'pipe' : 'inherit', 'inherit'],
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(bin + ' завершился с кодом ' + result.status)
  return result.stdout?.trim()
}

function composeArgs() {
  const name = composeName(project)
  return ['compose', '-p', name, '-f', composeFile()]
}
function compose(args, opts = {}) {
  // Leave stdin free for imports and forwarding the gateway key.
  if (['ls', 'port'].includes(args[0]) || (args[0] === 'exec' && !args[2]?.endsWith('-tools'))) {
    return command('docker', [...composeArgs(), ...args], opts)
  }
  const graph = composePlan(project, {action:args[0], mounts:opts.mounts})
  const input = JSON.stringify(graph).replaceAll('$', () => '$$')
  return command('docker', [...composeArgs(), '-f', '-', ...args], { ...opts, input })
}
function exec(box, args, opts) {
  return compose(['exec', '-T', box, ...args], opts)
}
function selectProject(name) {
  if (typeof name !== 'string' || !projectPattern.test(name)) throw new Error('В названии допустимы a-z, 0-9 и дефис, до 32 символов')
  project = name
}
function ensureDocker() {
  const state = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { windowsHide: true, timeout: limits().dockerInfoSeconds * 1000 })
  if (state.error?.code === 'ENOENT') throw new Error('Не найден Docker Desktop')
  if (state.status !== 0 && process.platform === 'linux') throw new Error('Запустите Docker Engine на этом компьютере')
  if (state.status !== 0) command('docker', ['desktop', 'start'], { timeout: limits().dockerStartSeconds * 1000 })
}
function key() {
  const value = process.env.STRATA_API_KEY ?? (keyPath ? readFileSync(keyPath, 'utf8').trim() : '')
  if (/[^\x21-\x7E]/.test(value)) throw new Error('Проверьте формат ключа Strata')
  return value
}
async function modelStatus() {
  try {
    const apiKey = key()
    const headers = apiKey ? { authorization: 'Bearer ' + apiKey } : {}
    const res = await fetch('http://127.0.0.1:8091/v1/models', { headers, signal: AbortSignal.timeout(limits().statusSeconds * 1000), redirect: 'error' })
    if (!res.ok) return 'HTTP ' + res.status
    return (await res.json()).data.map(model => model.id).join(', ') || 'нет загруженных моделей'
  } catch { return 'нет ответа на порту 8091' }
}
function connectModel() {
  // The key never appears in compose configuration, command arguments or agent volumes.
  exec('gateway', ['node', '-e', "const fs=require('node:fs');fs.writeFileSync('/tmp/strata.key',fs.readFileSync(0),{mode:0o600})"], { input: (managed()?queueKey(project):key()) + '\n' })
}
async function openHarness(open) {
  const mapping = compose(['port', 'gateway', '3082'], { quiet: true })
  if (!/^127\.0\.0\.1:\d+$/.test(mapping)) throw new Error('Не удалось определить локальный порт')
  const base = 'http://' + mapping + '/'
  const token = exec(box, ['cat', '/tmp/harness-token'], { quiet: true })
  if (!/^[\w.-]+$/.test(token)) throw new Error('Harness ещё не готов')
  const url = base + '?token=' + token
  const resp = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(limits().loginSeconds * 1000) })
  if (![302, 303].includes(resp.status) || !resp.headers.has('set-cookie')) throw new Error('Вход в Harness не прошёл, HTTP ' + resp.status)
  console.log(box + ' · ' + base + '  (вход через меню)')
  if (open) await openLocal(url)
}
function stopDetached() {
  const name = composeArgs()[2]
  const active = new Set(Object.keys(toolServices(environments(project)).services))
  const rows = command('docker', ['ps', '--filter', 'label=com.docker.compose.project=' + name,
    '--format', '{{.ID}} {{.Label "com.docker.compose.service"}}'], { quiet: true })
  for (const row of rows.split('\n')) {
    const [id, service] = row.trim().split(' ')
    if (service?.endsWith('-tools') && !active.has(service)) {
      console.log('Останавливаю отключённую службу', service, 'с сохранением томов')
      command('docker', ['stop', id])
    }
  }
}
async function start(open) {
  return locked(async () => {
    if (existsSync(journalFor(project))) throw Error('Сначала выполните snapshot recover')
    return startLocked(open)
  })
}
async function startLocked(open) {
  const mounts = mountsFor(project)
  printMounts(mounts)
  ensureDocker()
  stopDetached()
  const snapshot = state(project)
  if (snapshot.pending) await (await import('./snapshots/docker.mjs')).assertStopped(composeName(project))
  compose(['up', '-d', ...(managed()?['--no-build','--pull','never']:[]), ...(snapshot.pending ? ['--force-recreate'] : []), '--wait', '--wait-timeout', String(limits().composeSeconds), 'harness'], { mounts })
  if (snapshot.pending) saveState(project,{...snapshot,pending:false})
  connectModel()
  await openHarness(open)
  console.log('Strata · ' + await modelStatus())
  const boxes = JSON.parse(exec(box, ['envtool', 'boxes'], { quiet: true }))
  for (const item of boxes) console.log(item.box, '·', item.error || item.count + ' команд', item.workspace || '')
}
function importFile(path) {
  if (!path?.trim()) throw new Error('Укажите путь к файлу или папке')
  path = realpathSync.native(path)
  if (statSync(path).isDirectory()) return sendDirectory(path, box, composeArgs())
  const name = basename(path)
  if (['host', 'tools', '.envtool', 'bin', 'src', 'downloads', 'packages', '.cache'].includes(name)) throw new Error('Имя зарезервировано')
  const fd = openSync(path, 'r')
  try {
    if (!fstatSync(fd).isFile()) throw new Error('Выберите обычный файл')
    exec(box, ['node', '-e', "const fs=require('node:fs'); const {pipeline}=require('node:stream/promises'); pipeline(process.stdin,fs.createWriteStream(process.argv[1],{flags:'wx',mode:0o600})).catch(e=>{console.error(e.message);process.exitCode=1})", '--', name], { fd })
    console.log('Файл передан в ' + box + ' · /home/node/workspace/' + name)
  } finally { closeSync(fd) }
}
async function findTools(ask) {
  const box = await ask('Окружение (' + Object.keys(environments(project)).join(', ') + ')')
  if (!Object.hasOwn(environments(project), box)) throw new Error('Нет такого окружения')
  const query = await ask('Название команды, пакет или слово по-английски. Enter для всех')
  const result = JSON.parse(exec('harness', ['envtool', ...(query ? ['search', box, query] : ['list', box])], { quiet: true }))
  if (!query) return console.log(box, '·', result.count, 'команд\n' + result.tools.join('  '))
  for (const item of result.matches) {
    console.log(item.name, '·', item.package || item.path, item.version || '', item.description || '')
  }
  console.log('Показано', result.matches.length, 'из', result.total)
}
function listPackages(query) {
  const running = compose(['ps', '--status', 'running', '--services'], { quiet: true }).split(/\s+/)
  const service = ['kali-tools'].find(item => running.includes(item))
  if (!service) throw new Error('Сначала подключите Kali и запустите Harness')
  // Query the build-time repository snapshot without adding network access.
  exec(service, ['node', '-e', [
    "const query = process.argv[1]?.toLowerCase() || '';",
    "const all = require('node:fs').readFileSync('/opt/kali-packages.txt', 'utf8').trim().split('\\n');",
    "const results = all.filter(s => s.includes(query));",
    "const rows=JSON.parse(process.env.BOX_LIMITS).packageRows;",
    "console.log('Репозиторий Kali на момент сборки ·', all.length, 'пакетов · найдено', results.length);",
    "console.log(results.slice(0, rows).join('  '));",
    "if (results.length>rows) console.log('Показаны первые '+rows+'. Уточните запрос.');",
  ].join('\n'), '--', query || ''])
}
async function showHistory(ask) {
  const raw = exec(box, ['envtool', 'history'], { quiet: true })
  if (!raw) return console.log('В этом окружении пока нет вызовов.')
  const jobs = raw.split(/\r?\n/).map(line => JSON.parse(line))
  for (const [i, job] of jobs.entries()) {
    const time = new Date(job.startedAt).toLocaleString('ru-RU')
    const status = job.exitCode === null ? 'нет итогового статуса' : job.exitCode === 0 ? 'OK' : 'ошибка ' + job.exitCode
    console.log(String(i + 1).padStart(3), time, job.box, job.tool, JSON.stringify(job.file), '·', status, '·', job.durationMs == null ? '' : job.durationMs + ' мс')
  }
  const answer = await ask('Номер строки или ID, Enter для выхода')
  if (!answer) return
  const id = /^\d+$/.test(answer) ? jobs[Number(answer) - 1]?.id : answer
  if (!id) throw new Error('В журнале нет строки с таким номером')
  exec(box, ['envtool', 'logs', id])
}
async function launchModel() {
  if (!process.env.MODEL_ID) throw new Error('Для запуска Strata задайте MODEL_ID в PowerShell')
  console.log('Запускаю Strata · ' + process.env.MODEL_ID)
  command('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'start-model.ps1'], {
    env: { ...process.env, STRATA_API_KEY: key() }, timeout: limits().modelStartSeconds * 1000,
  })
  for (let i = 0; i < limits().modelChecks; i++) {
    const status = await modelStatus()
    if (status.split(', ').includes(process.env.MODEL_ID)) return console.log('Strata · ' + status)
    await sleep(1000)
  }
  throw new Error('Модель ещё не отвечает на порту 8091')
}
function clearWslCache() {
  const active = command('wsl.exe', ['--list', '--running', '--quiet'], { quiet: true, timeout: limits().wslProbeSeconds * 1000 })
  if (!active.replaceAll('\0', '').split(/\s+/).includes('docker-desktop')) {
    throw new Error('docker-desktop не запущен. Сброс пропущен.')
  }
  const wsl = ['-d', 'docker-desktop', '-u', 'root', '--']
  function cacheGiB() {
    const info = command('wsl.exe', [...wsl, 'cat', '/proc/meminfo'], { quiet: true })
    const values = [...info.matchAll(/^(?:Cached|Buffers|SReclaimable):\s+(\d+)/gm)]
    return (values.reduce((sum, match) => sum + Number(match[1]), 0) / 1048576).toFixed(2)
  }
  const before = cacheGiB()
  command('wsl.exe', [...wsl, 'sh', '-c', 'sync && echo 3 > /proc/sys/vm/drop_caches'])
  console.log('Кэш и буферы всей WSL, ГиБ · ' + before + ' → ' + cacheGiB())
}
function editConfig(path) {
  const editor = spawn(process.platform === 'win32' ? 'notepad.exe' : 'xdg-open', [path], { cwd, stdio: 'ignore', detached: true })
  editor.on('error', err => console.error(err.message))
  editor.unref()
}
function browserCookies(action, label) {
  const file = resolve(cwd, process.env.BOX_COOKIE_FILE || 'browser-cookies.local.json')
  if (action === 'edit' || action === 'init') {
    if (!existsSync(file)) {
      const sample = JSON.parse(readFileSync(resolve(cwd,'browser-cookies.example.json'),'utf8'))
      writeFileSync(file, JSON.stringify({[project]:sample.default},null,2) + '\n',{flag:'wx',mode:0o600})
    }
    if (action === 'edit') editConfig(file)
    else console.log(file)
    return
  }
  if (!['load','clear'].includes(action)) throw new Error('cookies init | edit | load [BLOCK] | clear')
  const browser = Object.entries(environments(project)).find(([,v]) => v.target === 'browser-worker')?.[0]
  if (!browser) throw new Error('Нет окружения Chromium')
  let input = ''
  if (action === 'load') {
    if (!existsSync(file)) throw new Error('Сначала выполните cookies edit')
    try {
      const data = JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/, ''))
      const group = data[project]
      const blocks = label ? {[label]:group[label]} : group
      parseBlocks(blocks)
      input = JSON.stringify(blocks)
      if (Buffer.byteLength(input) > limits().browserCookiesKiB * 1024) throw new Error()
    } catch { throw new Error('Проверьте JSON, проект ' + project + ', имя блока, origin, значения, срок и browserCookiesKiB. Замените REPLACE_ME или удалите лишний блок.') }
  }
  const id = compose(['ps','-q',browser + '-tools'],{quiet:true})
  if (!/^[a-f0-9]+$/.test(id)) throw new Error('Сначала запустите проект')
  command('docker',['exec','-i',id,'node','/opt/box/browser-admin.mjs',action],{input})
}
async function cleanup(args) {
  const {parseHostCleanup,cleanupProject}=await import('./panel/cleanup.mjs')
  const [scope='all',...flags]=args
  const options=parseHostCleanup(scope,flags)
  if (scope==='operations'||scope==='all') {
    const report=await (await import('./panel/server.mjs')).panelCleanup(project,options)
    if (report) return report
  }
  return cleanupProject(project,options,new Map(),(...argv)=>exec(box,['envtool',...argv],{quiet:true}))
}
function printCleanup(report) {
  console.log(JSON.stringify(report,null,2))
  if(report.errors?.length)process.exitCode=1
}
async function cleanupMenu(ask) {
  const choice=await ask('1 Завершённые задания и их вывод   2 Журнал вызовов   3 Операции панели   4 Всё перечисленное   0 Назад')
  const scope=({1:'jobs',2:'history',3:'operations',4:'all'})[choice]
  if(!scope)return
  const days=(await ask('Старше скольких суток? Enter для всего периода'))||'0'
  const id=await ask('ID одной записи или Enter для всех подходящих')
  const flags=id?['--id',id]:[]
  const plan=await cleanup([scope,'--days',days,...flags])
  console.log('Проект',project,'· Заданий',plan.jobs,'· Записей журнала',plan.history,'· Операций',plan.operations)
  console.log('Файлов',plan.files,'· Байт',plan.bytes,'· Пропущено',plan.skipped)
  for(const error of plan.errors)console.log(error)
  if(!plan.records)return
  const answer=await ask('Удалить безвозвратно? Введите УДАЛИТЬ для подтверждения')
  if(answer==='УДАЛИТЬ')printCleanup(await cleanup([scope,'--before',plan.before,...flags,'--apply']))
  else console.log('Отменено. Данные сохранены.')
}
async function menu() {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const lines = rl[Symbol.asyncIterator]()
  const ask = async text => {
    process.stdout.write(text + '  › ')
    const { value, done } = await lines.next()
    if (done) return '0'
    return value.trim()
  }
  try {
    for (;;) {
      console.log('\n  DeepSeek Harness     /     ' + project + '\n  Strata · ' + await modelStatus())
      console.log([
        '', '  1  Открыть Harness        2  Подключённые окружения',
        '  3  Настроить контейнеры с инструментами',
        '  4  Выбрать проект        5  Импорт           6  Журнал вызовов',
        '  7  Состояние Docker      8  Пересобрать      9  Остановить проект',
        '  M  Запустить локальную модель Strata   0  Выйти из меню',
        '  C  Сбросить файловый кэш всей WSL без перезапуска',
        '  T  Найти команды         P  Настроить подключения файлов и папок',
        '  L  Глобальные лимиты     H  Документация HTML',
        '  N  Сетевой доступ Harness и Chromium для загрузок и установки программ',
        '  B  Cookies Chromium      J  Фоновые задания',
        '  D  Очистить задания, журнал и операции панели',
        '  S  Снапшоты проекта и окружений',
        '  K  Поиск в репозитории пакетов Kali на момент сборки',
        '',
      ].join('\n'))
      try {
        const action = (await ask('Выбор')).toLowerCase()
        if (action === '0') break
        if (action === '1') await start(true)
        else if (action === '2') exec(box, ['envtool', 'boxes'])
        else if (action === '3') {
          console.log('После изменения набора образов выберите 8 и затем 1.')
          editConfig(process.env.BOX_ENVIRONMENTS || 'environments.json')
        }
        else if (action === '4') {
          ensureDocker()
          compose(['ls', '-a', '--filter', 'name=^'+composeName('default')])
          selectProject((await ask('Имя проекта, Enter для default')) || 'default')
        } else if (action === '5') {
          await importFile((await ask('Путь к файлу или папке на Windows')).replace(/^"(.*)"$/, '$1'))
        } else if (action === '6') await showHistory(ask)
        else if (action === '7') { ensureDocker(); compose(['ps', '-a']) }
        else if (action === '8') { ensureDocker(); compose(['build']) }
        else if (action === '9') await stopProject()
        else if (action === 's' || action === 'ы') {
          const { snapshots } = await import('./snapshots/manager.mjs')
          const op = await ask('1 Каталог   2 Сохранить   3 Хранилище   4 Все команды   0 Назад')
          if (op === '1') await snapshots(project,['tree'])
          if (op === '2') {
            const title = await ask('Название снапшота')
            const targets = await ask('Компоненты через запятую, Enter для всего проекта')
            if ((await ask('Пишущие контейнеры временно встанут на паузу. Продолжить? [да]')) === 'да')
              await snapshots(project,['create','--name',title,...(targets ? ['--env',targets] : [])])
          }
          if (op === '3') await snapshots(project,['storage',await ask('Абсолютный путь к папке')])
          if (op === '4') await snapshots(project,['--help'])
        }
        else if (action === 'l' || action === 'д') {
          console.log('Измените value в limits.json. Сохраните файл и выберите 1 после завершения заданий.')
          editConfig('limits.json')
        }
        else if (action === 'n' || action === 'т') {
          console.log('Режимы HTTPS · public, allowlist (точные имена из domains), off. Сохраните и выберите 1.')
          editConfig(process.env.BOX_NETWORK || 'network.json')
        }
        else if (action === 'b' || action === 'и') {
          const op = await ask('1 Файл   2 Загрузить   3 Очистить сессию и блоки в памяти   0 Назад')
          if (op === '1') browserCookies('edit')
          if (op === '2') browserCookies('load',await ask('Имя блока или Enter для всех блоков проекта'))
          if (op === '3') browserCookies('clear')
        }
        else if (action === 'j' || action === 'о') {
          exec(box,['envtool','jobs'])
          const op = await ask('status / logs / cancel / retry или Enter для возврата')
          if (['status','logs','cancel','retry'].includes(op)) exec(box,['envtool',op,await ask('ID')])
        }
        else if (action === 'd' || action === 'в') await cleanupMenu(ask)
        else if (action === 'm') await launchModel()
        else if (action === 't' || action === 'е') await findTools(ask)
        else if (action === 'k' || action === 'л') listPackages(await ask('Часть имени пакета'))
        else if (action === 'p' || action === 'з') {
          if (!existsSync(configPath)) writeFileSync(configPath, JSON.stringify({ [project]: { harness: [] } }, null, 2), { flag: 'wx' })
          console.log('Пример в workspace.example.json. После сохранения выберите 1. Режим rw изменяет оригиналы!')
          editConfig(configPath)
        }
        else if (action === 'c' || action === 'с') clearWslCache()
        else if (action === 'h' || action === 'р') {
          await openLocal(resolve(cwd,'Guide.html'))
        }
      } catch (error) { console.error(error.message) }
    }
  } finally { rl.close() }
}
function stopProject() {
  return locked(() => {
    if (existsSync(journalFor(project))) throw Error('Сначала выполните snapshot recover')
    return compose(['stop'])
  })
}
async function main([action, ...args]) {
  if(action==='serve'||action==='install'||action==='admin'||(action==='web'&&installed())){
    return (await import('./system/main.mjs')).main(action,args)
  }
  if(installed()&&!managed()&&!['health','model','limits'].includes(action)&&!process.env.BOX_SNAPSHOT_STATE)throw Error('Используйте панель сервера или node manager.mjs admin')
  selectProject(process.env.BOX_PROJECT || 'default')
  if (action==='routing') {
    if (args.length>1 || (args.length && !['on','off','status'].includes(args[0]))) throw Error('routing on | off | status')
    if (['on','off'].includes(args[0])) setRouting(project,args[0]==='on')
    return console.log(project,'· строгий режим при следующем запуске ·',routingEnabled(project)?'включён':'выключен')
  }
  if (action === 'spaces') return (await import('./spaces.mjs')).spacesCli(project,args)
  if (action === 'snapshot') return (await import('./snapshots/manager.mjs')).snapshots(project,args)
  if (!action || action === 'menu') return menu()
  if (action === 'web') return (await import('./panel/server.mjs')).launchPanel()
  if (action === 'visit') return openHarness(true)
  if (action === 'docker') { ensureDocker(); return }
  if (action === 'cleanup') {
    if (['--help','help','-h'].includes(args[0])) {
      console.log('node manager.mjs cleanup [jobs|history|operations|all] [--days N] [--id UUID] [--before ISO] [--apply]')
      console.log('По умолчанию только оценка. Добавьте --apply для удаления. Активные задания сохраняются.')
      return
    }
    return printCleanup(await cleanup(args))
  }
  if (action === 'health') {
    try {
      const k = key()
      const res = await fetch('http://127.0.0.1:8091/health', {headers:k ? {authorization:'Bearer ' + k} : {}, redirect:'error',signal:AbortSignal.timeout(limits().statusSeconds * 1000)})
      if (!res.ok) return console.log('unknown')
      const data = await res.json()
      return console.log(data.loaded === true ? 'loaded' : data.loaded === false ? 'unloaded' : 'unknown')
    } catch { return console.log('offline') }
  }
  if (process.platform !== 'win32' && ['model','apply-wsl','clear-cache'].includes(action)) throw new Error('Эта операция доступна только в Windows')
  if (action === 'start' || action === 'open') return start(action === 'open')
  if (action === 'limits') return console.log(limits())
  if (action === 'apply-wsl') {
    const { wslMemoryGiB, wslSwapGiB } = limits()
    return command('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', 'apply-wsl.ps1', '-MemoryGiB', String(wslMemoryGiB), '-SwapGiB', String(wslSwapGiB)])
  }
  if (action === 'model') return launchModel()
  if (action === 'clear-cache') return clearWslCache()
  if (action === 'programs') return (await import('./package-manager.mjs')).programs(project,args)
  if (action === 'packages') return listPackages(args[0])
  if (action === 'mounts') {
    const services = mountsFor(project)
    if (!Object.keys(services).length) console.log('Подключения Windows для проекта не заданы')
    return printMounts(services)
  }
  if (action === 'status') { console.log('Strata · ' + await modelStatus()); return compose(['ps', '-a']) }
  if (action === 'stop') return stopProject()
  if (action === 'build') {
    const table = environments(project)
    const services = args.map(name => {
      if (['harness', 'gateway'].includes(name)) return name
      if (!Object.hasOwn(table, name)) throw new Error('Нет такого окружения · ' + name)
      return name + '-tools'
    })
    ensureDocker()
    return compose(['build', ...services])
  }
  if (action === 'config') return compose(['config'], { mounts: mountsFor(project) })
  if (action === 'import') return importFile(args[0])
  if (action === 'cookies') return browserCookies(...args)
  if (action === 'tool') return exec(box, ['envtool', ...args])
  throw new Error('start, open, model, status, build, stop, routing on|off|status, snapshot --help, clear-cache, limits, apply-wsl, config, mounts, packages NAME, programs --help, import PATH, cookies ..., cleanup --help, tool ...')
}
try { await main(process.argv.slice(2)) }
catch (error) { console.error(error.message); process.exitCode = 1 }
