import http from 'node:http'
import https from 'node:https'
import {lookup} from 'node:dns'
import {BlockList,isIP} from 'node:net'
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto'
import {requireThat} from './db.mjs'

const blocked=new BlockList()
for(const [ip,bits] of [['0.0.0.0',8],['169.254.0.0',16],['224.0.0.0',3]])blocked.addSubnet(ip,bits)
for(const [ip,bits] of [['::',128],['fe80::',10],['ff00::',8]])blocked.addSubnet(ip,bits,'ipv6')
const safe=ip=>!blocked.check(ip,isIP(ip)===6?'ipv6':'ipv4')
function resolve(host,options,done){
  lookup(host,{...options,all:true},(error,rows)=>{
    if(error||!rows.length||rows.some(r=>!safe(r.address)))return done(Error('Адрес недоступен'))
    if(options.all)return done(null,rows)
    done(null,rows[0].address,rows[0].family)
  })
}
export function baseURL(raw,hasKey=false){
  const bad='Укажите базовый HTTPS-адрес API без логина, параметров и фрагмента'
  requireThat(typeof raw==='string'&&raw.length<=1024&&!/[\\\s?#]/.test(raw),bad,400)
  let url
  try{url=new URL(raw)}catch{requireThat(false,bad,400)}
  const host=url.hostname.replace(/^\[|\]$/g,'')
  requireThat(!url.username&&!url.password&&(!isIP(host)||safe(host)),bad,400)
  const local=['localhost','127.0.0.1','::1'].includes(host)
  const lan=isIP(host)===4&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  requireThat(url.protocol==='https:'||(url.protocol==='http:'&&(local||lan&&!hasKey)),
    'Для удалённого API с ключом необходим HTTPS. HTTP доступен на localhost и без ключа в частной сети.',400)
  return url.href.replace(/\/+$/,'')
}

// The database contains only ciphertext. Each credential is bound to its destination.
export function vault(key){
  return {
    seal(value,id,url){
      const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv)
      cipher.setAAD(Buffer.from(id+'\n'+url))
      const data=Buffer.concat([cipher.update(value,'utf8'),cipher.final()])
      return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64url')
    },
    open(value,id,url){
      if(!value)return ''
      try{
        const buf=Buffer.from(value,'base64url')
        const decipher=createDecipheriv('aes-256-gcm',key,buf.subarray(0,12))
        decipher.setAuthTag(buf.subarray(12,28))
        decipher.setAAD(Buffer.from(id+'\n'+url))
        return Buffer.concat([decipher.update(buf.subarray(28)),decipher.final()]).toString('utf8')
      }catch{requireThat(false,'Не удалось открыть ключ провайдера',503)}
    }
  }
}

export function completion(model,input,estimate){
  requireThat(input&&Array.isArray(input.messages)&&input.messages.length,'Ожидается список сообщений',400)
  const body={...input,model:model.remote_id}
  if(model.provider!=='strata'){
    for(const field of ['top_k','min_p','repetition_penalty','reasoning_effort','thinking','chat_template_kwargs'])delete body[field]
    if(body.stream===true&&model.stream_usage)body.stream_options={include_usage:true}
    else delete body.stream_options
    const requested=body.max_completion_tokens??body.max_tokens
    const available=model.context_tokens-estimate(JSON.stringify([body.messages,body.tools,body.response_format]))-8*body.messages.length
    requireThat(available>0,'Контекст выбранной модели исчерпан. Начните новый диалог или выберите модель с большим контекстом.',413)
    delete body.max_tokens
    delete body.max_completion_tokens
    body[model.completion_limit?'max_completion_tokens':'max_tokens']=Math.min(available,model.output_tokens,
      Number.isSafeInteger(requested)&&requested>0?requested:model.output_tokens)
  }
  return body
}

export function upstream(provider,key,body,signal){
  const url=new URL(baseURL(provider.url,!!key)+(body?'/chat/completions':'/models'))
  const headers={'content-type':'application/json','accept-encoding':'identity'}
  if(key)headers.authorization='Bearer '+key
  const client=url.protocol==='https:'?https:http
  return new Promise((ok,fail)=>{
    const req=client.request(url,{method:body?'POST':'GET',headers,lookup:resolve,signal,agent:false},response=>{
      // Never follow redirects, forward provider cookies, or expose upstream diagnostics.
      if(response.statusCode<200||response.statusCode>=300){
        response.destroy()
        return fail(Object.assign(Error('Провайдер вернул HTTP '+response.statusCode),{status:response.statusCode===429?429:502}))
      }
      ok(response)
    })
    req.on('error',()=>fail(Object.assign(Error(signal.aborted?'Время ожидания истекло':'Не удалось подключиться к API'),
      {status:signal.aborted?504:502})))
    req.end(body?JSON.stringify(body):undefined)
  })
}

export async function probe(provider,key,model){
  const body=model?{model:model.remote_id,messages:[{role:'user',content:'Reply with OK.'}],stream:false,
    [model.completion_limit?'max_completion_tokens':'max_tokens']:Math.min(model.output_tokens,32)}:null
  const res=await upstream(provider,key,body,AbortSignal.timeout(Math.min(provider.timeout_s,body?120:20)*1000))
  const parts=[]
  let size=0
  for await(const chunk of res){
    requireThat((size+=chunk.length)<=4*1024*1024,'Слишком большой ответ API',502)
    parts.push(chunk)
  }
  let json
  try{json=JSON.parse(Buffer.concat(parts))}catch{requireThat(false,'Ожидался JSON от API',502)}
  if(body){
    requireThat(typeof json?.choices?.[0]?.message?.content==='string','Нет ответа Chat Completions',502)
    return {tested:true,usage:usage(json)}
  }
  requireThat(Array.isArray(json?.data),'API не вернул список моделей',502)
  const ids=json.data.map(x=>x?.id).filter(x=>typeof x==='string'&&x.length<=200&&!/\s/.test(x)&&(!key||!x.includes(key)))
  return {ids:[...new Set(ids)].sort().slice(0,1000)}
}

function usage(json){
  const u=json?.usage,valid=n=>Number.isSafeInteger(n)&&n>=0
  if(!valid(u?.total_tokens)&&!(valid(u?.prompt_tokens)&&valid(u?.completion_tokens)))return null
  return {input:valid(u.prompt_tokens)?u.prompt_tokens:0,output:valid(u.completion_tokens)?u.completion_tokens:0,
    total:valid(u.total_tokens)?u.total_tokens:u.prompt_tokens+u.completion_tokens}
}

// Only the final usage numbers survive. SSE events can span multiple TCP chunks.
export function meter(stream){
  let pending='',discard=false,result=null
  function parse(s){
    try{result=usage(JSON.parse(s))??result}catch{}
  }
  return {
    write(chunk){
      if(!stream){
        if(!discard)pending+=chunk.toString('latin1')
        if(pending.length>8*1024*1024){pending='';discard=true}
        return
      }
      const lines=chunk.toString('latin1').split('\n')
      for(let i=0;i<lines.length;i++){
        if(!discard)pending+=lines[i]
        if(pending.length>1024*1024){pending='';discard=true}
        if(i===lines.length-1)break
        if(!discard&&pending.startsWith('data:'))parse(pending.slice(5))
        discard=false
        pending=''
      }
    },
    finish(){
      if(!discard&&pending)parse(stream?pending.replace(/^data:/,''):pending)
      return result
    }
  }
}
