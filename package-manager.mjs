import { execFile } from 'node:child_process'
import { isDeepStrictEqual, promisify } from 'node:util'
import { resolve } from 'node:path'
import { composeName, storagePath, locked, write } from './snapshots/state.mjs'
import { snapshots } from './snapshots/manager.mjs'
import { readLimits } from './runtime/limits.mjs'
import { environments, toolServices } from './environments.mjs'
import { validatePackageRequest } from './runtime/packages.mjs'
import { decision } from './runtime/package-policy.mjs'
import { policies } from './package-settings.mjs'
import { builderInfo, buildPackage, createEnvironment } from './builder/manager.mjs'

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
async function client(project,operation,data) {
  const limits=readLimits()
  try {
    const {stdout}=await promisify(execFile)('docker',['exec',composeName(project)+'-harness-1',
      '/usr/local/bin/node','/opt/box/package-client.mjs',operation,...(data?[encode(data)]:[])],{
      windowsHide:true,timeout:(limits.packageSeconds+3*limits.catalogSeconds)*1000,
      maxBuffer:limits.frameKiB*1024+1,
    })
    return JSON.parse(stdout)
  } catch(e) {
    if(e.stderr?.includes('MODULE_NOT_FOUND'))throw Error('Соберите образы и примените обновление проекта')
    throw Error(e.stderr?.trim().slice(0,512)||'Нет ответа от службы программ Harness')
  }
}
function policyFor(project,box,table=environments(project)){
  const rules=policies(project,table)
  if(typeof box!=='string'||!Object.hasOwn(rules,box)) throw Error('Нет такого окружения')
  return rules[box]
}
export function enableProfile(profile){
  if(!['office','media'].includes(profile))throw Error('Неизвестный профиль')
  const table=environments()
  if(Object.hasOwn(table,profile) && table[profile].target!==profile+'-worker')throw Error('Имя уже занято')
  if(!Object.hasOwn(table,profile)){
    table[profile]={target:profile+'-worker'}
    toolServices(table)
    write(resolve(import.meta.dirname,process.env.BOX_ENVIRONMENTS||'environments.json'),table)
  }
  return {enabled:true}
}
export async function packageInfo(project,box){
  const table=environments(project)
  const policy=policyFor(project,box,table)
  const builder=await builderInfo(project,box)
  const result={box,online:false,packages:[],history:[],requests:[],pendingBoxes:[],managers:[],builder,policy,
    profiles:['office','media'].filter(p=>table[p]?.target===p+'-worker'),snapshotReady:false}
  try {
    const requests=await client(project,'pending')
    result.requests=requests.filter(r=>r.request.box===box)
    result.pendingBoxes=[...new Set(requests.map(r=>r.request.box))]
    const info=await client(project,'execute',{box,action:'list'})
    if(!info.ok)throw Error(info.error)
    const managers=info.managers.filter(m=>m!=='apt'||builder.systemSupported)
    return {...result,packages:info.packages,cacheBytes:info.cacheBytes,installedBytes:info.installedBytes,
      totalPackages:info.totalPackages,history:info.history,managers,online:true,snapshotReady:!!storagePath()}
  } catch(e) { return {...result,error:e.message} }
}

export function operationArgs(action,data){
  if(data.confirm!==true)throw Error('Подтвердите действие')
  const payload={request:validatePackageRequest(data.request,readLimits()),snapshot:data.snapshot===true}
  if(payload.request.action==='create' && (action!=='packageDecide'||payload.snapshot))throw Error('Создание доступно только по заявке')
  if(action==='packageDecide'){
    if(typeof data.id!=='string'||!/^[a-f0-9-]{36}$/.test(data.id)||typeof data.approve!=='boolean')throw Error('Проверьте запрос')
    Object.assign(payload,{id:data.id,approve:data.approve})
  }
  return ['programs','dispatch',encode(payload),'--yes']
}
async function run(project,{id,approve,request:input,snapshot}){
  const request=validatePackageRequest(input,readLimits())
  const {box,action,manager}=request
  const settle=status=>client(project,'settle',{id,request,status})
  if(id){
    const row=(await client(project,'pending')).find(r=>r.id===id)
    if(!row||!isDeepStrictEqual(row.request,request))throw Error('Запрос изменён или уже обработан')
    if(approve===false)return locked(()=>settle('rejected'))
    if(approve!==true)throw Error('Подтвердите действие')
  }
  const policy=policyFor(project,box)
  if(decision(request,policy)==='deny')throw Error('Действие запрещено правилами проекта')
  if(action==='create'){
    if(!id || approve!==true || snapshot)throw Error('Подтвердите запрос на создание окружения')
    return locked(async()=>{
      const pending=(await client(project,'pending')).find(r=>r.id===id)
      if(!pending || !isDeepStrictEqual(pending.request,request))throw Error('Заявка изменилась')
      try {
        await createEnvironment(project,request,async()=>{
          const row=(await client(project,'pending')).find(r=>r.id===id)
          if(!row || !isDeepStrictEqual(row.request,request))throw Error('Заявка изменилась во время сборки')
        })
      } catch(e) {
        if(!e.retryable)await settle('failed').catch(()=>{})
        throw e
      }
      return settle('approved')
    })
  }
  const system=manager==='apt'&&!['list','refresh'].includes(action)
  if(system&&!(await builderInfo(project,box)).systemSupported)throw Error('APT недоступен для этого окружения')
  if(snapshot){
    const title=('Перед '+action+' · '+box+' · '+new Date().toISOString()).slice(0,readLimits().snapshotNameChars)
    await snapshots(project,['create','--env',box,'--name',title,'--protect'])
  }
  let result
  try {
    if(system){
      result=await buildPackage(project,request)
      await client(project,'refresh-routes').catch(()=>{})
    }else{
      result=await locked(()=>client(project,'execute',request))
      if(!result.ok)throw Error([result.error,result.log].filter(Boolean).join('\n')||'Ошибка установки')
    }
  } catch(e) {
    if(id)await settle('failed').catch(()=>{})
    throw e
  }
  if(id)await settle('approved')
  return result??{ok:true}
}

export async function programs(project,args){
  const [cmd,box,action,manager,...packages]=args.filter(v=>!['--yes','--snapshot'].includes(v))
  const print=value=>console.log(JSON.stringify(value,null,2))
  if(cmd==='list')return print(await packageInfo(project,box||'harness'))
  if(cmd==='requests')return print(await client(project,'pending'))
  if(!cmd||cmd==='--help')return console.log('programs list [BOX] | requests | run BOX ACTION [MANAGER [NAME ...]] --yes [--snapshot] | approve ID --yes | reject ID --yes | profile office|media --yes')
  if(!args.includes('--yes'))throw Error('Для подтверждения укажите --yes')
  if(cmd==='profile')return print(enableProfile(box))
  const snapshot=args.includes('--snapshot')
  if(cmd==='dispatch')return print(await run(project,JSON.parse(Buffer.from(box,'base64url').toString())))
  if(cmd==='approve'||cmd==='reject'){
    const record=(await client(project,'pending')).find(r=>r.id===box)
    if(!record)throw Error('Запрос не найден')
    return print(await run(project,{...record,approve:cmd==='approve',snapshot}))
  }
  if(cmd!=='run')throw Error('programs --help')
  const request=action==='download'?{box,action,url:manager,filename:packages[0],executable:packages[1]==='executable'}:
    action==='build'?{box,action,system:manager,source:packages[0],name:packages[1]}:
    {box,action,manager,packages}
  return print(await run(project,{request,snapshot}))
}
