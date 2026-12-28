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
  await assert.rejects(call({action:'profile',key,sessionId:b,value:'stories'}))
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
  const temp='disposable'
  const created=await call({action:'create',key:temp})
  const ws=created.spaces.find(s=>s.key===temp)
  const first=(await call({action:'chat',key:temp,title:'Первый'})).created
  const second=(await call({action:'chat',key:temp,title:'Второй'})).created
  await call({action:'profile',key:temp,value:'dialog'})
  await call({action:'profile',key:temp,sessionId:first,value:'code'})
  const drop={action:'deleteSpace',key:temp,workspaceId:ws.id}
  await assert.rejects(call({...drop,key:''}))
  await assert.rejects(call({...drop,key:'../report'}))
  await assert.rejects(call({...drop,workspaceId:row.id}))
  await assert.rejects(call({action:'deleteChat',key:temp,sessionId:a}))
  const shared=ws.path+'/tools/node/shared.txt'
  run('touch',shared)
  const del={action:'deleteChat',key:temp,sessionId:first}
  const task=tool('--space',temp,'--session',first,'run','--background','node','sleep','--','2')
  await assert.rejects(call(del),/заданий/)
  await assert.rejects(call(drop),/заданий/)
  tool('wait',task.id)
  const after=await call(del)
  assert.deepEqual(after.spaces.find(s=>s.key===temp).chats.map(c=>c.id),[second])
  await assert.rejects(call(del))
  run('test','-f',shared)
  run('ln','-s',row.path,ws.path+'/outside')
  const removed=await call(drop)
  assert.ok(!removed.spaces.some(s=>s.key===temp))
  run('test','!','-e',ws.path)
  run('test','!','-e','/home/node/workspace/tools/node/spaces/'+temp)
  run('test','-f',row.path+'/tools/node/share.txt')
  for(const id of [first,second]){
    run('test','!','-e','/home/node/.dsh/sessions/--home-node-workspace-spaces-'+temp+'--/'+id)
    run('test','!','-e','/home/node/.dsh/storages/session_projcache/sessions/'+id+'.json')
  }
  const replacement=(await call({action:'create',key:temp})).spaces.find(s=>s.key===temp)
  assert.equal(replacement.profile,'default')
  assert.deepEqual(replacement.chats,[])
  await assert.rejects(call(drop))
  await call({...drop,workspaceId:replacement.id})
  const rootChat=(await call({action:'chat',key:'',title:'Временный чат'})).created
  const rootAfter=await call({action:'deleteChat',key:'',sessionId:rootChat})
  assert.ok(rootAfter.spaces.some(s=>s.key===''&&!s.chats.some(c=>c.id===rootChat)))
  console.log('OK · native DSH chats, workspace files, jobs, settings and permanent deletion')
}
