import assert from 'node:assert/strict'
import http from 'node:http'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'
import {dir,defaultModel} from '../system/host.mjs'
import {queueKey} from '../system/plan.mjs'
import {seedModels} from '../system/db.mjs'
import {providerRegistry,scopeOf,effective} from '../system/providers.mjs'
import {baseURL,completion,meter,vault} from '../system/provider-http.mjs'
import {modelQueue} from '../system/model-queue.mjs'

const secret=randomBytes(32),box=vault(secret)
const token='only-for-local-tests',url='https://example.test/v1'
const sealed=box.seal(token,'id',url)
assert.equal(box.open(sealed,'id',url),token)
assert.throws(()=>box.open(sealed,'id',url+'2'),{status:503})
assert.equal(baseURL(url+'/'),url)
for(const raw of ['http://example.test','http://192.168.1.1','https://169.254.169.254','https://u:p@localhost',url+'?a=1',url+'#a']){
  assert.throws(()=>baseURL(raw,true),{status:400})
}
assert.deepEqual(scopeOf({}),['*',''])
assert.deepEqual(scopeOf({key:''}),['',''])
assert.throws(()=>scopeOf({sessionId:'a'}))
assert.throws(()=>scopeOf({key:'../other'}))
const chat={key:'docs',sessionId:'msg-a'}
const config={preferred:'strata',choices:[{workspace:'*',chat:'',model:'project'},{workspace:'docs',chat:'',model:'ws'},{workspace:'docs',chat:'msg-a',model:'chat'}]}
assert.deepEqual([effective(config),effective(config,'docs'),effective(config,...scopeOf(chat))],['project','ws','chat'])
const input={messages:[{role:'user',content:'test'}],stream:true,model:'other',top_k:20,max_tokens:4000}
const external={remote_id:'demo',context_tokens:8192,output_tokens:256,stream_usage:true,completion_limit:true}
const adjusted=completion(external,input,()=>500)
assert.equal(adjusted.max_completion_tokens,256)
assert.equal(adjusted.model,'demo')
assert.equal(adjusted.top_k,undefined)
assert.equal(adjusted.max_tokens,undefined)
assert.equal(adjusted.stream_options.include_usage,true)
assert.throws(()=>completion(external,input,()=>8200),{status:413})
assert.equal(completion({provider:'strata',remote_id:'local'},input).top_k,20)
const usage={prompt_tokens:7,completion_tokens:3,total_tokens:10}
const stream='data: {"choices":[]}\r\n\r\ndata: '+JSON.stringify({usage})+'\n\ndata: [DONE]\n\n'
const parser=meter(true)
for(const char of stream)parser.write(Buffer.from(char))
assert.deepEqual(parser.finish(),{input:7,output:3,total:10})
assert.equal(meter(false).finish(),null)
console.log('OK · credentials, URL policy, model inheritance, request limits, SSE usage')

if(process.argv.includes('--live'))await integration()

async function integration(){
  // All fixtures, including users, live in a unique PostgreSQL schema. No model is started.
  const schema='test_llm_'+randomBytes(12).toString('hex')
  const client=new pg.Client({host:'127.0.0.1',port:55432,user:'postgres',database:'harness',
    password:readFileSync(join(dir,'db.secret'),'utf8').trim()})
  await client.connect()
  const query=async (sql,params)=>(await client.query(sql,params)).rows
  const one=async (...args)=>(await query(...args))[0]
  const db={query,one,transaction:async fn=>{
    await query('BEGIN')
    try{const result=await fn(query);await query('COMMIT');return result}
    catch(e){await query('ROLLBACK');throw e}
  }}
  const requests=[]
  let hold=false,release,queue,created=false
  const fake=http.createServer(async(req,res)=>{
    const parts=[]
    for await(const part of req)parts.push(part)
    const body=parts.length?JSON.parse(Buffer.concat(parts)):null
    requests.push({url:req.url,headers:req.headers,body})
    if(req.headers.authorization!=='Bearer '+token)return res.writeHead(401).end(token)
    if(req.url==='/v1/models')return res.end(JSON.stringify({data:[{id:'demo'},{id:token}]}))
    if(req.url!=='/v1/chat/completions'||body.model!=='demo')return res.writeHead(400).end(token)
    if(hold)await new Promise(ok=>{release=ok})
    if(body.stream){
      res.writeHead(200,{'content-type':'text/event-stream'})
      res.write(stream.slice(0,43))
      return res.end(stream.slice(43))
    }
    res.end(JSON.stringify({choices:[{message:{content:'OK'}}],usage}))
  })
  const until=async condition=>{
    for(let i=0;i<200;i++){if(await condition())return;await wait(15)}
    throw Error('Timed out waiting for fixture')
  }
  try{
    await query('CREATE SCHEMA '+schema)
    created=true
    await query('SET search_path TO '+schema)
    await query(readFileSync(new URL('../system/schema.sql',import.meta.url),'utf8').replace(/^GRANT .*$/gm,''))
    await seedModels(client)
    await seedModels(client)
    const [admin,user]=await query("INSERT INTO users(login,login_key,password_hash,role) VALUES ('a','a','unused','admin'),('b','b','unused','user') RETURNING id,role")
    const project='p-'+randomBytes(12).toString('hex')
    await query("INSERT INTO releases(manifest,title) VALUES('{}','test')")
    await query("INSERT INTO projects(key,owner_id,tools,status,desired) VALUES ($1,$2,'{}','ready',1)",[project,user.id])
    fake.listen(0,'127.0.0.1')
    await once(fake,'listening')
    const address='http://127.0.0.1:'+fake.address().port+'/v1'
    const registry=providerRegistry(db,{secret,localKey:()=>{throw Error('Strata must not be used')}})
    const command=d=>registry.admin(admin,d)
    await assert.rejects(registry.admin(user,{action:'llmList'}),{status:403})
    const local=await registry.resolve(project,'*','')
    assert.equal(local.remote_id,defaultModel())
    assert.equal(local.provider,'strata')
    const settings={action:'llmProvider',url:address,name:'Mock',slots:1,timeout_s:10,enabled:true}
    const {id}=await command({...settings,key:token})
    const {id:model}=await command({...external,provider:id,enabled:true,action:'llmModel'})
    const list=await command({action:'llmList'})
    assert.ok(list.providers.find(p=>p.id===id).has_key)
    assert.ok(!JSON.stringify(list).includes(token))
    assert.ok(!(await one('SELECT credential FROM llm_providers WHERE id=$1',[id])).credential.includes(token))
    await command({...settings,id,version:1,key:''})
    await assert.rejects(command({...settings,id,version:1}),{status:409})
    await assert.rejects(command({...settings,id,version:2,url:address+'/other'}),{status:400})
    assert.deepEqual((await command({action:'llmProbe',id})).ids,['demo'])
    assert.equal((await command({action:'llmProbe',id,model})).tested,true)
    assert.equal(requests.length,2)
    assert.equal(requests[1].body.messages[0].content,'Reply with OK.')
    const grant={action:'llmAccess',id:user.id,allowed:['strata',model],preferred:'strata',allow_external:true}
    await assert.rejects(registry.choose(user.id,{model,confirmExternal:true}),{status:403})
    await assert.rejects(command({...grant,preferred:model}),{status:409})
    await command(grant)
    await assert.rejects(registry.choose(user.id,{model}),{status:409})
    await registry.choose(user.id,{key:chat.key,model,confirmExternal:true})
    await registry.choose(user.id,{...chat,model:'strata'})
    assert.equal((await registry.resolve(project,...scopeOf(chat))).id,'strata')
    await registry.choose(user.id,{...chat,model:null,confirmExternal:true})
    assert.equal((await registry.resolve(project,...scopeOf(chat))).id,model)
    assert.equal((await registry.resolve(project,'','')).id,'strata')
    assert.deepEqual((await registry.catalog(admin.id)).models.map(m=>m.id),['strata'])
    queue=modelQueue(db,0,'127.0.0.1',registry)
    await queue.listen()
    const base='http://127.0.0.1:'+queue.server.address().port+'/v1'
    const post=()=>fetch(base+'/chat/completions',{method:'POST',headers:{authorization:'Bearer '+queueKey(project),
      'x-harness-scope':Buffer.from(JSON.stringify(chat)).toString('base64url')},body:JSON.stringify(input)})
    assert.equal((await fetch(base+'/models')).status,403)
    hold=true
    const first=post()
    await until(()=>release)
    const next=post()
    await until(()=>queue.stats(project).waiting===1)
    await command({...grant,allowed:['strata'],allow_external:false})
    hold=false
    release()
    assert.equal(await (await first).text(),stream)
    assert.equal((await next).status,403)
    assert.equal((await post()).status,403)
    assert.equal(requests.length,3)
    assert.equal(requests[2].headers['x-harness-scope'],undefined)
    assert.equal(requests[2].body.model,'demo')
    assert.equal(requests[2].body.max_completion_tokens,256)
    const totals=(await command({action:'llmList'})).totals
    assert.deepEqual(totals.map(r=>Number(r.total)),[10,10])
    await command(grant)
    await command({...settings,id,version:2,key:'invalid'})
    const failed=await post()
    assert.equal(failed.status,502)
    assert.ok(!(await failed.text()).includes(token))
    await command({...settings,id,version:3,enabled:false})
    assert.equal((await post()).status,403)
    assert.equal(requests.length,4)
    console.log('OK · PostgreSQL, admin access, mock discovery, test, queue, live revocation, redaction and usage')
  }finally{
    release?.()
    for(const server of [queue?.server,fake])if(server?.listening){
      server.closeAllConnections()
      await new Promise(resolve=>server.close(resolve))
    }
    try{if(created)await query('DROP SCHEMA '+schema+' CASCADE')}finally{await client.end()}
  }
}
