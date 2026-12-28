import http from 'node:http'
import { constants, lstatSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { L } from './limits.mjs'
import { boxes } from './rpc.mjs'
import { listen } from './relay.mjs'
import { home, validKey, validSession, spaceOf, prepare, suffix } from './space-paths.mjs'
import { settings } from './space-settings.mjs'
import { sampling } from './generation.mjs'
import { workspaceDeletion } from './space-delete.mjs'

export const name='harness-spaces'
export const inject=['workspaceRegistry','sessionController','sandboxPolicy','skills','commands',
  'agentLoop','sessions','sessionPersistence','sessionProjectionCache']
const templates={
  'AGENTS.md':'Use relative paths in this workspace. Check TASKS.md and HANDOFF.md for relevant decisions. Never overwrite another task’s work without checking.',
  'ARCHITECTURE.md':'# Architecture\n',
  'TASKS.md':'# Tasks\n',
  'DECISIONS.md':'# Decisions\n',
  'HANDOFF.md':'# Handoff\n',
}
function title(value){
  if(typeof value!=='string'||!value.trim()||value.length>L.spaceTitleChars||/[\x00-\x1f]/.test(value))throw Error('Проверьте название и его длину')
  return value.trim()
}
function handoff(key,id,text){
  if(!key||!text)throw Error('Use /handoff TEXT in a named workspace')
  const root=prepare(key,boxes)
  writeFileSync(root+'/HANDOFF.md','\n## '+new Date().toISOString()+' · '+id+'\n\n'+text+'\n',
    {flag:constants.O_APPEND|constants.O_WRONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK})
}

export function apply(ctx){
  const prefs=settings()
  const deletion=process.env.DSH_HOME==='/home/node/.dsh'?workspaceDeletion(ctx,prefs,boxes):null
  const keyOf=path=>path===home ? '' : spaceOf(path)||undefined
  const list=()=>ctx.workspaceRegistry.list().filter(ws=>{
    const key=keyOf(ws.path)
    return key!==undefined && ws.path===home+suffix(key)
  })
  const find=key=>list().find(ws=>ws.path===home+suffix(key))
  const current=new Map()
  const summary=async()=>{
    const {items}=await ctx.sessionController.list({},new AbortController().signal)
    const sessions=new Map(items.map(item=>[item.sessionId,item]))
    const groups=list()
    if(!groups.some(ws=>ws.path===home))groups.push({path:home,title:'Harness',sessionIds:[]})
    return {
    ...prefs.list(),boxes,model:process.env.MODEL_ID,
    spaces:groups.map(ws=>{
      const key=keyOf(ws.path)
      const chats=items.filter(item=>item.cwd===ws.path&&!item.parentSessionId)
      const ids=new Set([...ws.sessionIds,...chats.map(item=>item.sessionId)])
      return {id:ws.id,key,title:ws.title,path:ws.path,...prefs.scope(key),
        chats:[...ids].map(id=>({id,title:sessions.get(id)?.projections?.values?.title||id,...prefs.scope(key,id)}))}
    })}
  }
  async function handle(input){
    const {action,key,sessionId}=input
    if(action==='inspect')return {body:prefs.inspect(input.id)}
    if(action==='deleteChat'||action==='deleteSpace'){
      const {items}=await ctx.sessionController.list({},new AbortController().signal)
      const removed=await deletion.remove(input,find(key),items)
      return {...await summary(),removed}
    }
    if(action==='create'){
      if(!validKey(key)||find(key))throw Error('Задайте уникальный ключ области из a–z, цифр и дефиса')
      const label=title(input.title||key)
      if(lstatSync(home+suffix(key),{throwIfNoEntry:false}))throw Error('Такая папка уже существует')
      const root=prepare(key,boxes,true)
      for(const [file,text] of Object.entries(templates))writeFileSync(root+'/'+file,text+'\n',{flag:'wx'})
      await ctx.workspaceRegistry.create(root,label)
    }else if(action==='chat'){
      const label=title(input.title)
      let ws=find(key)
      if(!ws && key==='')ws=await ctx.workspaceRegistry.create(home,'Harness')
      if(!ws)throw Error('Не найдена рабочая область')
      if(key)prepare(key,boxes)
      const {sessionId:id}=await ctx.sessionController.create({workspaceId:ws.id,sessionId:'session-'+randomUUID(),agentPreset:'standard'})
      await ctx.sessionController.rename({sessionId:id,title:label})
      return {...await summary(),created:id}
    }else if(action==='install'){
      return {installed:prefs.install(input.data),...await summary()}
    }else if(action==='revoke'){
      prefs.revoke(input.id)
    }else if(action==='version'){
      prefs.select(input.id)
    }else if(action==='skill'||action==='profile'){
      if((key!==undefined&&key!==''&&!find(key))||(sessionId&&(!validSession(sessionId)||!(await summary()).spaces.find(ws=>ws.key===key)?.chats.some(chat=>chat.id===sessionId))))throw Error('Проверьте область и диалог')
      prefs.change(input)
    }else if(action!=='list')throw Error('Unknown action')
    return summary()
  }
  ctx.on('agent/created',({agent})=>{
    const {cwd,id}=agent.session.header
    const key=keyOf(cwd)
    if(key===undefined)return
    deletion?.guard(key,id)
    if(key){
      prepare(key,boxes)
      for(const path of [home+'/.envtool',...boxes.map(box=>home+'/tools/'+box+suffix(key))]){
        agent.ctx.on('dispose',ctx.sandboxPolicy.registerWritableRoot(agent.session,path))
      }
    }
    current.set(id,key)
    agent.ctx.on('dispose',()=>{current.delete(id)})
    prefs.bind(agent,key,id)
  })
  ctx.on('llm-pi-ai/request-headers',(request,headers,next)=>{
    const id=request.sessionId
    if(request.provider==='strata'&&process.env.BOX_SHARED_SKILLS){
      const scope=id&&current.has(id)?{key:current.get(id),sessionId:id}:{}
      headers.set('x-harness-scope',Buffer.from(JSON.stringify(scope)).toString('base64url'))
    }
    if(request.provider==='strata' && !request.purpose && id && current.has(id)){
      const {profile}=prefs.scope(current.get(id),id)
      if(profile!=='default')headers.set('x-sandbox-sampling',Buffer.from(JSON.stringify(sampling(profile))).toString('base64url'))
    }
    return next()
  })
  for(const name of ['sandbox','handoff'])ctx.commands.register({
    name,description:name==='sandbox'?'Workspace, skills and generation profile':'Append a note to HANDOFF.md',
    handler:({agent,rawInput})=>{
      try{
        const {id:sessionId,cwd}=agent.session.header
        const key=keyOf(cwd)
        if(key===undefined)throw Error('Select a Harness workspace')
        const input=rawInput.trim()
        if(name==='handoff'){
          handoff(key,sessionId,input)
          return {kind:'success',text:'Saved in HANDOFF.md'}
        }
        const [action,first,second]=input.split(/\s+/)
        if(action==='skill')prefs.change({action,key,sessionId,name:first,value:second})
        else if(action==='profile'&&first)prefs.change({action,key,sessionId,value:first})
        else if(action)throw Error('Use /sandbox skill NAME on|off|auto or /sandbox profile code|dialog|default|auto')
        const {enabled,profile}=prefs.scope(key,sessionId)
        const skills=prefs.list().catalog.filter(item=>item.active).map(item=>(enabled.includes(item.name)?'✓ ':'○ ')+item.name)
        return {kind:'success',text:[cwd,sessionId,JSON.stringify(profile),...skills,
          '/sandbox skill NAME on|off|auto','/sandbox profile code|dialog|default|auto','/handoff TEXT'].join('\n')}
      }catch(e){return {kind:'error',text:e.message}}
    },
  })
  // Secondary DSH hosts (integration probes) must never take over the main socket.
  if(process.env.DSH_HOME!=='/home/node/.dsh')return
  let queue=Promise.resolve()
  const server=http.createServer(async(req,res)=>{
    try{
      const data=[]
      let size=0
      for await(const chunk of req){
        if((size+=chunk.length)>(L.skillZipMiB*2+1)*1024*1024)throw Error('Request too large')
        data.push(chunk)
      }
      const input=JSON.parse(Buffer.concat(data).toString())
      const result=queue.then(()=>handle(input))
      queue=result.catch(()=>{})
      res.end(JSON.stringify(await result))
    }catch(e){res.end(JSON.stringify({error:e.message}))}
  })
  listen(server,'/tmp/harness-spaces.sock')
  ctx.on('dispose',()=>{server.close()})
}
