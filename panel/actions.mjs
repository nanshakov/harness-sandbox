import { packageInfo, operationArgs, enableProfile } from '../package-manager.mjs'
import { savePolicy } from '../package-settings.mjs'
import { cleanupProject } from './cleanup.mjs'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { resolve, isAbsolute } from 'node:path'
import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync, statSync } from 'node:fs'
import { environments, toolServices, readNetwork } from '../environments.mjs'
import { readLimits } from '../runtime/limits.mjs'
import { networkPolicy } from '../runtime/network.mjs'
import { configPath, validateMounts } from '../workspace.mjs'
import { composeName, localProjects, projectPattern } from '../snapshots/state.mjs'
import { list as snapshotList } from '../snapshots/manager.mjs'
import { routingEnabled, routingPath, setRouting } from '../routing.mjs'

import {managed,childEnv} from '../system/host.mjs'

const cwd = resolve(import.meta.dirname,'..')
const windows = process.platform === 'win32'
const prefix = composeName('default')
const exec = promisify(execFile)
const json = file => JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))
const files = new Map([
  ['network',resolve(cwd,process.env.BOX_NETWORK || 'network.json')],
  ['environments',resolve(cwd,process.env.BOX_ENVIRONMENTS || 'environments.json')],
  ['limits',resolve(cwd,'limits.json')],['workspace',configPath],
])
const cookiePath = resolve(cwd,process.env.BOX_COOKIE_FILE || 'browser-cookies.local.json')
export const operations = new Map()
const tests = ['config','network','prompt','workspace','harness','smoke','python','excel','jobs','browser','browser-cookies','web-app','android','panel','files','cleanup','harness-online','python-online']
const snapshotCommands = new Map([
  ['snapshotStorage','storage'], ['snapshotCreate','create'], ['snapshotRestore','restore'], ['snapshotClone','clone'],
  ['snapshotDelete','delete'], ['snapshotProtect','protect'], ['snapshotExport','export'], ['snapshotImport','import'],
  ['snapshotPolicy','policy'], ['snapshotPrune','prune'], ['snapshotRollback','rollback'], ['snapshotRecover','recover'],
])
const sensitive = ['packageRun','packageDecide','packageProfile','packagePolicy','stop','start','build','clear-cache','apply-wsl','model','cancel','retry','cookieLoad','cookieClear','import','run','test','shutdown',...snapshotCommands.keys()]
const lifecycle = ['stop','start','build','visit','model','clear-cache','apply-wsl','docker']
const reserved = ['cancel','retry','logs']
const clean = text => String(text).replace(/\x1b\[[0-9;]*m/g,'').replace(/([?&]token=|Bearer\s+)[^\s&]+/ig,'$1[hidden]')
function ensure(ok,message='Проверьте параметры действия') { if (!ok) throw new Error(message) }
function string(value) {
  ensure(typeof value === 'string' && !value.includes('\0'))
  return value
}
const env = project => managed()?childEnv(project):({...process.env,BOX_PROJECT:project})
async function read(bin,args,project,timeout) {
  const L = readLimits()
  try {
    const {stdout} = await exec(bin,args,{cwd,env:env(project),windowsHide:true,timeout:timeout??L.dockerInfoSeconds*1000,maxBuffer:L.frameKiB*1024})
    return stdout.trim()
  } catch (e) { throw new Error(clean(e.stderr?.trim() || 'Не удалось получить данные. Проверьте Docker и выбранный проект.')) }
}
const manager = (p,...args) => read(process.execPath,['manager.mjs',...args],p)
const tool = (p,...args) => manager(p,'tool',...args)
const docker = (p,...args) => read('docker',args,p)
const parseLines = text => text ? text.split(/\r?\n/).map(line=>JSON.parse(line)) : []
const limitText = (s,L) => Buffer.from(s).subarray(-L.panelLogKiB*1024).toString('utf8')
function records(project) {
  return [...operations.values()].reverse().filter(r=>r.project===project).map(({id,action,started,finished,code})=>({id,action,started,finished,code}))
}

async function overview(project) {
  const L = readLimits()
  const projects = new Set(managed()?[project]:['default',project,...localProjects()])
  const model = manager(project,'health').catch(()=>'unknown')
  let rows = [], engine = true, error
  try {
    const result = await docker(project,'ps','-a','--filter','label=com.docker.compose.project'+(managed()?'='+composeName(project):''),'--format','{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.service"}}|{{.State}}|{{.Status}}|{{.Names}}|{{.Image}}|{{.Label "io.harness.worker-routing"}}')
    for (const line of result.split(/\r?\n/)) {
      const [group,service,state,status,container,image,routing] = line.split('|')
      if (!managed() && group.startsWith(prefix+'-') && projectPattern.test(group.slice(prefix.length+1))) projects.add(group.slice(prefix.length+1))
      if (group===composeName(project) && service) rows.push({service,state,status,container,image,routing})
    }
  } catch(e) {engine=false; error=e.message}
  const up = rows.some(r=>r.service==='harness' && r.state==='running')
  const inventory = up ? await tool(project,'boxes').then(JSON.parse).catch(e=>{error=e.message; return []}) : []
  const boxes = Object.entries(environments(project)).map(([box,settings])=>({box,...settings,...inventory.find(b=>b.box===box)}))
  return {project,projects:[...projects],engine,rows,boxes,up,model:await model,windows:windows&&!managed(),error,
    network:readNetwork().mode,refresh:L.panelRefreshSeconds,poll:L.jobPollMs,operations:records(project),tests:managed()?[]:tests}
}

function config(project,key) {
  if(key==='routing') return {value:routingEnabled(project),stamp:statSync(routingPath(project),{throwIfNoEntry:false})?.mtimeMs ?? 0}
  ensure(files.has(key))
  const path = files.get(key)
  const value = key==='workspace' && !existsSync(path) ? {} : json(path)
  return {value:key==='workspace' ? (value[project]?.harness || []) : value, stamp:statSync(path,{throwIfNoEntry:false})?.mtimeMs ?? 0}
}
function save(project,{key,value,stamp}) {
  const current = config(project,key)
  ensure(current.stamp===stamp,'Файл изменён в другом окне. Откройте настройки заново.')
  if(key==='routing'){
    setRouting(project,value)
    return config(project,key)
  }
  const path = files.get(key)
  if (key==='network') networkPolicy(value)
  if (key==='environments') toolServices(value)
  if (key==='limits') {
    ensure(JSON.stringify(Object.keys(value))===JSON.stringify(Object.keys(current.value)))
    for (const [section,group] of Object.entries(current.value)) {
      for (const [setting,item] of Object.entries(group)) item.value = value[section][setting].value
    }
    value=current.value
    readLimits(value)
  }
  if (key==='workspace') {
    const all = existsSync(path) ? json(path) : {}
    value = {...all,[project]:{harness:value}}
    validateMounts(project,value)
  }
  const tmp = path + '.' + randomUUID() + '.tmp'
  writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600})
  try { renameSync(tmp,path) } catch(e) { unlinkSync(tmp); throw e }
  return config(project,key)
}

function snapshotArguments(project,command,data) {
  const id = () => {
    const value = string(data.id)
    ensure(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(value),'Проверьте идентификатор снапшота')
    return value
  }
  const directory = () => {
    const path = string(data.path).trim().replace(/^"(.*)"$/,'$1')
    ensure(isAbsolute(path),'Введите абсолютный путь к папке на хосте')
    return path
  }
  const flag = key => {
    ensure(typeof data[key]==='boolean')
    return data[key]
  }
  const count = key => {
    ensure(Number.isSafeInteger(data[key]) && data[key]>=0,'Укажите целое число от нуля')
    return String(data[key])
  }
  const toggle = key => flag(key) ? 'on' : 'off'
  switch(command) {
    case 'storage': case 'import': return [directory()]
    case 'create': {
      const title = string(data.name).trim(), note = string(data.note).trim()
      const {snapshotNameChars,snapshotNoteChars}=readLimits()
      ensure(title && title.length<=snapshotNameChars && note.length<=snapshotNoteChars,
        `Введите имя до ${snapshotNameChars} символов и заметку до ${snapshotNoteChars} символов`)
      ensure(Array.isArray(data.targets),'Выберите состав снапшота')
      const targets = new Set(['harness',...Object.keys(environments(project))])
      ensure(data.targets.every(key=>targets.has(key)) && new Set(data.targets).size===data.targets.length,'Проверьте выбранные окружения')
      const options = ['chats','history','cache','images','protect'].filter(flag).map(key=>'--'+key)
      return ['--name='+title,...(note ? ['--note='+note] : []),...(data.targets.length ? ['--env',data.targets.join(',')] : []),...options]
    }
    case 'restore': return [id(),'--yes',...(flag('backup') ? [] : ['--no-backup'])]
    case 'clone': {
      const target = string(data.targetProject)
      ensure(projectPattern.test(target) && target!==project,'Укажите имя нового проекта')
      return [id(),'--project',target]
    }
    case 'delete': return [id(),'--yes']
    case 'protect': return [id(),toggle('protected')]
    case 'export': return [id(),directory()]
    case 'policy': return ['--keep',count('keep'),'--days',count('days'),'--auto',toggle('auto'),'--hours',count('hours')]
    case 'prune': case 'rollback': return ['--yes']
    case 'recover': return []
    default: throw new Error('Неизвестная операция со снапшотом')
  }
}

function argumentsFor(project,action,data) {
  if(['packageRun','packageDecide'].includes(action))return operationArgs(action,data)
  if (snapshotCommands.has(action)) {
    const command = snapshotCommands.get(action)
    return ['snapshot',command,...snapshotArguments(project,command,data)]
  }
  const box = () => {
    const key = string(data.box)
    ensure(Object.hasOwn(environments(project),key) && /^[a-z][a-z0-9-]*$/.test(key),'Нет такого окружения')
    return key
  }
  if (['model','clear-cache','apply-wsl'].includes(action)) ensure(windows,'Только для Windows')
  if (['docker','start','visit','stop','model','clear-cache','apply-wsl','status','config','mounts'].includes(action)) return [action]
  if (action==='build') return data.box ? ['build',data.box==='harness'?'harness':box()] : ['build']
  if (action==='import') {
    const path = string(data.path).trim().replace(/^"(.*)"$/,'$1')
    ensure(isAbsolute(path),'Введите абсолютный путь к файлу или папке')
    return ['import',path]
  }
  if (action==='cookieEdit') return ['cookies','edit']
  if (action==='cookieClear') return ['cookies','clear']
  if (action==='cookieLoad') {
    ensure(/^[a-zA-Z0-9_-]*$/.test(string(data.label)))
    return ['cookies','load',data.label]
  }
  if (action==='packages') return ['packages',string(data.query)]
  if (action==='search') return ['tool',...(data.query ? ['search',box(),string(data.query)] : ['list',box()])]
  if (action==='browserAction') {
    ensure(environments(project).browser?.target==='browser-worker','Нет окружения Chromium')
    ensure(['open','app','snapshot','text','screenshot','console','network','reset'].includes(data.command))
    ensure(Array.isArray(data.args) && data.args.length<=2 && data.args.every(v=>typeof v==='string' && !v.includes('\0')))
    if(data.command==='app'){
      const [source,path='/']=data.args
      ensure(environments(project)[source]?.target==='node-worker'&&path.startsWith('/')&&!path.startsWith('//')&&!path.includes('\\'),'Выберите Node.js и путь внутри приложения')
    }
    return ['tool',...jobScope(data),'browser',data.command,'--',...data.args]
  }
  if (action==='run') {
    const cmd = string(data.command)
    ensure(/^[a-zA-Z0-9_+][a-zA-Z0-9_.+-]{0,254}$/.test(cmd),'Укажите одно имя команды')
    ensure(Array.isArray(data.args) && data.args.every(v=>typeof v==='string' && !v.includes('\0')),'Аргументы должны быть массивом строк')
    ensure(data.timeout==='' || /^\d+$/.test(string(data.timeout)))
    return ['tool',...jobScope(data),'run','--background',...(data.timeout==='' ? [] : ['--timeout',data.timeout]),box(),cmd,'--',...data.args]
  }
  if (['stdout','stderr'].includes(action)) {
    ensure(/^[a-f0-9-]{36}$/.test(string(data.id)))
    return ['tool','logs',data.id,action]
  }
  if (reserved.includes(action)) {
    ensure(/^[a-f0-9-]{36}$/.test(string(data.id)))
    return ['tool',action,data.id]
  }
  if (action==='jobStatus') {
    ensure(/^[a-f0-9-]{36}$/.test(string(data.id)))
    return ['tool','status',data.id]
  }
  throw new Error('Неизвестное действие')
}

function begin(project,action,data) {
  const L=readLimits()
  const active = [...operations.values()].filter(r=>r.code===null)
  if (['packageRun','packageDecide'].includes(action))
    ensure(!active.some(r=>r.project===project&&['packageRun','packageDecide'].includes(r.action)),'Дождитесь завершения операции с программами')
  ensure(active.length<L.panelParallel,'Дождитесь завершения текущей операции')
  if (lifecycle.includes(action)) ensure(!active.some(r=>lifecycle.includes(r.action) &&
    (r.project===project || ['model','clear-cache','apply-wsl','docker'].includes(action))),'Уже выполняется управление службами')
  if (snapshotCommands.has(action)) ensure(!active.some(r=>snapshotCommands.has(r.action)),'Уже выполняется операция со снапшотами')
  let args
  if (action==='test') {
    ensure(tests.includes(data.test))
    const online=data.test.endsWith('-online')
    args = data.test==='android' ? null : ['test/'+data.test.replace(/-online$/,'')+'.mjs',...(online?['--online']:[])]
  } else args = ['manager.mjs',...argumentsFor(project,action,data)]
  const op = {id:randomUUID(),project,action,started:Date.now(),code:null,output:''}
  operations.set(op.id,op)
  const child = spawn(args ? process.execPath : 'docker',args ?? ['compose','-p',composeName(project),'exec','-T','harness','node','--input-type=module','-'],{
    cwd,windowsHide:true,env:env(project),shell:false,stdio:[args?'ignore':'pipe','pipe','pipe'],
  })
  const log = text => {op.output=limitText(op.output+text,L)}
  if (!args) {
    child.stdin.on('error',()=>{})
    child.stdin.end(readFileSync(resolve(cwd,'test/android.mjs')))
  }
  for(const s of [child.stdout,child.stderr]) s.setEncoding('utf8').on('data',log)
  child.on('error',e=>log(e.message))
  child.on('close',code=>{
    op.code=code??1
    op.finished=Date.now()
    const done = [...operations.values()].filter(r=>r.code!==null)
    while(done.length>L.panelHistory) operations.delete(done.shift().id)
  })
  return {id:op.id}
}

function jobScope(data){
  const flags=[]
  if(data.space==='') flags.push('--space','.')
  if(data.space){
    ensure(/^[a-z0-9][a-z0-9-]{0,47}$/.test(string(data.space)))
    flags.push('--space',data.space)
  }
  if(data.sessionId){
    ensure(/^[a-zA-Z0-9_-]{1,128}$/.test(string(data.sessionId)))
    flags.push('--session',data.sessionId)
  }
  return flags
}

export async function dispatch({project,action,...data},stop,mobile) {
  ensure(projectPattern.test(string(project)),'В имени проекта допустимы a-z, 0-9 и дефис, до 32 символов')
  if (sensitive.includes(action)) ensure(data.confirm===true,'Подтвердите действие')
  switch(action) {
    case 'listPaths': return (await import('./paths.mjs')).listPaths(data)
    case 'mobile': return mobile.handle(project,composeName(project),data)
    case 'spaces': {
      ensure(data.input && ['list','create','chat','deleteChat','deleteSpace','profile','skill','version','revoke','inspect','inbox'].includes(data.input.action))
      if(!['list','inspect'].includes(data.input.action))ensure(data.confirm===true,'Подтвердите действие')
      return (await import('../spaces.mjs')).spaceAction(project,data.input)
    }
    case 'packageInfo': return packageInfo(project,data.box)
    case 'packageProfile': return enableProfile(data.profile)
    case 'packagePolicy': return savePolicy(project,environments(project),data.box,data.policy)
    case 'cleanup': {
      if (data.apply) ensure(data.confirm===true && typeof data.before==='string','Сначала проверьте список и подтвердите удаление')
      return cleanupProject(project,data,operations,(...args)=>
        read(process.execPath,['manager.mjs','tool',...args],project,0))
    }
    case 'overview': return overview(project)
    case 'snapshotEstimate': {
      const selected = data.targets
      ensure(Array.isArray(selected) && typeof data.images==='boolean')
      const allowed = new Set(['harness',...Object.keys(environments(project))])
      ensure(selected.every(t=>allowed.has(t)) && new Set(selected).size===selected.length)
      return JSON.parse(await read(process.execPath,['manager.mjs','snapshot','estimate',
        ...(selected.length?['--env',selected.join(',')]:[]),...(data.images?['--images']:[])],project,0))
    }
    case 'snapshotList': return snapshotList(project)
    case 'snapshotPrunePreview': return JSON.parse(await manager(project,'snapshot','prune'))
    case 'jobs': return JSON.parse(await tool(project,...jobScope(data),'jobs'))
    case 'history': return parseLines(await tool(project,...jobScope(data),'history'))
    case 'settings': return config(project,data.key)
    case 'save': return save(project,data)
    case 'blocks': {
      if (!existsSync(cookiePath)) return []
      try { return Object.keys(json(cookiePath)[project]??{}).filter(x=>/^[a-zA-Z0-9_-]+$/.test(x)) }
      catch {throw new Error('Проверьте формат файла cookies')}
    }
    case 'operation': {
      const op=operations.get(data.id)
      ensure(op?.project===project,'Нет такой операции в текущем проекте')
      return {...op,output:clean(op.output)}
    }
    case 'shutdown':
      ensure(![...operations.values()].some(op=>op.code===null),'Сначала дождитесь завершения операций панели')
      setImmediate(stop)
      return {stopped:true}
    default: return begin(project,string(action),data)
  }
}
