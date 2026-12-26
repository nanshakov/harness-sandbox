// End-to-end owner approval in an offline, disposable project. No model or user mounts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const tmp=mkdtempSync(join(tmpdir(),'hs-create-'))
const project='create-'+randomUUID().slice(0,8)
const group='harness-sandbox-'+project
for(const [key,file] of Object.entries({BOX_NETWORK:'network.json',BOX_ENVIRONMENTS:'env.json',BOX_SNAPSHOT_STATE:'state',
  BOX_PACKAGE_STATE:'policy',BOX_WORKSPACE_CONFIG:'mounts.json'}))process.env[key]=join(tmp,file)
process.env.BOX_PROJECT=project
writeFileSync(process.env.BOX_NETWORK,JSON.stringify({mode:'off',domains:[]}))
writeFileSync(process.env.BOX_ENVIRONMENTS,JSON.stringify({node:{target:'node-worker'}}))
writeFileSync(process.env.BOX_WORKSPACE_CONFIG,'{}')
const {dispatch,operations}=await import('../panel/actions.mjs')
const {projectServices}=await import('../environments.mjs')
const api=(action,data={})=>dispatch({project,action,...data})
const command=(bin,args,input)=>execFileSync(bin,args,{encoding:'utf8',input,windowsHide:true,timeout:240000})
const agent=data=>JSON.parse(command('docker',['exec',group+'-harness-1','envtool','--package',JSON.stringify(data)]))
let graph=projectServices(project)
for(const [key,service] of Object.entries(graph.services)){
  service.image=(process.env.TEST_IMAGE_PREFIX||'harness-sandbox-')+key
  service.pull_policy='never'
}
const compose=(...args)=>command('docker',['compose','-p',group,'-f','compose.yaml','-f','-',...args],JSON.stringify(graph))
const box='harness'
const info=()=>api('packageInfo',{box})
try{
  for(const key of ['node-tools','harness'])compose('up','--no-deps','--no-build','--wait','--wait-timeout','120',key)
  const request={box,action:'create',name:'viz',base:'python',purpose:'Build a diagram',packages:process.env.TEST_APT?['graphviz']:[]}
  const decide=(pending,approve=true)=>api('packageDecide',{id:pending.id,request:pending.request,approve,confirm:true})
  const wait=async({id},expected=0)=>{
    for(let n=0;n<3600&&operations.get(id).code===null;n++)await sleep(250)
    const op=operations.get(id)
    assert.equal(op.code,expected,op.output)
  }
  const rejected=agent({...request,name:'skip'})
  assert.equal(rejected.status,'pending')
  await wait(await decide({id:rejected.id,request:{...request,name:'skip'}},false))
  assert.equal(agent({requestId:rejected.id}).status,'rejected')
  const queued=agent(request)
  assert.equal(queued.status,'pending')
  const pending=(await info()).requests.find(q=>q.id===queued.id)
  assert.deepEqual(pending.request,request)
  await assert.rejects(api('packageDecide',{id:pending.id,request,approve:true}))
  await wait(await decide({...pending,request:{...request,base:'office'}}),1)
  assert.equal(agent({requestId:queued.id}).status,'pending')
  const envtool=(...args)=>command('docker',['exec',group+'-harness-1','envtool',...args])
  const job=JSON.parse(envtool('run','--background','node','sleep','--','90'))
  assert(job.id)
  await wait(await decide(pending),1)
  assert.equal(agent({requestId:queued.id}).status,'pending')
  assert(!projectServices(project).services['viz-tools'])
  envtool('cancel',job.id)
  await sleep(500)
  await wait(await decide(pending))
  assert.equal(agent({requestId:queued.id}).status,'approved')
  assert(projectServices(project).services['viz-tools'])
  assert(!projectServices(project+'b').services['viz-tools'])
  const execute=(...args)=>envtool('viz',...args)
  assert.match(execute('python','--','--version'),/Python 3/)
  if(process.env.TEST_APT)assert.match(execute('dot','--','-V'),/graphviz/i)
  console.log('OK · approval, rejection, project isolation, worker RPC',request.packages)
}finally{
  graph=projectServices(project)
  compose('down','--volumes','--remove-orphans')
  const images=command('docker',['image','ls','--format','{{.Repository}}:{{.Tag}}']).trim().split(/\r?\n/).filter(t=>t.startsWith('localhost/harness-packages/'+project+'/viz:')||t===group+'-viz-tools:latest')
  if(images.length)command('docker',['image','rm',...images])
  rmSync(tmp,{recursive:true,force:true})
}
