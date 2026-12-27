import http from 'node:http'
import {queueKey} from './plan.mjs'
import {modelKey} from './host.mjs'
import {readLimits} from '../runtime/limits.mjs'

// The gateway has a project-specific key. Only the host talks to Strata.
export function modelQueue(db,port,host='127.0.0.1',upstream=8091){
  const limit=readLimits()
  const pending=new Map(),active=new Set(),drained=new Set()
  let previous
  const realKey=modelKey()
  function pump(){
    while(active.size<limit.modelSlots&&pending.size){
      const ids=[...pending.keys()]
      const key=ids.find(k=>k!==previous)??ids[0]
      previous=key
      const list=pending.get(key),job=list.shift()
      pending.delete(key)
      if(list.length)pending.set(key,list)
      clearTimeout(job.timer)
      active.add(job)
      job.run()
    }
  }
  function forward(req,res,done){
    const headers={'content-type':'application/json'}
    if(realKey)headers.authorization='Bearer '+realKey
    const out=http.request({hostname:'127.0.0.1',port:upstream,path:req.url,method:req.method,
      headers,timeout:limit.upstreamSeconds*1000},reply=>{
      res.writeHead(reply.statusCode,{'content-type':reply.headers['content-type']||'application/json','cache-control':'no-store'})
      reply.on('error',()=>res.destroy())
      reply.pipe(res)
    })
    out.on('timeout',()=>out.destroy())
    out.on('error',()=>res.headersSent?res.destroy():res.writeHead(502).end('Strata unavailable'))
    res.once('close',()=>{out.destroy();done()})
    req.pipe(out)
  }
  const server=http.createServer(async(req,res)=>{
    const reject=code=>res.writeHead(code).end()
    try{
      const route=req.method+' '+req.url
      if(!['GET /v1/models','POST /v1/chat/completions'].includes(route))return reject(403)
      const rows=await db.query("SELECT key FROM projects p JOIN users u ON p.owner_id=u.id WHERE NOT u.disabled AND (p.deadline IS NULL OR p.deadline>now()) AND p.status IN ('ready','starting')")
      const key=rows.find(p=>'Bearer '+queueKey(p.key)===req.headers.authorization)?.key
      if(!key||drained.has(key))return reject(403)
      if(res.destroyed)return
      if(req.method==='GET')return forward(req,res,()=>{})
      const items=pending.get(key)??[]
      if(items.length>=4)return reject(429)
      const job={key,run:()=>forward(req,res,()=>{active.delete(job);pump()})}
      job.timer=setTimeout(()=>reject(429),Math.min(90000,limit.upstreamSeconds*800))
      res.once('close',()=>{
        clearTimeout(job.timer)
        const list=pending.get(key)
        if(list?.includes(job)){
          list.splice(list.indexOf(job),1)
          if(!list.length)pending.delete(key)
        }
      })
      items.push(job)
      pending.set(key,items)
      pump()
    }catch{reject(503)}
  })
  server.requestTimeout=limit.upstreamSeconds*1000
  server.maxConnections=64
  const stats=key=>({running:[...active].filter(j=>j.key===key).length,waiting:pending.get(key)?.length??0})
  return {server,listen:()=>new Promise((ok,fail)=>server.once('error',fail).listen(port,host,ok)),
    stats,drain:(k,on)=>on?drained.add(k):drained.delete(k),busy:k=>!!(stats(k).running||stats(k).waiting)}
}
