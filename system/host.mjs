import {resolve,join} from 'node:path'
import {readFileSync,existsSync,mkdirSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'
import {readLimits} from '../runtime/limits.mjs'

export const root=resolve(import.meta.dirname,'..')
export const defaultModel=()=>process.env.MODEL_ID||readFileSync(join(root,'compose.managed.yaml'),'utf8').match(/MODEL_ID:-([^}]+)/)[1]
export const dir=join(root,'.local/system')
export const siteFile=join(dir,'site.json')
export const installed=()=>existsSync(siteFile)
export const shared=join(dir,'published')
export const secret=()=>randomBytes(32).toString('base64url')
export function initSecret(name,create=true){
  mkdirSync(dir,{recursive:true,mode:0o700})
  const file=join(dir,name)
  if(!create&&!existsSync(file))throw Error('Отсутствует секрет установки '+name+'. Восстановите файл из резервной копии.')
  if(!existsSync(file))writeFileSync(file,secret(),{flag:'wx',mode:0o600})
  const value=readFileSync(file,'utf8').trim()
  if(!/^[A-Za-z0-9_-]{43}$/.test(value))throw Error('Повреждён секрет установки')
  return value
}
export function config(){
  return JSON.parse(readFileSync(siteFile,'utf8'))
}
export const initialConfig=()=>({origin:'http://127.0.0.1:'+readLimits().panelPort,listen:'127.0.0.1',
  chatDomain:'localhost',modelPort:47835,maxRunning:2,idleMinutes:30,
  memory:{harnessMiB:2048,gatewayMiB:384,workerMiB:1024},maxTools:5,storageMiB:20480})
export function environment(){
  process.env.BOX_MULTIUSER='1'
  process.env.BOX_SNAPSHOT_STATE=join(dir,'snapshots')
  process.env.BOX_WORKSPACE_CONFIG=join(dir,'workspace.json')
  process.env.BOX_PACKAGE_STATE=join(dir,'packages')
  process.env.BOX_ROUTING_DIR=join(dir,'routing')
}
export const managed=()=>process.env.BOX_MULTIUSER==='1'
export function childEnv(project){
  const env={BOX_PROJECT:project}
  for(const [key,value] of Object.entries(process.env)){
    if(/^(path|pathext|systemroot|windir|comspec|temp|tmp|home|userprofile|localappdata|appdata|programdata|programfiles|docker_config|lang|xdg_runtime_dir|box_multiuser|box_snapshot_state|box_workspace_config|box_package_state|box_routing_dir|model_id)$/i.test(key))env[key]=value
  }
  return env
}
export function planPath(key){
  if(!/^p-[a-f0-9]{24}$/.test(key)) throw Error('Нет зарегистрированного проекта')
  return join(dir,'plans',key+'.json')
}
export function planFor(key){
  return JSON.parse(readFileSync(planPath(key),'utf8'))
}
export async function docker(args,timeout=120000){
  const result=await promisify(execFile)('docker',args,{cwd:root,windowsHide:true,timeout,maxBuffer:8*1024*1024})
  return result.stdout.trim()
}
export async function databaseUp(){
  await docker(['compose','-f','compose.system.yaml','up','-d','--wait','--wait-timeout','170'],300000)
}
export function modelKey(){
  const path=process.env.STRATA_KEY_FILE
  const value=process.env.STRATA_API_KEY??(path?readFileSync(path,'utf8').trim():'')
  if(/[^\x21-\x7E]/.test(value))throw Error('Проверьте формат ключа Strata')
  return value
}
