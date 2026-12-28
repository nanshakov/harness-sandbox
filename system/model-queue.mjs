import http from 'node:http'
import {once} from 'node:events'
import {queueKey} from './plan.mjs'
import {readLimits} from '../runtime/limits.mjs'
import {requireThat} from './db.mjs'
import {scopeOf,providerRegistry} from './providers.mjs'
import {upstream,completion,meter} from './provider-http.mjs'

const send=(res,status,value)=>{
  if(res.destroyed||res.writableEnded)return
  if(res.headersSent)return res.destroy()
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'})
  res.end(JSON.stringify(value))
}
const reject=(res,status,message)=>send(res,status,{error:{message,type:'model_error'}})
function error(res,e){
  reject(res,e.status||503,e.status?e.message:'Сервис моделей временно недоступен')
}
async function readBody(req,limit){
  const parts=[]
  let total=0
  for await(const part of req){
    requireThat((total+=part.length)<=limit,'Превышен размер запроса к модели',413)
    parts.push(part)
  }
  try{return JSON.parse(Buffer.concat(parts))}
  catch{requireThat(false,'Проверьте тело запроса',400)}
}

export function modelQueue(db,port,host='127.0.0.1',models=providerRegistry(db)){
  const limit=readLimits()
  const pending=new Map(),active=new Set(),drained=new Set()
  let previous
  const load=provider=>[...active].filter(j=>j.provider===provider).length
  function remove(job){
    clearTimeout(job.timer)
    const list=pending.get(job.key)
    if(list?.includes(job)){
      list.splice(list.indexOf(job),1)
      if(!list.length)pending.delete(job.key)
    }
  }
  function pump(){
    for(;;){
      const ids=[...pending.keys()]
      if(ids.includes(previous))ids.push(...ids.splice(0,ids.indexOf(previous)+1))
      const job=ids.map(id=>pending.get(id).find(j=>load(j.provider)<j.slots)).find(Boolean)
      if(!job)return
      previous=job.key
      remove(job)
      active.add(job)
      forward(job).catch(e=>error(job.res,e)).finally(()=>{active.delete(job);pump()})
    }
  }
  async function forward(job){
    const {key,scope,res,input,signal}=job
    const estimate=job.provider==='strata'?null:(await import('gpt-tokenizer/encoding/o200k_base')).countTokens
    // A queued request must never change destination or survive a revoked grant.
    const row=await models.resolve(key,...scope)
    requireThat(!drained.has(key)&&row.id===job.model&&row.version===job.version&&row.model_version===job.modelVersion,
      'Выбор модели или права изменены. Повторите запрос.',409)
    if(signal.aborted)return
    const body=completion(row,input,estimate)
    const token=models.token(row)
    const deadline=AbortSignal.any([signal,AbortSignal.timeout(row.timeout_s*1000)])
    let usage,failed=true
    try{
      const reply=await upstream(row,token,body,deadline)
      const stream=reply.headers['content-type']?.includes('text/event-stream')
      const parser=meter(stream)
      res.writeHead(200,{'content-type':stream?'text/event-stream':'application/json','cache-control':'no-store'})
      for await(const chunk of reply){
        parser.write(chunk)
        if(!res.write(chunk))await once(res,'drain',{signal:deadline})
      }
      usage=parser.finish()
      failed=false
      res.end()
    }finally{
      await models.record(row,usage,failed).catch(()=>console.error('Не удалось записать статистику модели'))
    }
  }
  const server=http.createServer(async(req,res)=>{
    const controller=new AbortController()
    res.once('close',()=>controller.abort())
    try{
      const route=req.method+' '+req.url
      requireThat(['GET /v1/models','POST /v1/chat/completions'].includes(route))
      const rows=await db.query("SELECT key,owner_id FROM projects p JOIN users u ON p.owner_id=u.id WHERE NOT u.disabled AND NOT u.must_change AND (p.deadline IS NULL OR p.deadline>now()) AND p.status IN ('ready','starting')")
      const project=rows.find(p=>'Bearer '+queueKey(p.key)===req.headers.authorization)
      requireThat(project&&!drained.has(project.key))
      const {key}=project
      if(req.method==='GET'){
        const data=(await models.catalog(project.owner_id)).models.map(m=>({object:'model',id:m.remote_id,owned_by:m.name}))
        return send(res,200,{object:'list',data})
      }
      const encoded=req.headers['x-harness-scope']
      let scope=['*','']
      if(encoded){
        let data
        try{data=JSON.parse(Buffer.from(encoded,'base64url'))}catch{}
        requireThat(data&&typeof data==='object'&&!Array.isArray(data))
        scope=scopeOf(data)
      }
      const input=await readBody(req,limit.profileBodyMiB*1024*1024)
      const model=await models.resolve(key,...scope)
      requireThat(encoded||model.provider==='strata','Для внешней модели нужен обновлённый Harness',409)
      if(res.destroyed)return
      const items=pending.get(key)??[]
      requireThat(items.length<4,'Очередь проекта заполнена',429)
      const job={key,scope,model:model.id,provider:model.provider,slots:model.slots,version:model.version,
        modelVersion:model.model_version,res,input,signal:controller.signal}
      job.timer=setTimeout(()=>{
        remove(job)
        reject(res,429,'Истекло время ожидания модели')
      },Math.min(90000,model.timeout_s*1000))
      res.once('close',()=>remove(job))
      items.push(job)
      pending.set(key,items)
      pump()
    }catch(e){error(res,e)}
  })
  server.requestTimeout=limit.upstreamSeconds*1000
  server.maxConnections=64
  const stats=key=>({running:[...active].filter(j=>j.key===key).length,waiting:pending.get(key)?.length??0})
  return {server,listen:()=>new Promise((ok,fail)=>server.once('error',fail).listen(port,host,ok)),
    stats,drain:(k,on)=>on?drained.add(k):drained.delete(k),busy:k=>!!(stats(k).running||stats(k).waiting)}
}
