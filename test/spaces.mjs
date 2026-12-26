import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { exchange } from '../spaces.mjs'
import { customize } from '../runtime/generation.mjs'

export async function testSpaces(container) {
  assert.match(container,/^harness-plugin-test-[\da-f-]+-harness-1$/)
  const call=input=>exchange(container,input)
  const run=(...args)=>execFileSync('docker',['exec',container,...args],{encoding:'utf8',windowsHide:true})
  const tool=(...args)=>JSON.parse(run('envtool',...args))
  const key='report'
  for(const key of ['report','unrelated'])await call({action:'create',key})
  await assert.rejects(call({action:'create',key:'../oops'}))
  await assert.rejects(call({action:'create',key}))
  const a=(await call({action:'chat',key,title:'Подготовка'})).created
  const b=(await call({action:'chat',key,title:'Сводка'})).created
  assert.ok(a && b && a!==b)
  const data=readFileSync(new URL('../docs/examples/table-report.zip',import.meta.url)).toString('base64')
  await assert.rejects(call({action:'install',data:'AA=='}))
  await call({action:'install',data})
  await assert.rejects(call({action:'install',data}))
  const name='table-report'
  await call({action:'skill',key,name,value:'on'})
  await call({action:'skill',key,sessionId:a,name,value:'off'})
  await call({action:'profile',key,value:'code'})
  const legacy=await call({action:'profile',key,sessionId:b,value:'stories'})
  assert.equal(legacy.spaces.find(x=>x.key===key).chats.find(c=>c.id===b).profile,'dialog')
  const result=await call({action:'profile',key,sessionId:b,value:'dialog'})
  assert.deepEqual(Object.keys(result.presets),['code','dialog'])
  const item=result.catalog[0]
  assert.deepEqual((await call({action:'revoke',id:item.id})).spaces.find(x=>x.key===key).enabled,[])
  await call({action:'revoke',id:item.id})
  const row=result.spaces.find(x=>x.key===key)
  assert.equal(row.chats.find(x=>x.id===a).title,'Подготовка')
  assert.deepEqual(row.chats.find(x=>x.id===a).enabled,[])
  assert.deepEqual(row.chats.find(x=>x.id===b).enabled,[name])
  assert.equal(row.chats.find(x=>x.id===b).profile,'dialog')
  assert.equal(row.chats.find(x=>x.id===a).profile,'code')
  assert.deepEqual(result.spaces.find(x=>x.key==='unrelated').enabled,[])
  const encoded=Buffer.from(JSON.stringify({...result.presets.code,model:'fake'})).toString('base64url')
  const body=JSON.parse(await customize([Buffer.from('{"model":"test","stream":true}')],encoded,1024))
  assert.equal(body.model,'test')
  assert.ok(body.stream && body.temperature===0.25)
  const active=['--space',key,'--session',a]
  const write=tool(...active,'node','sh','--','-c','pwd && echo ok > share.txt')
  assert.match(write.stdout,/\/work\/spaces\/report/)
  assert.equal(write.sessionId,a)
  assert.equal(run('cat',row.path+'/tools/node/share.txt').trim(),'ok')
  assert.equal(tool('--space',key,'--session',b,'node','cat','--','share.txt').stdout.trim(),'ok')
  assert.equal(tool('--space','unrelated','node','sh','--','-c','test ! -e share.txt').exitCode,0)
  const bg=tool(...active,'run','--background','python','pwd')
  assert.equal(tool('wait',bg.id).space,key)
  assert.equal(tool(...active,'jobs').length,1)
  assert.equal(tool('--space',key,'--session',b,'jobs').length,0)
  assert.equal(tool('logs',bg.id).stdout.trim(),'/work/spaces/report')
  console.log('OK · native DSH chats, workspace files, jobs, skill and generation inheritance')
}
