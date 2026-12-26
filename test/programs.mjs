// End-to-end owner approval in an offline, disposable project. No model or user mounts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const tmp=mkdtempSync(join(tmpdir(),'hs-programs-'))
const project='programs-'+randomUUID().slice(0,8)
const group='harness-sandbox-'+project
for(const [key,file] of Object.entries({BOX_NETWORK:'network.json',BOX_ENVIRONMENTS:'env.json',BOX_SNAPSHOT_STATE:'state',
  BOX_PACKAGE_STATE:'policy',BOX_WORKSPACE_CONFIG:'mounts.json'}))process.env[key]=join(tmp,file)
process.env.BOX_PROJECT=project
writeFileSync(process.env.BOX_NETWORK,JSON.stringify({mode:'off',domains:[]}))
writeFileSync(process.env.BOX_ENVIRONMENTS,JSON.stringify({excel:{target:'excel-worker'}}))
writeFileSync(process.env.BOX_WORKSPACE_CONFIG,'{}')
const {dispatch,operations}=await import('../panel/actions.mjs')
const {projectServices}=await import('../environments.mjs')
const api=(action,data={})=>dispatch({project,action,...data})
const command=(bin,args,input)=>execFileSync(bin,args,{encoding:'utf8',input,windowsHide:true,timeout:240000})
const cli=(...args)=>command(process.execPath,['manager.mjs',...args])
const agent=data=>JSON.parse(command('docker',['exec',group+'-harness-1','envtool','--package',JSON.stringify(data)]))
const graph=projectServices(project)
for(const [key,service] of Object.entries(graph.services)){
  service.image=(process.env.TEST_IMAGE_PREFIX||'harness-sandbox-')+key
  service.pull_policy='never'
}
const compose=(...args)=>command('docker',['compose','-p',group,'-f','compose.yaml','-f','-',...args],JSON.stringify(graph))
const box='excel'
const info=()=>api('packageInfo',{box})
try{
  await assert.rejects(api('packagePolicy',{box,policy:{install:'ask'}}))
  await api('packagePolicy',{box,policy:{install:'ask'},confirm:true})
  graph.services.harness.environment=projectServices(project).services.harness.environment
  compose('up','--no-deps','--no-build','--wait','--wait-timeout','120','excel-tools')
  compose('up','--no-deps','--no-build','--wait','--wait-timeout','120','harness')
  const listing=await info()
  assert(listing.online,listing.error)
  assert(listing.packages.some(p=>p.name.toLowerCase()==='openpyxl'))
  const request={box,manager:'pip',action:'install',packages:['ruff']}
  const queued=agent(request)
  assert.equal(queued.status,'pending')
  assert.equal((await info()).requests[0].id,queued.id)
  assert.throws(()=>cli('programs','approve',queued.id))
  cli('snapshot','storage',join(tmp,'storage'))
  const {id}=await api('packageDecide',{id:queued.id,request,approve:true,snapshot:true,confirm:true})
  for(let n=0;n<600&&operations.get(id).code===null;n++)await sleep(200)
  assert.equal(operations.get(id).code,0,operations.get(id).output)
  assert.equal(agent({requestId:queued.id}).status,'approved')
  assert.equal(JSON.parse(cli('snapshot','list')).items.length,1)
  assert((await info()).packages.some(p=>p.name==='ruff'&&p.managed))
  const remove=agent({...request,action:'remove'})
  cli('programs','reject',remove.id,'--yes')
  assert.equal(agent({requestId:remove.id}).status,'rejected')
  cli('programs','run',box,'remove','pip','ruff','--yes')
  assert(!(await info()).packages.some(p=>p.name==='ruff'&&p.managed))
  await api('packageProfile',{profile:'office',confirm:true})
  assert(projectServices(project).services['office-tools'])
  console.log('OK · Excel, owner UI and CLI, approval, snapshot, install, rejection and removal')
}finally{
  compose('down','--volumes')
  rmSync(tmp,{recursive:true,force:true})
}
