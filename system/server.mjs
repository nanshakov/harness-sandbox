import http from 'node:http'
import https from 'node:https'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {database,requireThat} from './db.mjs'
import {authentication,createUser} from './auth.mjs'
import {authorize,owned} from './access.mjs'
import {harnessProxy} from './harness-proxy.mjs'
import {modelQueue} from './model-queue.mjs'
import {providerRegistry,effective} from './providers.mjs'
import {lifecycle,info} from './projects.mjs'
import {candidate,releaseAction} from './catalog.mjs'
import {publishIndex,uploadSkill,changeSkill} from './skills.mjs'
import {resources} from '../panel/server.mjs'
import {dispatch,operations} from '../panel/actions.mjs'
import {fileManager} from '../panel/files.mjs'
import {spaceAction} from '../spaces.mjs'
import {readLimits} from '../runtime/limits.mjs'
import {root,dir,planFor,docker} from './host.mjs'
import {composeName,storagePath} from '../snapshots/state.mjs'
import {configure} from '../snapshots/catalog.mjs'
import {startSchedules} from '../snapshots/scheduler.mjs'

const L=readLimits()
async function body(req,zip=false){
  const max=zip?L.skillZipMiB*1024*1024:L.panelRequestKiB*1024
  requireThat(req.headers['content-type']===(zip?'application/octet-stream':'application/json'),'Проверьте тип запроса',415)
  const parts=[]
  let size=0
  for await(const part of req){
    size+=part.length
    requireThat(size<=max,'Слишком большой запрос',413)
    parts.push(part)
  }
  const bytes=Buffer.concat(parts)
  if(zip)return bytes
  let obj
  try{obj=JSON.parse(bytes.toString())}catch{requireThat(false,'Проверьте формат JSON',400)}
  requireThat(obj&&typeof obj==='object'&&!Array.isArray(obj),'Нужен объект',400)
  return obj
}
const safeUser=u=>({login:u.login,role:u.role,project:u.project,csrf:u.csrf,mustChange:u.must_change})
const assets=new Map(resources)
for(const name of ['session-ui.js','admin-ui.js','provider-ui.js','system.css'])assets.set('/'+name,[name,name.endsWith('css')?'text/css':'text/javascript'])
function serveAsset(req,res,base,settings){
  const [file,type]=assets.get(req.url)
  const doc=file.startsWith('../')
  let data=readFileSync(join(root,'panel',file))
  if(file==='index.html')data=data.toString().replace('<script type="module" src="/app.js">','<link rel="stylesheet" href="/system.css"><script type="module" src="/session-ui.js">')
  const target=base.protocol+'//*.'+settings.chatDomain+(base.port?':'+base.port:'')
  res.setHeader('content-security-policy',doc?
    "sandbox allow-scripts allow-popups; default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'":
    "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self' "+target)
  res.writeHead(200,{'content-type':type+'; charset=utf-8'})
  res.end(data)
}
export async function start(settings){
  const db=database(),base=new URL(settings.origin)
  const secure=base.protocol==='https:'
  requireThat(base.origin===settings.origin&&/^[a-z0-9.-]+$/.test(settings.chatDomain))
  requireThat(secure||(settings.listen==='127.0.0.1'&&base.hostname==='127.0.0.1'&&settings.chatDomain==='localhost'),'Для сетевого доступа нужен HTTPS')
  if(!storagePath())configure(join(dir,'archives'))
  await publishIndex(db)
  const files=new Map()
  const auth=authentication(db,secure,(id,token)=>{
    proxy.invalidate(id,token)
    for(const [sid,v] of files)if(v.id===id&&(!token||sid===token))files.delete(sid)
  })
  const proxy=harnessProxy(settings,auth,db)
  const models=providerRegistry(db)
  const queue=modelQueue(db,settings.modelPort,settings.modelListen,models)
  const deleting=new Set()
  const transferring=key=>[...files.values()].some(v=>v.key===key&&v.manager.busy())
  const life=lifecycle(db,settings,queue,proxy,key=>deleting.has(key)||transferring(key))
  let building=false,changingSkills=false
  async function admin(user,data){
    const {action,id}=data
    requireThat(user.role==='admin')
    if(action?.startsWith('llm'))return models.admin(user,data)
    if(action==='list'){
      const users=await db.query('SELECT u.id,u.login,u.role,u.disabled,u.last_login,p.key,p.tools,p.status,p.desired,p.applied,p.deadline,p.error FROM users u LEFT JOIN projects p ON p.owner_id=u.id ORDER BY u.login')
      const releases=await db.query('SELECT * FROM releases ORDER BY id DESC')
      const skills=await db.query('SELECT id,name,description,version,status,files FROM skill_versions ORDER BY created_at DESC')
      const events=await db.query('SELECT a.at,u.login,a.action,a.object FROM audit_events a LEFT JOIN users u ON a.actor=u.id ORDER BY a.id DESC LIMIT 40')
      const tasks=await db.query('SELECT id,project,kind,status,started,finished,reason FROM operations ORDER BY started DESC LIMIT 30')
      return {users:users.map(u=>({...u,...queue.stats(u.key)})),releases,skills,events,tasks,building}
    }
    if(action==='stats'){
      const rows=await db.query("SELECT key FROM projects WHERE status='ready'")
      const names=(await docker(['ps','--filter','name='+composeName('p-'),'--format','{{.Names}}'])).split(/\r?\n/)
        .filter(name=>rows.some(r=>name.startsWith(composeName(r.key)+'-')))
      if(!names.length)return []
      return (await docker(['stats','--no-stream','--format','{{json .}}',...names])).split(/\r?\n/).map(line=>{
        const {Name,MemUsage,CPUPerc}=JSON.parse(line)
        const key=rows.find(r=>Name.startsWith(composeName(r.key)+'-')).key
        return {key,service:Name.slice(composeName(key).length+1,-2),memory:MemUsage,cpu:CPUPerc}
      })
    }
    if(action==='create')return createUser(db,user.id,data)
    if(['reset','disable','enable','revoke','role'].includes(action)){
      const result=await auth.change(user,data)
      if(action==='disable'){
        const row=await db.one('SELECT key FROM projects WHERE owner_id=$1',[id])
        if(row)life.enqueue(row.key,'stop',user.id,null,true)
      }
      return result
    }
    if(action==='build'){
      requireThat(!building,'Сборка уже идёт',409)
      requireThat(!data.defaults||data.defaults.length<=settings.maxTools,'Превышено число окружений',400)
      building=true
      const task=randomUUID()
      try{await db.query("INSERT INTO operations(id,actor,kind,status) VALUES($1,$2,'build','running')",[task,user.id])}
      catch(e){building=false;throw e}
      candidate(db,user,data).then(r=>db.query("UPDATE operations SET finished=now(),status='done',reason=$2 WHERE id=$1",[task,'Выпуск '+r.id]))
        .catch(e=>db.query("UPDATE operations SET finished=now(),status='failed',reason=$2 WHERE id=$1",[task,e.message.slice(-900)]))
        .finally(()=>{building=false}).catch(console.error)
      return {id:task}
    }
    if(['publish','assign','block'].includes(action)){
      const result=await releaseAction(db,user,data)
      if(action==='block'||data.deadline)await life.maintain()
      return result
    }
    if(action==='inspectSkill')return db.one('SELECT body FROM skill_versions WHERE id=$1',[id])
    if(action==='publishSkill'||action==='revokeSkill'){
      requireThat(!changingSkills,'Обновление библиотеки',409)
      changingSkills=true
      try{return await changeSkill(db,user,{action:action==='publishSkill'?'publish':'revoke',id})}
      finally{changingSkills=false}
    }
    if(['start','stop','apply'].includes(action)){
      const row=await info(db,data.project)
      requireThat(row,'Проект не найден',404)
      return life.enqueue(row.key,action,user.id,null,data.force===true&&action==='stop')
    }
    requireThat(false)
  }
  async function action(user,data){
    const key=authorize(user,data)
    const row=await info(db,key)
    requireThat(row&&!row.disabled)
    const {action}=data
    if(action==='spaces'||action==='llmChoose')requireThat(!deleting.has(key),'Выполняется удаление. Обновите список чуть позже.',409)
    if(action==='llmCatalog')return models.catalog(user.id)
    if(action==='llmChoose'){
      const {input}=data
      requireThat(input&&typeof input==='object'&&data.confirm===true)
      if(input.key!==undefined){
        const spaces=await spaceAction(key,{action:'list'})
        const ws=spaces.spaces.find(s=>s.key===input.key)
        requireThat(ws&&(!input.sessionId||ws.chats.some(c=>c.id===input.sessionId)),'Нет такого диалога или области',404)
      }
      return models.choose(user.id,input)
    }
    if(action==='overview'){
      const catalogModels=await models.catalog(user.id)
      const projectModel=catalogModels.models.find(m=>m.id===effective(catalogModels))
      const result=await dispatch(data)
      const version=planFor(key)
      const catalog=Object.keys(row.manifest.images).filter(k=>!['gateway','harness'].includes(k))
      result.rows=result.rows.filter(r=>['gateway','harness',...result.boxes.map(b=>b.box+'-tools')].includes(r.service))
      return {...result,up:result.up&&row.status==='ready',error:row.error||result.error,
        system:{projectModel:projectModel??null,status:row.status,applied:row.applied,desired:row.desired,deadline:row.deadline,
          tools:version.tools,catalog,maxTools:settings.maxTools,queue:queue.stats(key),busy:life.busy(key)}}
    }
    if(action==='operation'){
      requireThat(operations.get(data.id)?.project===key,'Нет операции в проекте',404)
      return dispatch(data)
    }
    if(action==='blocks')return []
    if(row.deadline&&row.deadline<=new Date()&&['run','retry','open','packageRun','packageDecide','browserAction','tools'].includes(action)){
      requireThat(false,'Ожидается обязательное обновление. Дождитесь окончания работ.',409)
    }
    if(['start','stop','apply'].includes(action)){
      requireThat(data.confirm)
      return life.enqueue(key,action,user.id)
    }
    requireThat(!life.busy(key),'Сначала дождитесь запуска или остановки',409)
    if(action==='open'){
      requireThat(row.status==='ready','Проект не готов',409)
      return proxy.issue(user)
    }
    if(action==='tools'||action==='packageProfile'){
      requireThat(data.confirm===true)
      const tools=action==='tools'?data.tools:[...row.tools,data.profile]
      return life.enqueue(key,'apply',user.id,tools)
    }
    if(action==='snapshotRestore'||action==='snapshotRollback'){
      requireThat(row.status==='stopped','Сначала остановите проект',409)
      proxy.drop(key)
    }
    if(action==='snapshotCreate'){
      const snapshots=await dispatch({project:key,action:'snapshotList'})
      requireThat(snapshots.items.reduce((n,x)=>n+x.bytes,0)<settings.storageMiB*1024*1024,'Лимит хранения снимков',409)
    }
    if(!['jobs','history','snapshotList','spaces'].includes(action)||data.input?.action&&data.input.action!=='list'){
      await db.query('UPDATE projects SET last_active=now() WHERE key=$1',[key])
    }
    if(action==='spaces'&&['deleteSpace','deleteChat'].includes(data.input?.action)){
      const {input}=data
      requireThat(!deleting.has(key)&&!transferring(key),'Дождитесь окончания операции с файлами',409)
      deleting.add(key)
      try{
        const result=await dispatch(data)
        await db.query('DELETE FROM llm_choices WHERE owner=$1 AND workspace=$2 AND ($3 OR chat=ANY($4::text[]))',
          [user.id,input.key,input.action==='deleteSpace',result.removed])
        return result
      }finally{deleting.delete(key)}
    }
    const result=await dispatch(data)
    if(action==='packageInfo')result.availableProfiles=Object.keys(row.manifest.images)
    if(action==='snapshotList')return {...result,path:result.path?'Снимки моего проекта':null,freeBytes:null,usedBytes:result.items.reduce((n,x)=>n+x.bytes,0),managed:true}
    if(action==='snapshotEstimate')delete result.freeBytes
    return result
  }
  async function route(req,res){
    if(req.headers.host!==base.host)return proxy.handle(req,res)
    res.setHeader('cache-control','no-store')
    res.setHeader('referrer-policy',req.url==='/'?'strict-origin':'no-referrer')
    res.setHeader('x-content-type-options','nosniff')
    res.setHeader('x-frame-options','DENY')
    const send=(v,code=200)=>res.writeHead(code,{'content-type':'application/json; charset=utf-8'}).end(JSON.stringify(v))
    const path=req.url
    if(req.method==='GET'){
      if(path==='/live')return send({multiuser:true})
      if(assets.has(path)){
        if(assets.get(path)[0].startsWith('../'))await auth.current(req)
        return serveAsset(req,res,base,settings)
      }
      if(path==='/auth/me'){
        const user=await auth.current(req).catch(e=>{if(e.status!==401)throw e;return null})
        return send(user?safeUser(user):null)
      }
      const user=await auth.current(req)
      if(path.startsWith('/download/')){
        requireThat(user.project&&!user.must_change&&files.has(user.token)&&req.headers['sec-fetch-site']==='same-origin')
        return files.get(user.token).manager.handle('download',null,req,res)
      }
      return send({error:'Нет такой страницы'},404)
    }
    requireThat(req.method==='POST'&&req.headers.origin===base.origin)
    if(path==='/auth/login'){
      const user=await auth.login(req,res,await body(req))
      try{if(!user.must_change)await life.open(user)}
      catch(e){await auth.logout(user,res);throw e}
      return send(safeUser(user))
    }
    const user=await auth.current(req)
    requireThat(req.headers.authorization==='Bearer '+user.csrf,'Обновите страницу для нового сеанса')
    if(path==='/auth/logout'){await auth.logout(user,res);return send({ok:true})}
    if(path==='/auth/password')return send(await auth.change(user,{...await body(req),action:'password'}))
    requireThat(!user.must_change&&user.project)
    if(path==='/admin')return send(await admin(user,await body(req)))
    if(path==='/admin/skill'){
      requireThat(user.role==='admin')
      return send(await uploadSkill(db,user.id,await body(req,true)))
    }
    if(path==='/api')return send(await action(user,await body(req)))
    requireThat(!life.busy(user.project),'Подождите завершения запуска',409)
    if(path==='/skill-zip'){
      const key=owned(user,req.headers['x-project'])
      return send(await spaceAction(key,{action:'install',data:(await body(req,true)).toString('base64')}))
    }
    if(['/files','/upload'].includes(path)){
      requireThat(!deleting.has(user.project),'Выполняется удаление',409)
      const data=path==='/files'?await body(req):JSON.parse(decodeURIComponent(req.headers['x-destination']))
      const key=owned(user,data.project)
      const cmd=path==='/files'?data.action:'upload'
      requireThat((path==='/files'&&['list','preview','ticket','mkdir'].includes(cmd))||path==='/upload')
      if(!files.has(user.token))files.set(user.token,{key,id:user.id,manager:fileManager()})
      await db.query('UPDATE projects SET last_active=now() WHERE key=$1',[key])
      return send(await files.get(user.token).manager.handle(cmd,data,req,res))
    }
    send({error:'Нет такой операции'},404)
  }
  const server=secure?https.createServer({key:readFileSync(settings.key),cert:readFileSync(settings.cert)}):http.createServer()
  server.on('request',(req,res)=>route(req,res).catch(e=>{
    if(res.headersSent)return res.destroy()
    const unavailable=e.code&&/^08|^57|ECONN|ETIMEDOUT/.test(e.code)
    const code=unavailable?503:e.status||400
    const error=unavailable?'База временно недоступна':e.code?'Ошибка операции':e.message.replaceAll(root,'[сервер]').slice(0,420)
    res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}).end(JSON.stringify({error}))
  }))
  server.on('upgrade',(req,socket,head)=>{
    socket.on('error',()=>socket.destroy())
    if(req.headers.host===base.host||req.headers.upgrade?.toLowerCase()!=='websocket')return socket.destroy()
    proxy.handle(req,null,socket,head).catch(()=>socket.destroy())
  })
  server.requestTimeout=L.fileTransferSeconds*1000
  await queue.listen()
  await new Promise((ok,fail)=>server.once('error',fail).listen(Number(base.port)||(secure?443:80),settings.listen,ok))
  await db.query("UPDATE operations SET status='interrupted',finished=now() WHERE status='running'")
  await life.maintain(true)
  const stopSchedules=startSchedules(async()=>(await db.query("SELECT key FROM projects JOIN users ON owner_id=users.id WHERE NOT disabled AND status='ready'")).map(x=>x.key).filter(k=>!life.busy(k)))
  let checking=false
  const timer=setInterval(async()=>{
    if(checking)return
    checking=true
    try{
      await life.maintain()
      const expired=await db.query("DELETE FROM sessions WHERE created_at<now()-interval '24 hours' OR seen<now()-interval '2 hours' RETURNING token,user_id")
      for(const row of expired){proxy.invalidate(row.user_id,row.token);files.delete(row.token)}
    }catch(e){console.error(e.message)}finally{checking=false}
  },30000)
  server.on('close',()=>{clearInterval(timer);stopSchedules();proxy.close();queue.server.close();db.close()})
  return {server,db,proxy}
}
