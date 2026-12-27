import http from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { fork } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs'
import { readLimits } from '../runtime/limits.mjs'
import { openLocal } from './platform.mjs'
import { dispatch } from './actions.mjs'
import { startSchedules } from '../snapshots/scheduler.mjs'
import { mobileAccess } from './mobile.mjs'
import { fileManager } from './files.mjs'

const host='127.0.0.1'
export const resources=new Map([
  ['/',['index.html','text/html']],['/app.js',['app.js','text/javascript']],['/app.css',['app.css','text/css']],
  ['/packages-ui.js',['packages-ui.js','text/javascript']],
  ['/snapshot-ui.js',['snapshot-ui.js','text/javascript']],
  ['/mobile-ui.js',['mobile-ui.js','text/javascript']],
  ['/spaces-ui.js',['spaces-ui.js','text/javascript']],
  ['/picker-ui.js',['picker-ui.js','text/javascript']],
  ['/files-ui.js',['files-ui.js','text/javascript']],
  ['/icons.svg',['icons.svg','image/svg+xml']],['/stack.svg',['stack.svg','image/svg+xml']],
  ['/docs/Testing.md',['../docs/Testing.md','text/plain']],
  ['/Excel.html',['../Excel.html','text/html']],
  ['/Guide.html',['../Guide.html','text/html']],['/Roadmap.html',['../Roadmap.html','text/html']],
])
const stateDir=join(homedir(),'.harness-panel')
const statePath=port=>join(stateDir,'local-'+port+'.json')
function state(port) {
  try {return JSON.parse(readFileSync(statePath(port),'utf8'))} catch {return null}
}

export async function startPanel(port=readLimits().panelPort,token=randomBytes(32).toString('base64url')) {
  if(port!==0&&(await import('../system/host.mjs')).installed())throw Error('Используйте серверную панель')
  const instance=randomUUID()
  const files=fileManager()
  const mobile=mobileAccess()
  let address
  const server=http.createServer(async(req,res)=>{
    const send=(status,value)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(value))
    }
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    if (req.headers.host!==address || (req.headers.origin && req.headers.origin!=='http://'+address)) return send(403,{error:'Доступ запрещён'})
    try {
      if(req.method==='GET' && req.url==='/live') return send(200,{instance})
      if(req.method==='GET' && resources.has(req.url)){
        const [file,type]=resources.get(req.url)
        const doc=file.startsWith('../')
        if(doc) {
          if(req.headers['sec-fetch-site']!=='same-origin') return send(403,{error:'Откройте справку из панели'})
          res.setHeader('Content-Security-Policy',"sandbox allow-scripts allow-popups; default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
        }
        const body=readFileSync(new URL(file,import.meta.url))
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'})
        return res.end(body)
      }
      if(req.method==='GET' && req.url.startsWith('/download/')){
        if(req.headers['sec-fetch-site']!=='same-origin') return send(403,{error:'Скачивайте файлы из панели'})
        return await files.handle('download',null,req,res)
      }
      const skill=req.url==='/skill-zip'
      const upload=req.url==='/upload'
      if(!['/api','/files','/upload','/skill-zip'].includes(req.url) || req.method!=='POST') return send(404,{error:'Нет такой страницы'})
      if(req.headers.origin!=='http://'+address || req.headers.authorization!=='Bearer '+token ||
          req.headers['content-type']!==(upload||skill?'application/octet-stream':'application/json')) return send(403,{error:'Запустите панель через Start.bat или node manager.mjs web'})
      if(upload){
        const data=JSON.parse(decodeURIComponent(req.headers['x-destination']))
        return send(200,await files.handle('upload',data,req,res))
      }
      const max=skill?readLimits().skillZipMiB*1024*1024:readLimits().panelRequestKiB*1024
      let length=0
      const chunks=[]
      for await (const chunk of req) {
        length+=chunk.length
        if(length>max) return send(413,{error:'Слишком большой запрос'})
        chunks.push(chunk)
      }
      if(skill){
        const {spaceAction}=await import('../spaces.mjs')
        return send(200,await spaceAction(req.headers['x-project'],{action:'install',data:Buffer.concat(chunks).toString('base64')}))
      }
      const payload=JSON.parse(Buffer.concat(chunks).toString())
      if(req.url==='/files'){
        if(!['list','preview','ticket','mkdir'].includes(payload.action)) return send(400,{error:'Неизвестная операция'})
        return send(200,await files.handle(payload.action,payload,req,res))
      }
      if(payload.action==='shutdown' && files.busy()) return send(409,{error:'Дождитесь завершения передачи файлов'})
      send(200,await dispatch(payload,()=>server.close(),mobile))
    }catch(e){
      if(res.headersSent) return res.destroy()
      res.removeHeader('Content-Disposition')
      send(400,{error:e.message})
    }
  })
  server.requestTimeout=readLimits().fileTransferSeconds*1000
  await new Promise((ok,fail)=>server.once('error',fail).listen(port,host,ok))
  address=host+':'+server.address().port
  server.once('close',mobile.close)
  server.once('close',startSchedules())
  return {server,instance,token,url:'http://'+address+'/'}
}

// The CLI can reach the in-memory history only on the matching local panel.
export async function panelCleanup(project,options) {
  const {panelPort:port,statusSeconds}=readLimits()
  const prior=state(port)
  if (!prior || prior.root!==import.meta.dirname) return null
  const origin='http://'+host+':'+port
  let live
  try {
    live=await (await fetch(origin+'/live',{redirect:'error',signal:AbortSignal.timeout(statusSeconds*1000)})).json()
  } catch(e) {
    if(e.cause?.code==='ECONNREFUSED') return null
    throw new Error('Панель не отвечает. Повторите позже.')
  }
  if(live.instance!==prior.instance) throw new Error('Не удалось подтвердить экземпляр панели')
  const res=await fetch(origin+'/api',{method:'POST',redirect:'error',
    headers:{origin,authorization:'Bearer '+prior.token,'content-type':'application/json'},
    body:JSON.stringify({project,action:'cleanup',...options,confirm:options.apply})})
  const result=await res.json()
  if(!res.ok) throw new Error(result.error||'Ошибка очистки')
  return result
}

export async function launchPanel() {
  const {panelPort:port,statusSeconds}=readLimits()
  const url='http://'+host+':'+port+'/'
  const prior=state(port)
  let live
  try {
    live=await (await fetch(url+'live',{redirect:'error',signal:AbortSignal.timeout(statusSeconds*1000)})).json()
  } catch {}
  if(live?.instance && live.instance===prior?.instance && prior.root===import.meta.dirname) return openLocal(url+'#'+prior.token)
  const child=fork(import.meta.filename,['--serve'],{detached:true,windowsHide:true,stdio:['ignore','ignore','ignore','ipc']})
  try {
    const message=await new Promise((ok,fail)=>{
      child.once('message',ok)
      child.once('error',fail)
      child.once('exit',()=>fail(new Error('Сервер панели не запустился')))
    })
    if(message.error) throw new Error(message.error)
    await openLocal(url+'#'+message.token)
  }finally {
    if(child.connected) child.disconnect()
    child.unref()
  }
}
if(process.argv[1]===import.meta.filename && process.argv[2]==='--serve'){
  try {
    const {server,instance,token}=await startPanel()
    const {port}=server.address()
    mkdirSync(stateDir,{recursive:true,mode:0o700})
    writeFileSync(statePath(port),JSON.stringify({instance,token,root:import.meta.dirname}),{mode:0o600})
    server.on('close',()=>{if(state(port)?.instance===instance) unlinkSync(statePath(port))})
    process.send?.({token})
  }catch(e){
    const error=e.code==='EADDRINUSE'?'Порт панели занят. Измените panelPort в limits.json.':e.message
    if(process.send) process.send({error},()=>process.exit(1))
    else {console.error(error);process.exit(1)}
  }
}
