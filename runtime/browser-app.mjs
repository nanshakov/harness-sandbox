import http from 'node:http'
import { lstatSync } from 'node:fs'
import { createConnection } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { L } from './limits.mjs'
import { previewName } from './space-paths.mjs'

export const sources=(process.env.BOX_WEB_SOURCES||'').split(',').filter(Boolean)
const maxBytes=L.webPreviewMiB*1024*1024
const methods=new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'])

// A browser context gets exactly one origin and one Unix socket. Never forward a
// browser-supplied host, Authorization, Cookie, proxy header or redirect.
export function application(source,root,path='/'){
  if(!sources.includes(source) || !/^[a-z][a-z0-9-]{0,30}$/.test(source))throw Error('Unknown Node worker')
  const origin='https://'+source+'.preview.invalid'
  const url=new URL(path,origin)
  if(!path.startsWith('/') || path.startsWith('//') || path.includes('\\') ||
    url.origin!==origin || url.username || url.password)throw Error('Expected /path')
  const socketPath='/links/apps/'+source+'/'+previewName(root)
  const agent=new http.Agent({maxSockets:L.webPreviewRequests})
  const controller=new AbortController()

  const isSocket=()=>lstatSync(socketPath,{throwIfNoEntry:false})?.isSocket()
  // The job can still be starting. Probe without sending an application request
  // so a POST is never retried. A cancelled job can leave a stale socket inode.
  async function ready(ms){
    const until=Date.now()+Math.min(ms,L.webPreviewReadySeconds*1000)
    while(Date.now()<until){
      if(isSocket() && await new Promise(ok=>{
        const socket=createConnection({path:socketPath,signal:controller.signal})
        socket.setTimeout(L.jobPollMs,()=>socket.destroy())
        socket.once('connect',()=>{ok(true);socket.destroy()})
        socket.once('error',()=>socket.destroy())
        socket.once('close',()=>ok(false))
      }))return true
      await sleep(L.jobPollMs)
    }
    return false
  }
  async function handle(route){
    const request=route.request()
    const target=new URL(request.url())
    const method=request.method()
    if(target.origin!==origin || target.username || target.password || target.pathname.startsWith('//') ||
      !methods.has(method))return route.abort('blockedbyclient')
    const body=request.postDataBuffer()
    if(body?.length>maxBytes)return route.fulfill({status:413,body:'Request exceeds webPreviewMiB'})
    const incoming=request.headers()
    const headers={host:url.host,'accept-encoding':'identity'}
    for(const k of ['accept','content-type','accept-language','range']){
      if(incoming[k])headers[k]=incoming[k]
    }
    if(body)headers['content-length']=body.length
    try{
      if(!isSocket())throw Error('Preview offline')
      const response=await new Promise((ok,fail)=>{
        const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(L.browserSeconds*1000)])
        const req=http.request({socketPath,method,path:target.pathname+target.search,headers,agent,signal},ok)
        req.on('error',fail)
        req.end(body??undefined)
      })
      const status=response.statusCode
      if(status>=300&&status<400){
        response.destroy()
        return route.fulfill({status:403,body:'Preview redirects are disabled'})
      }
      const chunks=[]
      let size=0
      for await(const chunk of response){
        if((size+=chunk.length)>maxBytes)throw Error('Response exceeds webPreviewMiB')
        chunks.push(chunk)
      }
      const outgoing={'cache-control':'no-store','x-content-type-options':'nosniff'}
      for(const k of ['content-type','content-range','accept-ranges','content-disposition','content-security-policy']){
        if(typeof response.headers[k]==='string')outgoing[k]=response.headers[k]
      }
      return route.fulfill({status,headers:outgoing,body:Buffer.concat(chunks)})
    }catch(error){
      return route.fulfill({status:502,contentType:'text/plain',body:error.message==='Response exceeds webPreviewMiB'?
        error.message:'Preview unavailable. Check the Node preview job and workspace.'})
    }
  }
  return {url,handle,ready,close(){controller.abort();agent.destroy()}}
}
