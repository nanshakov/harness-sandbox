// Local Docker only. No project containers, model, bind mounts or live data.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp=mkdtempSync(join(tmpdir(),'panel-files-'))
process.env.BOX_SNAPSHOT_STATE=tmp
process.env.BOX_ENVIRONMENTS=join(tmp,'environments.json')
writeFileSync(process.env.BOX_ENVIRONMENTS,JSON.stringify({python:{target:'python-worker'}}))
const {startPanel}=await import('../panel/server.mjs')
const {composeName,saveState}=await import('../snapshots/state.mjs')
const project='fm-'+randomUUID().slice(0,8),group=composeName(project)
const harness=group+'_node-home',python=group+'_snap-'+randomUUID()+'-python-work'
const docker=(...args)=>execFileSync('docker',args,{windowsHide:true,encoding:'utf8'})
const created=[]
const {server,url,token}=await startPanel(0)
const origin=new URL(url).origin
const headers={origin,authorization:'Bearer '+token,'content-type':'application/json'}
const base={project,box:'harness',parts:['workspace'],revision:harness}
const call=(action,args={},extra={})=>fetch(url+'files',{method:'POST',headers:{...headers,...extra},
  body:JSON.stringify({...base,action,...args})})
const success=async res=>{
  const result=await res.json()
  assert.equal(res.status,200,result.error)
  return result
}
const upload=(name,body)=>fetch(url+'upload',{method:'POST',headers:{...headers,
  'content-type':'application/octet-stream','x-destination':encodeURIComponent(JSON.stringify({...base,parts:['workspace',name]}))},body})
try{
  for(const name of [harness,python]){
    docker('volume','create','--label','com.docker.compose.project='+group,name)
    created.push(name)
    docker('run','--rm','--pull=never','--network=none','-v',name+':/data','node:24-trixie-slim',
      'sh','-ec','cd /data && mkdir workspace && echo example > workspace/report.txt && ln -s /etc workspace/link && ln -s /etc/passwd workspace/pass && chown -R 1000:1000 .')
  }
  saveState(project,{volumes:{python}})
  assert.equal((await call('list',{},{authorization:''})).status,403)
  assert.equal((await call('list',{},{origin:'https://example.org'})).status,403)
  for(const parts of [['..'],['workspace/../'],['workspace','host'],['workspace','tools'],['workspace','link']])
    assert.equal((await call('list',{parts})).status,400)
  assert.equal((await call('preview',{parts:['workspace','pass']})).status,400)
  assert.equal((await call('list',{box:'gateway'})).status,400)
  assert.equal((await call('mkdir',{parts:['workspace','x'],revision:'stale'})).status,400)
  const worker=await success(await call('list',{box:'python',parts:[]}))
  assert.equal(worker.revision,python)
  const listing=await success(await call('list',{filter:'report'}))
  assert.equal(listing.entries[0].kind,'file')
  const parts=['workspace','report.txt']
  assert.equal(typeof (await success(await call('preview',{parts}))).text,'string')
  const ticket=await success(await call('ticket',{parts}))
  const get=()=>fetch(origin+ticket.url,{headers:{'sec-fetch-site':'same-origin'}})
  const response=await get()
  assert.equal(response.status,200)
  assert.match(response.headers.get('content-disposition'),/^attachment/)
  await response.arrayBuffer()
  assert.equal((await get()).status,400)
  await success(await call('mkdir',{parts:['workspace','Новая папка']}))
  const folders=await success(await call('list',{directories:true}))
  assert.deepEqual(folders.entries.map(e=>e.name),['Новая папка'])
  assert.equal((await upload('report.txt','conflict')).status,400)
  await success(await upload('Данные 1.bin',new Uint8Array(1024*1024)))
  await success(await upload('empty.txt',''))
  console.log('OK · isolated file manager, restored volume, permissions, preview, ticket and streaming uploads')
}finally{
  server.close()
  for(const name of created) docker('volume','rm',name)
  rmSync(tmp,{recursive:true,force:true})
}
