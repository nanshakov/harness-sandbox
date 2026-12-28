import {lstatSync} from 'node:fs'
import {rm} from 'node:fs/promises'
import {dirname,basename} from 'node:path'
import {directory,home,suffix,validKey,validSession} from './space-paths.mjs'
import {listJobs} from './jobs.mjs'

// DSH returns the lifecycle handle only on creation/resume. Disposing just the
// agent's scope leaves its session registered and its JSONL writer open.
// Keep this bridge local to the pinned DSH version and the primary Web host.
function trackAgents(ctx){
  const handles=new Map()
  const factory=ctx.agentLoop.factory
  const methods=['createAgent','resume','createFromData']
  if(!methods.every(name=>typeof factory?.[name]==='function'))return handles
  for(const name of methods){
    const original=factory[name]
    const wrap=async function(...args){
      const result=await original.apply(this,args)
      const {agent,dispose}=result
      handles.set(agent.id,dispose)
      agent.ctx.on('dispose',()=>{if(handles.get(agent.id)===dispose)handles.delete(agent.id)})
      return result
    }
    factory[name]=wrap
    ctx.on('dispose',()=>{if(factory[name]===wrap)factory[name]=original})
  }
  return handles
}

function present(path){
  if(!lstatSync(path,{throwIfNoEntry:false}))return false
  directory(path)
  return true
}

export function workspaceDirectories(key,roots){
  if(!validKey(key))throw Error('Корневую область удалить нельзя')
  const dirs=[]
  for(const root of roots){
    const path=root+suffix(key)
    if(present(dirname(path))&&present(path))dirs.push(path)
  }
  return dirs
}

async function logDirectory(ctx,item){
  const id=item.sessionId
  const record=await ctx.sessionPersistence.stat(id)
  if(!record)return
  const {header,location}=record
  const root=process.env.DSH_HOME+'/sessions'
  const path=location?.path&&dirname(location.path)
  if(header.id!==id||header.cwd!==item.cwd||location?.kind!=='jsonl'||!path||
     dirname(dirname(path))!==root||basename(path)!==id||!/^session\.v\d+\.jsonl(?:\.zstd)?$/.test(basename(location.path))){
    throw Error('Не удалось определить каталог истории диалога')
  }
  return directory(path)
}

export function workspaceDeletion(ctx,prefs,boxes){
  const handles=trackAgents(ctx)
  const closing=new Set()
  let closingArea
  function guard(key,id){
    if(closing.has(id)||closingArea!==undefined&&key===closingArea)throw Error('Идёт удаление рабочей области или диалога')
  }
  async function remove(input,ws,items){
    const {key,sessionId}=input
    const whole=input.action==='deleteSpace'
    if(whole){
      if(!validKey(key)||!ws||!ws.id||ws.id!==input.workspaceId)throw Error('Рабочая область изменилась. Обновите список.')
    }else if(!validSession(sessionId)||key!==''&&!validKey(key)||key!==''&&!ws){
      throw Error('Проверьте область и диалог')
    }
    const path=home+suffix(key)
    const targets=items.filter(item=>item.cwd===path&&(whole||item.sessionId===sessionId))
    if(!whole&&(targets.length!==1||targets[0].parentSessionId&&!ws?.sessionIds.includes(sessionId))){
      throw Error('Диалог не найден в выбранной области')
    }
    // Hidden subagent sessions belong to their parent. Never follow a link
    // into a different workspace or a separately registered chat.
    const ids=new Set(targets.map(item=>item.sessionId))
    if(!whole)for(const parent of ids){
      for(const item of items)if(item.cwd===path&&item.parentSessionId===parent&&!ws?.sessionIds.includes(item.sessionId))ids.add(item.sessionId)
    }
    const rows=items.filter(item=>ids.has(item.sessionId))
    if(rows.some(item=>!validSession(item.sessionId)||item.cwd!==path))throw Error('Не удалось проверить принадлежность диалогов')
    if(whole)closingArea=key
    for(const id of ids)closing.add(id)
    try{
      const roots=whole?workspaceDirectories(key,[...boxes.map(box=>home+'/tools/'+box),home]):[]
      const active=listJobs(job=>['queued','running','cancelling'].includes(job.state)&&
        (whole?job.space===key:ids.has(job.sessionId)))
      if(active.length)throw Error('Дождитесь завершения заданий перед удалением')
      const registry=ctx.workspaceRegistry
      for(const id of ids){
        const activity=await ctx.waterfall('workspace/session-activity',{sessionId:id},async()=>[])
        if(activity.length)throw Error('Диалог занят. Дождитесь окончания работы.')
        if(ctx.sessions.get(id)&&!handles.has(id))throw Error('Диалог ещё открывается. Повторите удаление позже.')
      }
      const paths=[]
      for(const item of rows){
        const id=item.sessionId
        await handles.get(id)?.()
        if(ctx.sessions.get(id))throw Error('Не удалось закрыть диалог')
        const dir=await logDirectory(ctx,item)
        if(dir)paths.push(dir)
      }
      for(const dir of roots)await rm(directory(dir),{recursive:true})
      for(const id of ids){
        if(ws?.sessionIds.includes(id))await ws.detachSession(id)
        await registry.unpinSession(id)
        await registry.unarchiveSession(id)
        await ctx.sessionProjectionCache.table.delete(id)
      }
      for(const dir of paths)await rm(directory(dir),{recursive:true})
      prefs.forget(whole?key:undefined,ids)
      if(whole)await registry.delete(ws.id)
      return [...ids]
    }finally{
      closingArea=undefined
      closing.clear()
    }
  }
  return {guard,remove}
}
