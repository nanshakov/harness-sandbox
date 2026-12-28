import http from 'node:http'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {authorize} from '../system/access.mjs'
import {config,dir} from '../system/host.mjs'

const project='p-'+ '1'.repeat(24)
for(const role of ['admin','user']){
  const account={project,role}
  for(const action of ['listPaths','shutdown','import','build','snapshotStorage','mobile','cookieLoad','snapshotImport','snapshotClone','test','clear-cache']){
    assert.throws(()=>authorize(account,{project,action}),{status:403})
  }
  assert.throws(()=>authorize(account,{action:'save',key:'workspace',project}),{status:403})
  assert.throws(()=>authorize(account,{action:'jobs',project:'default'}),{status:404})
  assert.equal(authorize(account,{action:'jobs',project}),project)
}
console.log('OK · project ownership and denied host actions')
if(process.argv.includes('--live')){
  const {origin}=config()
  assert.equal(new URL(origin).hostname,'127.0.0.1','Live test requires the local demo installation')
  const passwords=readFileSync(join(dir,'test-users.txt'),'utf8').trim().split(/\r?\n/).map(x=>x.split(' '))
  async function request(url,account,input,status=200,extra={}){
    const headers={origin,'content-type':'application/json',...extra}
    if(account)Object.assign(headers,{cookie:account.cookie,Authorization:'Bearer '+account.csrf})
    const res=await fetch(origin+url,{method:input?'POST':'GET',headers,body:input?JSON.stringify(input):undefined})
    const data=await res.json()
    assert.equal(res.status,status,url+' · '+(data?.error||''))
    if(url==='/auth/login')return {...data,cookie:res.headers.get('set-cookie').split(';')[0]}
    return data
  }
  const login=([login,password])=>request('/auth/login',null,{login,password})
  const api=(u,action,input={},code=200)=>request('/api',u,{project:u.project,action,...input},code)
  const [admin,user,again]=await Promise.all([...passwords,passwords[1]].map(login))
  try{
    assert.equal(user.project,again.project)
    assert.notEqual(admin.project,user.project)
    assert.equal(admin.role,'admin')
    assert.equal(user.role,'user')
    await request('/api',null,{action:'overview'},401)
    await request('/api',user,{action:'overview',project:user.project},403,{origin:'https://invalid.example'})
    await request('/admin',user,{action:'list'},403)
    await request('/admin',user,{action:'llmList'},403)
    const registry=await request('/admin',admin,{action:'llmList'})
    assert.ok(registry.providers.some(p=>p.id==='strata'))
    assert.ok(registry.providers.every(p=>!('credential' in p)))
    await api(user,'llmCatalog',{project:admin.project},404)
    const choices=await api(user,'llmCatalog')
    assert.ok(choices.models.every(m=>!('url' in m)&&!('credential' in m)))
    await api(user,'llmChoose',{confirm:true,input:{model:'unauthorized'}},403)
    await request('/admin',admin,{action:'list'})
    await api(user,'operation',{id:crypto.randomUUID()},404)
    await api(admin,'overview',{project:user.project},404)
    await api(user,'save',{key:'limits',confirm:true},403)
    await api(user,'spaces',{input:{action:'inbox'}},403)
    // Login schedules a cold start. File operations return 409 while either stack is starting.
    for(const u of [admin,user]){
      const deadline=Date.now()+300000
      for(;;){
        const info=await api(u,'overview')
        if(!info.system.busy&&info.up)break
        assert.ok(info.system.status!=='failed'&&Date.now()<deadline,info.error||'Project not ready')
        await new Promise(resolve=>setTimeout(resolve,2000))
      }
    }
    await request('/files',user,{project:admin.project,action:'list',box:'harness',parts:[]},404)
    await request('/upload',user,{},404,{'x-destination':encodeURIComponent(JSON.stringify({project:admin.project}))})
    await request('/skill-zip',admin,{},404,{'x-project':user.project})
    for(const u of [admin,user]){
      const info=await api(u,'overview')
      assert.deepEqual(info.projects,[u.project])
      assert.equal(info.up,true)
      const spaces=await api(u,'spaces',{input:{action:'list'}})
      assert.equal(spaces.folder,null)
      const snapshots=await api(u,'snapshotList')
      assert.equal(snapshots.managed,true)
      assert.ok(snapshots.items.every(m=>m.project===u.project))
      const op=await api(u,'open')
      assert.equal(new URL(op.url).hostname,u.project+'.localhost')
      assert.ok(!op.url.includes('token='))
      const consume=()=>new Promise((resolve,reject)=>{
        const body=new URLSearchParams({code:op.code}).toString()
        const req=http.request(origin+'/__enter',{method:'POST',headers:{origin,host:new URL(op.url).host,'content-length':Buffer.byteLength(body)}},res=>{
          res.resume()
          resolve(res.statusCode)
        })
        req.on('error',reject)
        req.end(body)
      })
      assert.equal(await consume(),303)
      assert.equal(await consume(),403)
    }
    await request('/auth/logout',again,{})
    await api(again,'overview',{},401)
    await api(user,'overview')
    console.log('OK · concurrent sessions, two real Compose projects, auth, files, skills, snapshots')
  }finally{
    await Promise.all([admin,user].map(u=>request('/auth/logout',u,{})))
  }
}
