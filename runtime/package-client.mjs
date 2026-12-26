import { randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync, readdirSync, openSync, fstatSync, readFileSync, writeFileSync, closeSync, unlinkSync, constants, utimesSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { L } from './limits.mjs'
import { boxes, request } from './rpc.mjs'
import { decision, packagePolicy } from './package-policy.mjs'
import { validatePackageRequest } from './packages.mjs'
import { runLocal, encode, decode } from './package-runner.mjs'

const queue = '/home/node/workspace/.envtool/package-requests'
const rules = JSON.parse(process.env.BOX_PACKAGE_POLICIES || '{}')
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
function files() {
  mkdirSync(queue,{recursive:true, mode:0o700})
  if(realpathSync(queue)!==queue) throw Error('Invalid request directory')
  return readdirSync(queue)
}
function entry(id, suffix='') {
  if(typeof id!=='string'||!uuid.test(id)) throw Error('Invalid request ID')
  return queue+'/'+id+suffix
}
function read(file) {
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const stat=fstatSync(fd)
    if(!stat.isFile() || stat.size>L.frameKiB*1024) throw Error('Invalid request')
    return JSON.parse(readFileSync(fd,'utf8'))
  } finally { closeSync(fd) }
}
function pending(){
  return files().filter(id=>uuid.test(id)).slice(0,L.packagePending).map(id=>{
    const {time,request}=read(entry(id))
    return {id,time:new Date(time).toISOString(),request:validatePackageRequest(request,L)}
  })
}
function settle({id,request:original,status}){
  const done=files().filter(name=>name.endsWith('.done')&&uuid.test(name.slice(0,-5)))
  if(!['approved','rejected','failed'].includes(status)||!isDeepStrictEqual(read(entry(id)).request,original))
    throw Error('Request changed')
  const result={id,status,time:new Date().toISOString(),box:original.action==='create'?original.name:original.box}
  writeFileSync(entry(id,'.done'),JSON.stringify(result),{flag:'wx',mode:0o600})
  unlinkSync(entry(id))
  if(done.length>=L.packageHistory) {
    done.sort((a,b)=>read(queue+'/'+a).time.localeCompare(read(queue+'/'+b).time))
    for(const name of done.slice(0,done.length-L.packageHistory+1))unlinkSync(queue+'/'+name)
  }
  return result
}
function refreshRoutes(){
  const stamp='/tmp/harness-package-change'
  const fd=openSync(stamp,constants.O_WRONLY|constants.O_CREAT|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600)
  closeSync(fd)
  utimesSync(stamp,new Date(),new Date())
}
async function execute(data, actor='user') {
  const result=data.box==='harness'?await runLocal(data, actor):await request(data.box,'/packages',{
    size:0,args:[encode(data),actor],signal:AbortSignal.timeout((L.packageSeconds+2*L.catalogSeconds)*1000),
  })
  if(data.action!=='list')refreshRoutes()
  return result
}
export async function agentPackage(input) {
  if(input?.requestId) {
    files()
    try{return read(entry(input.requestId,'.done'))}catch(e){if(e.code!=='ENOENT')throw e}
    return {...read(entry(input.requestId)),status:'pending'}
  }
  const data=validatePackageRequest(input,L)
  if(data.box!=='harness'&&!boxes.includes(data.box) || !Object.hasOwn(rules,data.box) && Object.keys(rules).length)
    throw Error('Package target unavailable')
  if(data.manager==='apt'&&!['list','refresh'].includes(data.action) &&
      (data.box==='harness'||process.env.BOX_APT_TARGETS!==undefined&&!process.env.BOX_APT_TARGETS.split(',').includes(data.box)))
    throw Error('Builder unavailable for this environment')
  if(data.action==='create' && boxes.includes(data.name))throw Error('Environment already exists')
  const mode=decision(data,packagePolicy(rules[data.box]||{}))
  if(mode==='deny') throw Error('Denied by project package policy')
  if(mode==='ask'){
    const requests=pending()
    const previous=requests.find(r=>isDeepStrictEqual(r.request,data))
    if(previous)return {...previous,status:'pending'}
    if(requests.length>=L.packagePending)throw Error('Approval queue full')
    const record={id:randomUUID(),time:new Date().toISOString(),request:data}
    writeFileSync(entry(record.id),JSON.stringify(record),{flag:'wx',mode:0o600})
    return {...record,status:'pending'}
  }
  const result=await execute(data,'agent')
  if(['list','refresh'].includes(data.action)) {
    const {packages=[],history,...info}=result
    return {...info,totalPackages:info.totalPackages??packages.length,packages:packages.slice(0,L.searchRows)}
  }
  return result
}
if(import.meta.main){
  const [action,value]=process.argv.slice(2)
  try {
    const result=action==='pending'?pending():action==='settle'?settle(decode(value)):
      action==='execute'?await execute(validatePackageRequest(decode(value),L)):
      action==='refresh-routes'?(refreshRoutes(),{ok:true}):null
    if(!result)throw Error('Unknown package command')
    process.stdout.write(JSON.stringify(result))
  } catch(e){console.error(e.message);process.exitCode=1}
}
