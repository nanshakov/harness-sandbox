import http from 'node:http'
import {secret,docker} from './host.mjs'
import {requireThat} from './db.mjs'
import {cookie,setCookie} from './auth.mjs'
import {composeName} from '../snapshots/state.mjs'

async function localLogin(key){
  const group=composeName(key)
  const [addr,token,instance]=await Promise.all([
    docker(['port',group+'-gateway-1','3082/tcp']),
    docker(['exec',group+'-harness-1','cat','/tmp/harness-token']),
    docker(['inspect','--format','{{.Id}}-{{.State.StartedAt}}',group+'-gateway-1',group+'-harness-1'])
  ])
  requireThat(/^127\.0\.0\.1:\d+$/.test(addr)&&/^[\w.-]+$/.test(token),'Шлюз ещё не готов',409)
  const r=await fetch('http://'+addr+'/?token='+token,{redirect:'manual',signal:AbortSignal.timeout(10000)})
  const cookies=r.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ')
  requireThat([302,303].includes(r.status)&&cookies,'Не удалось войти в Harness',502)
  return {addr,instance,cookies}
}
export function harnessProxy(settings,auth,db){
  const base=new URL(settings.origin)
  const secure=base.protocol==='https:'
  const name=secure?'__Host-chat':'hs_chat'
  const codes=new Map(),sessions=new Map()
  const origin=key=>base.protocol+'//'+key+'.'+settings.chatDomain+(base.port?':'+base.port:'')
  function remove(key,link){
    sessions.delete(key)
    for(const sock of link.open)sock.destroy()
  }
  function invalidate(id,token,project){
    for(const map of [codes,sessions])for(const [k,v] of map){
      if(project?v.key===project:v.owner===id&&(!token||v.token===token)){
        if(map===sessions)remove(k,v)
        else map.delete(k)
      }
    }
  }
  async function check(v){
    const who=await auth.session(v.token)
    requireThat(who.project===v.key&&who.id===v.owner&&!who.must_change)
    const row=await db.one("SELECT key FROM projects WHERE key=$1 AND status='ready'",[v.key])
    requireThat(row,'Проект остановлен',409)
  }
  const timer=setInterval(async()=>{
    for(const [id,link] of sessions){
      if(!link.open.size&&Date.now()-link.last>7200000){remove(id,link);continue}
      if(!link.open.size)continue
      try{
        await check(link)
        const group=composeName(link.key)
        const instance=await docker(['inspect','--format','{{.Id}}-{{.State.StartedAt}}',group+'-gateway-1',group+'-harness-1'])
        if(instance!==link.instance)remove(id,link)
      }catch{remove(id,link)}
    }
  },15000)
  timer.unref()
  async function issue(user){
    const key=user.project
    const code=secret()
    const link={key,token:user.token,owner:user.id,...await localLogin(key)}
    await check(link)
    codes.set(code,link)
    setTimeout(()=>codes.delete(code),30000).unref()
    return {code,url:origin(key)+'/__enter'}
  }
  async function enter(req,res){
    requireThat(req.headers.origin===base.origin&&req.method==='POST'&&Number(req.headers['content-length'])<512)
    let data=''
    for await(const part of req)data+=part
    const code=new URLSearchParams(data).get('code')
    const link=codes.get(code)
    codes.delete(code)
    requireThat(link&&req.headers.host===new URL(origin(link.key)).host)
    await check(link)
    const sid=secret()
    sessions.set(sid,{...link,open:new Set(),last:Date.now()})
    setCookie(res,name,sid,secure)
    res.writeHead(303,{location:'/', 'cache-control':'no-store'}).end()
  }
  async function handle(req,res,socket,head){
    if(res&&req.url==='/__enter')return enter(req,res)
    const id=cookie(req,name),link=sessions.get(id)
    requireThat(link&&req.headers.host===new URL(origin(link.key)).host,'Откройте чат из панели',401)
    const site=origin(link.key)
    if(socket||!['GET','HEAD'].includes(req.method)||req.headers.origin)requireThat(req.headers.origin===site)
    requireThat(/^\/(?![\/\\])/.test(req.url)&&!new URL(req.url,site).searchParams.has('token'))
    await check(link)
    requireThat(sessions.has(id))
    link.last=Date.now()
    const headers={host:link.addr,cookie:link.cookies}
    for(const h of ['content-length','content-type','accept','accept-encoding','accept-language','range','if-none-match','sec-websocket-key','sec-websocket-version','sec-websocket-extensions','sec-websocket-protocol']){
      if(req.headers[h])headers[h]=req.headers[h]
    }
    if(req.headers.origin)headers.origin='http://'+link.addr
    if(socket){headers.upgrade='websocket';headers.connection='Upgrade'}
    const out=http.request({hostname:'127.0.0.1',port:Number(link.addr.split(':')[1]),path:req.url,method:req.method,headers,agent:false})
    const dest=socket||res
    link.open.add(dest)
    dest.once('close',()=>{link.open.delete(dest);out.destroy()})
    const fail=()=>socket?socket.destroy():res.headersSent?res.destroy():res.writeHead(502).end()
    out.on('error',fail)
    out.on('response',reply=>{
      if(socket){reply.resume();return fail()}
      const result={'cache-control':'no-store','referrer-policy':'no-referrer','x-frame-options':'DENY'}
      for(const h of ['content-type','content-length','content-encoding','content-disposition','content-range','accept-ranges','etag','content-security-policy']){
        if(reply.headers[h])result[h]=reply.headers[h]
      }
      if(reply.headers.location){
        const address=new URL(reply.headers.location,'http://'+link.addr+req.url)
        if(address.host!==link.addr||address.searchParams.has('token')){reply.resume();return fail()}
        result.location=address.pathname+address.search
      }
      res.writeHead(reply.statusCode,result)
      reply.on('error',fail)
      reply.pipe(res)
    })
    if(socket)out.on('upgrade',(reply,peer,extra)=>{
      if(socket.destroyed||!sessions.has(id))return peer.destroy()
      let text='HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n'
      for(const h of ['sec-websocket-accept','sec-websocket-extensions','sec-websocket-protocol'])if(reply.headers[h])text+=h+': '+reply.headers[h]+'\r\n'
      socket.write(text+'\r\n')
      peer.on('error',()=>socket.destroy())
      socket.on('error',()=>peer.destroy())
      socket.once('close',()=>peer.destroy())
      peer.once('close',()=>socket.destroy())
      if(extra.length)socket.write(extra)
      if(head.length)peer.write(head)
      peer.pipe(socket).pipe(peer)
    })
    if(socket)out.end()
    else req.pipe(out)
  }
  return {handle,issue,invalidate,origin,drop:key=>invalidate(null,null,key),
    connected:key=>[...sessions.values()].some(s=>s.key===key&&s.open.size),
    close:()=>{clearInterval(timer);for(const [key,v] of sessions)remove(key,v)}}
}
