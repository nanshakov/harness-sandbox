import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'

const root = mkdtempSync(join(tmpdir(),'sandbox-project-'))
for (const key of ['SNAPSHOT_STATE','WORKSPACE_CONFIG','ENVIRONMENTS','NETWORK','PACKAGE_STATE','ROUTING_DIR'])
  process.env['BOX_'+key] = join(root,key)
writeFileSync(process.env.BOX_ENVIRONMENTS, JSON.stringify({node:{target:'node-worker'},browser:{target:'browser-worker'}}))
writeFileSync(process.env.BOX_NETWORK, JSON.stringify({mode:'public',domains:[]}))
writeFileSync(process.env.BOX_WORKSPACE_CONFIG, '{}')
const { composePlan, environments } = await import('../environments.mjs')
const { state, saveState, composeName, locked } = await import('../snapshots/state.mjs')
const { configure, repository, saveManifest, inventory, candidates, lookup } = await import('../snapshots/catalog.mjs')
const { savePolicy } = await import('../package-settings.mjs')
const { setRouting } = await import('../routing.mjs')
const { operationArgs } = await import('../package-manager.mjs')
const { validatePackageRequest: validate, creationBases } = await import('../runtime/packages.mjs')
const { packagePolicy, decision } = await import('../runtime/package-policy.mjs')
try {
  const request = {box:'harness',action:'create',name:'viz',base:'python',purpose:'Graphs',packages:['graphviz']}
  for (const base of creationBases) assert.equal(validate({...request,base}).base,base)
  for (const patch of [{box:'node'},{name:'jobs'},{name:'constructor'},{name:'../viz'},{name:'Viz'},
    {purpose:' '},{purpose:'text\nline'},{base:'external'},{image:'custom'},{mounts:[]},{network:true},
    {packages:['--help']},{packages:['jq','jq']},{packages:'jq'}]) assert.throws(()=>validate({...request,...patch}))
  assert.equal(decision(request,packagePolicy({})),'ask')
  assert.equal(decision(request,packagePolicy({system:'deny'})),'deny')
  assert.throws(()=>packagePolicy({system:'auto'}))
  const approval = {request,id:randomUUID(),confirm:true,approve:true}
  assert.throws(()=>operationArgs('packageRun',approval))
  assert.throws(()=>operationArgs('packageDecide',{...approval,snapshot:true}))
  assert.throws(()=>operationArgs('packageDecide',{...approval,confirm:false}))
  assert.equal(operationArgs('packageDecide',approval)[1],'dispatch')
  const project='studio'
  const extra={viz:{target:'python-worker'},ui:{target:'node-worker'}}
  const volume=composeName(project)+'_snap-123-viz-work'
  const data={...state(project),environments:extra,volumes:{viz:volume},images:{'viz-tools':'revision:local'}}
  await locked(async()=>{
    await assert.rejects(locked(()=>assert.fail('second writer')))
    saveState(project,data)
  })
  setRouting(project,true)
  const plan=composePlan(project)
  assert.equal(plan.services.harness.environment.ROUTING_NODE_BOXES,'node,ui')
  assert.equal(plan.services['browser-tools'].environment.BOX_WEB_SOURCES,'node,ui')
  assert.equal(plan.services['viz-tools'].image,'revision:local')
  assert.equal(plan.volumes['viz-work'].name,volume)
  assert(!composePlan(project,{action:'build'}).services['viz-tools'].image)
  assert(!composePlan('other').services['viz-tools'])
  assert(!plan.services['viz-tools'].environment.BOX_PYPI_PROXY)
  assert(!plan.services['ui-tools'].environment.BOX_PACKAGE_PROXY)
  assert(plan.services['node-tools'].environment.BOX_PACKAGE_PROXY)
  savePolicy(project,environments(project),'ui',{network:true})
  assert(composePlan(project).services['ui-tools'].environment.BOX_PACKAGE_PROXY)
  saveState(project,{...data,volumes:{viz:'foreign_volume'}})
  assert.throws(()=>composePlan(project))
  saveState(project,{...data,environments:{node:{target:'media-worker'}}})
  assert.throws(()=>environments(project))
  assert.throws(()=>configure(process.env.BOX_SNAPSHOT_STATE))
  configure(join(root,'backups'))
  const dir=repository()
  const make=(days,protect=false)=>{
    const item={id:randomUUID(),name:'report',note:'',project,targets:['viz'],scope:'viz',protected:protect,
      created:new Date(Date.now()-days*86400000).toISOString(),bytes:0,parent:null,version:1,images:{},
      options:{full:false,images:false,cache:false,history:false,chats:false}}
    mkdirSync(join(dir,item.id))
    saveManifest(join(dir,item.id),item)
    return item
  }
  const head=make(3), old=make(4), pinned=make(5,true)
  const list=inventory(dir)
  assert.equal(list.length,3)
  assert.equal(lookup(dir,project,pinned.id).protected,true)
  assert.throws(()=>lookup(dir,'other',old.id))
  assert.deepEqual(candidates(list,{viz:head.id},{keep:1,days:2}).map(x=>x.id),[old.id])
  saveManifest(join(dir,old.id),{...old,targets:['viz','viz']})
  assert.throws(()=>inventory(dir))
  console.log('OK · approval, Compose, network, snapshots and retention')
} finally { rmSync(root,{recursive:true,force:true}) }
