import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'

const tmp=mkdtempSync(join(tmpdir(),'panel-check-'))
process.env.BOX_ROUTING_DIR=join(tmp,'routing')
process.env.BOX_NETWORK=join(tmp,'network.json')
process.env.BOX_WORKSPACE_CONFIG=join(tmp,'mounts.json')
process.env.BOX_COOKIE_FILE=join(tmp,'example.json')
writeFileSync(process.env.BOX_NETWORK,JSON.stringify({mode:'off',domains:[]}))
writeFileSync(process.env.BOX_COOKIE_FILE,JSON.stringify({lab:{example:{cookies:[{name:'a',value:'synthetic'}]}}}))
const {startPanel}=await import('../panel/server.mjs')
const {toolServices}=await import('../environments.mjs')
const {builderInfo}=await import('../builder/manager.mjs')
const {server,url,token}=await startPanel(0)
const origin=new URL(url).origin
const request=(action,data={},headers={})=>fetch(url+'api',{method:'POST',
  headers:{origin,authorization:'Bearer '+token,'content-type':'application/json',...headers},
  body:JSON.stringify({project:'lab',action,...data})})
async function ok(action,data){
  const res=await request(action,data)
  const value=await res.json()
  assert.equal(res.status,200,value.error)
  return value
}
try{
  assert.equal((await builderInfo('lab','harness')).systemSupported,false)
  assert.equal(server.address().address,'127.0.0.1')
  assert.equal((await fetch(url)).status,200)
  const docs=url+'docs/Testing.md'
  assert.equal((await fetch(docs)).status,403)
  const guide=await fetch(docs,{headers:{'Sec-Fetch-Site':'same-origin'}})
  assert.equal(guide.status,200)
  assert.match(await guide.text(), /test\/coverage\.mjs/)
  assert.equal((await fetch(url+'browser-cookies.local.json')).status,404)
  assert.equal((await request('settings',{key:'limits'},{authorization:''})).status,403)
  assert.equal((await request('settings',{key:'limits'},{origin:'https://example.org'})).status,403)
  assert.equal((await request('settings',{key:'limits'},{origin:''})).status,403)
  for(const [action,data] of [
    ['settings',{key:'../manager.mjs'}],['model',{}],['stop',{}],['clear-cache',{}],['apply-wsl',{}],
    ['test',{confirm:true,test:'../../x'}],['test',{confirm:true,test:'smoke --model'}],
    ['powershell',{confirm:true}],['status',{project:'x;other'}],
    ['run',{confirm:true,box:'node',command:'not a command',timeout:'',args:[]}],
  ]) assert.equal((await request(action,data)).status,400)
  const browse={path:tmp,mode:'either',initial:true,filter:'вход'}
  mkdirSync(join(tmp,'Вход 1'))
  writeFileSync(join(tmp,'Вход.txt'),'content')
  assert.equal((await request('listPaths',browse,{authorization:''})).status,403)
  assert.equal((await request('listPaths',{...browse,path:'relative'})).status,400)
  const paths=await ok('listPaths',browse)
  assert.deepEqual(paths.entries,[{name:'Вход 1',kind:'dir'},{name:'Вход.txt',kind:'file'}])
  assert.equal((await ok('listPaths',{...browse,initial:false,mode:'directory'})).total,1)
  assert.equal((await ok('listPaths',{...browse,initial:false,page:1})).entries.length,0)
  assert.equal((await ok('listPaths',{...browse,path:join(tmp,'Вход.txt')})).path,tmp)
  assert.deepEqual(await ok('blocks'),['example'])
  const route=await ok('settings',{key:'routing'})
  assert.equal(route.value,false)
  assert.equal((await ok('save',{key:'routing',value:true,stamp:route.stamp})).value,true)
  assert.equal((await ok('settings',{key:'routing',project:'other'})).value,false)
  assert.equal((await request('save',{key:'routing',value:false,stamp:route.stamp})).status,400)
  const net=await ok('settings',{key:'network'})
  assert.equal((await request('save',{key:'network',value:{mode:'other'},stamp:net.stamp})).status,400)
  const updated=await ok('save',{key:'network',value:{mode:'allowlist',domains:['example.org']},stamp:net.stamp})
  assert.equal(updated.value.mode,'allowlist')
  assert.equal((await request('save',{key:'network',value:net.value,stamp:-1})).status,400)
  await ok('save',{key:'workspace',value:[{source:tmp,as:'test',mode:'ro'}],stamp:0})
  assert.equal((await ok('settings',{key:'workspace'})).value[0].as,'test')
  if(process.platform==='linux')assert.ok(toolServices({}).services.gateway.extra_hosts.includes('host.docker.internal:host-gateway'))
  const {id}=await ok('test',{test:'config',confirm:true})
  const signal=AbortSignal.timeout(30000)
  for(;;){
    signal.throwIfAborted()
    const op=await ok('operation',{id})
    if(op.code!==null){assert.equal(op.code,0,op.output);break}
    await sleep(100)
  }
  assert.equal((await request('operation',{id,project:'other'})).status,400)
  const cleanup={scope:'operations',id}
  const preview=await ok('cleanup',cleanup)
  assert.equal(preview.operations,1)
  assert.equal((await ok('cleanup',{...cleanup,days:7})).operations,0)
  assert.equal((await ok('cleanup',{...cleanup,project:'other'})).operations,0)
  assert.equal((await request('cleanup',{...cleanup,apply:true,before:preview.before})).status,400)
  assert.equal((await request('cleanup',{...cleanup,apply:true,confirm:true})).status,400)
  assert.equal((await ok('operation',{id})).code,0)
  const removed=await ok('cleanup',{...cleanup,apply:true,before:preview.before,confirm:true})
  assert.equal(removed.operations,1)
  assert.equal((await request('operation',{id})).status,400)
  assert.equal((await ok('cleanup',cleanup)).records,0)
  console.log('OK · '+process.platform+' · loopback, authentication, fixed actions, editor validation, project scope, background check')
}finally{
  server.close()
  rmSync(tmp,{recursive:true,force:true})
}
