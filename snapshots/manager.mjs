import { existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { environments, readNetwork, toolServices } from '../environments.mjs'
import { readLimits } from '../runtime/limits.mjs'
import { configPath } from '../workspace.mjs'
import { composeName, journalFor, locked, projectPattern, read, saveState, state, storagePath, volumeKey } from './state.mjs'
import { candidates, configure, discard, ensure, erase, exportItem, freeBytes, importItem, inventory, lookup, payloadBytes,
  repository, reserve, saveManifest, serviceFor, staging, summary } from './catalog.mjs'
const engine = () => import('./docker.mjs')

const log = (...args) => console.log(...args)
const now = () => new Date().toISOString()
const targets = project => ['harness', ...Object.keys(environments(project))]
const view = data => ({volumes:data.volumes, images:data.images, heads:data.heads})
const docker = args => execFileSync('docker',args,{windowsHide:true,encoding:'utf8',timeout:readLimits().dockerInfoSeconds*1000}).trim()
const current = (project, data, selection) => Object.fromEntries(selection.map(t =>
  [t, data.volumes[t] ?? composeName(project) + '_' + volumeKey(t)]))
const bool = {type:'boolean'}
const str = {type:'string'}
const commands = {
  tree:[0],estimate:[0,{env:str,images:bool}],
  list:[0], storage:[1], recover:[0], create:[0,{name:str,note:str,env:str,chats:bool,history:bool,cache:bool,images:bool,protect:bool}],
  restore:[1,{yes:bool,'no-backup':bool}], clone:[1,{project:str}], rollback:[0,{yes:bool}],
  delete:[1,{yes:bool}], protect:[2], export:[2], import:[1], prune:[0,{yes:bool}],
  policy:[0,{keep:str,days:str,auto:str,hours:str}], scheduled:[0],
}
export function list(project) {
  const data = state(project)
  const path = storagePath()
  const {snapshotNameChars:nameChars, snapshotNoteChars:noteChars} = readLimits()
  const base = {path, nameChars, noteChars, targets:targets(project), policy:data.policy, heads:data.heads, canRollback:!!data.previous,
    needsRecovery:existsSync(journalFor(project)), items:[], freeBytes:0, usedBytes:0}
  if (!path) return base
  try {
    const root = repository(), all = inventory(root)
    return {...base, items:all.filter(item => item.project === project), freeBytes:freeBytes(root),
      usedBytes:all.reduce((total,item) => total + item.bytes,0)}
  } catch (e) { return {...base,storageError:e.message} }
}
function tree(project) {
  const {items,heads,storageError} = list(project)
  ensure(!storageError,storageError)
  if (!items.length) return log('У проекта нет снапшотов')
  for (const [scope,group] of Object.entries(Object.groupBy(items,m => m.scope))) {
    log(scope === 'all' ? 'Весь проект' : scope)
    const parents = new Set(group.map(m=>m.id))
    const children = Map.groupBy(group,m=>parents.has(m.parent)?m.parent:null)
    const queue = (children.get(null) ?? []).map(item=>({item,indent:''}))
    while (queue.length) {
      const {item,indent} = queue.pop()
      log(indent + (heads[scope] === item.id ? '● ' : '└─ ') + item.name.replace(/[\x00-\x1f]/g,' ') +
        (item.protected ? ' [защищён]' : '') + ' · ' + item.created + ' · ' + item.id)
      for (const child of children.get(item.id) ?? []) queue.push({item:child,indent:indent+'   '})
    }
  }
}
function prune(project, root, apply) {
  const {heads,policy} = state(project)
  const items = candidates(inventory(root).filter(m => m.project === project), heads, policy)
  const plan = {items, bytes:items.reduce((sum,m) => sum + m.bytes,0)}
  if (apply) for (const m of items) erase(root,m)
  return plan
}
function policy(project, values) {
  const data = state(project)
  const prior = data.policy.hours
  for (const [k,v] of Object.entries(values)) {
    if (k === 'auto') {
      ensure(['on','off'].includes(v),'--auto on или off')
      data.policy.auto = v === 'on'
    } else {
      ensure(/^\d+$/.test(v) && Number.isSafeInteger(Number(v)), 'Требуется целое неотрицательное число · ' + k)
      data.policy[k] = Number(v)
    }
  }
  if (prior !== data.policy.hours) data.lastScheduled = Date.now()
  saveState(project,data)
  return data.policy
}
function metadata(project, values, data) {
  const table = environments(project)
  toolServices(table)
  const available = ['harness',...Object.keys(table)]
  const selection = values.env === undefined ? available : values.env.split(',')
  ensure(selection.length && selection.every(t => available.includes(t)) && new Set(selection).size === selection.length,
    'Выберите существующие окружения без повторов')
  const full = values.env === undefined
  const scope = full ? 'all' : selection.toSorted().join(',')
  const name = values.name?.trim(), note = values.note?.trim() || ''
  const L = readLimits()
  ensure(name && name.length <= L.snapshotNameChars && note.length <= L.snapshotNoteChars, 'Проверьте название и описание снапшота')
  return {
    version:1, id:randomUUID(), project, created:now(), name, note, targets:selection, scope,
    parent:data.heads[scope] ?? null, protected:!!values.protect,
    options:{full,chats:!!values.chats,history:!!values.history,cache:!!values.cache,images:!!values.images},
    config:{environments:table,network:readNetwork(),limits:L},
  }
}
async function create(project, root, values, backup = false) {
  const data = state(project)
  const item = metadata(project,values,data)
  reserve(root)
  const dir = staging(root)
  try {
    const { capture } = await engine()
    const result = await capture({project:composeName(project), volumes:current(project,data,item.targets),
      dir, options:item.options, journal:journalFor(project), log})
    item.images = result.images ?? {}
    item.bytes = payloadBytes(dir,item)
    saveManifest(dir,item)
    renameSync(dir,join(root,item.id))
  } catch (e) {
    try { discard(dir,item) } catch (err) { console.error('Незавершённый снимок ·',dir,err.message) }
    throw e
  }
  data.heads[item.scope] = item.id
  saveState(project,data)
  log('Сохранено ·',item.name,item.id,'·',item.bytes,'байт')
  if (data.policy.auto && !backup) {
    const removed = prune(project,root,true)
    log('Автоочистка · удалено',removed.items.length)
  }
  return summary(item)
}
export function due(data, time = Date.now()) {
  return data.policy.hours > 0 && time - (data.lastScheduled || 0) >= data.policy.hours * 3600000
}
async function schedule(project,root) {
  const data = state(project)
  if (!due(data)) return
  const rows = docker(['ps','--filter','label=com.docker.compose.project=' + composeName(project),
    '--filter','label=com.docker.compose.service=harness','--format','{{.State}}'])
  if (rows !== 'running') return
  saveState(project,{...data,lastScheduled:Date.now()})
  await create(project,root,{name:'По расписанию · ' + now()})
}
async function restore(source, root, m, values, clone) {
  const { assertNew, assertStopped, unpack } = await engine()
  const project = clone ? values.project : source
  ensure(project && projectPattern.test(project) && (!clone || source !== project), 'Укажите имя нового проекта')
  const name = composeName(project)
  ensure(m.targets.every(t => targets(source).includes(t)), 'В конфигурации отсутствует одно из окружений снапшота')
  if (clone) {
    const data = state(project)
    ensure(!Object.keys(data.volumes).length && !data.previous && !Object.hasOwn(read(configPath,{}),project),
      'Для клона нужен новый проект без подключённых папок')
    await assertNew(name)
  } else {
    await assertStopped(name)
    if (!values['no-backup']) {
      await create(project,root,{name:'Перед восстановлением · ' + now(), protect:true,
        env:m.options.full ? undefined : m.targets.join(','), chats:true, history:true, cache:true},true)
    }
  }
  const data = state(project)
  const revision = randomUUID()
  const volumes = Object.fromEntries(m.targets.map(t => [t, name + '_snap-' + revision + '-' + volumeKey(t)]))
  await unpack({project:name, volumes, dir:join(root,m.id), options:m.options, images:m.images, log})
  if(process.env.BOX_MULTIUSER && m.options.images)throw Error('Для восстановления используйте снимок данных без образов')
  const images = {...data.images}
  for (const service of [...m.targets.map(serviceFor), ...(m.options.full ? ['gateway'] : [])]) {
    if (m.options.images && m.images[service]) {
      const tag = name + '-snapshot-' + revision + '-' + service + ':local'
      docker(['image','tag',m.images[service],tag])
      images[service] = tag
    }
  }
  await assertStopped(name)
  const heads = {...data.heads}
  if (!clone) heads[m.scope] = m.id
  const update = {...data, ...(clone ? {environments:state(source).environments} : {}), previous:clone ? null : view(data), pending:true, volumes:{...data.volumes,...volumes}, images, heads}
  saveState(project,update)
  log(clone ? 'Клон подготовлен ·' : 'Выбраны восстановленные тома ·',project,'· Запустите проект через менеджер.')
}
async function rollback(project) {
  const { assertStopped } = await engine()
  const data = state(project)
  ensure(data.previous,'Нет предыдущего набора томов')
  await assertStopped(composeName(project))
  saveState(project,{...data,...data.previous,...(process.env.BOX_MULTIUSER?{images:data.images}:{}),previous:view(data),pending:true})
  log('Выбран предыдущий набор томов. Запустите проект через менеджер.')
}
const help = 'node manager.mjs snapshot ' + [
  'storage PATH | list | tree | recover',
  'estimate [--env harness,python] [--images]',
  'create --name NAME [--env harness,python] [--note TEXT] [--chats] [--history] [--cache] [--images] [--protect]',
  'restore ID --yes [--no-backup] | clone ID --project NEW | rollback --yes',
  'protect ID on|off | delete ID --yes | export ID NEW_DIRECTORY | import DIRECTORY',
  'policy [--keep N] [--days N] [--auto on|off] [--hours N] | prune [--yes]',
].join('\n  ')

export async function snapshots(project,[cmd,...args]) {
  if (!cmd || ['help','--help','-h'].includes(cmd)) return log(help)
  ensure(Object.hasOwn(commands,cmd),help)
  const [count,options={}] = commands[cmd]
  const {positionals,values} = parseArgs({args,options,allowPositionals:true,strict:true})
  ensure(positionals.length === count,help)
  const [id,extra] = positionals
  if (cmd === 'list') return log(JSON.stringify(list(project)))
  if (cmd === 'tree') return tree(project)
  if (['delete','restore','rollback'].includes(cmd)) ensure(values.yes,'Подтвердите действие флагом --yes')
  return locked(async () => {
    const journal = journalFor(project)
    if (cmd === 'recover') {
      if (!existsSync(journal)) return log('Нет незавершённых пауз')
      return (await engine()).recover({project:composeName(project),journal,log})
    }
    if (cmd === 'storage') return log('Хранилище ·',configure(id))
    ensure(!existsSync(journal),'Сначала выполните snapshot recover')
    if (cmd === 'rollback') return rollback(project)
    const root = repository()
    if (cmd === 'estimate') {
      const m = metadata(project,{...values,name:'?'},state(project))
      const bytes = await (await engine()).estimate({project:composeName(project),
        volumes:current(project,state(project),m.targets),options:m.options})
      return log(JSON.stringify({bytes,freeBytes:freeBytes(root)}))
    }
    if (cmd === 'policy') return log(JSON.stringify(policy(project,values)))
    if (cmd === 'scheduled') return schedule(project,root)
    if (cmd === 'create') return create(project,root,values)
    if (cmd === 'prune') return log(JSON.stringify(prune(project,root,values.yes)))
    if (cmd === 'import') return log('Импортирован ·',(await importItem(root,project,id)).id)
    const m = lookup(root,project,id)
    if (cmd === 'export') return log('Экспортирован ·',await exportItem(root,m,extra))
    if (cmd === 'delete') {
      erase(root,m)
      const data = state(project)
      if (data.heads[m.scope] === id) {
        delete data.heads[m.scope]
        saveState(project,data)
      }
      return log('Удалён ·',m.name)
    }
    if (cmd === 'protect') {
      ensure(['on','off'].includes(extra),'Укажите on или off')
      saveManifest(join(root,id),{...m,protected:extra === 'on'})
      return log('Защита ·',extra)
    }
    if (cmd === 'restore' || cmd === 'clone') return restore(project,root,m,values,cmd === 'clone')
    throw Error(help)
  })
}
