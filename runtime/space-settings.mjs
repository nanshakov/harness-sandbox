import { constants, lstatSync, readFileSync, writeFileSync, mkdirSync, renameSync, mkdtempSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { directory } from './space-paths.mjs'
import { inspectZip } from './skill-archive.mjs'
import { presets, ranges, sampling } from './generation.mjs'

const root=process.env.DSH_HOME+'/sandbox'
const filename=root+'/settings.json'
const safeRead={encoding:'utf8',flag:constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK}
const inherited=(rows,key)=>rows.find(row=>row && Object.hasOwn(row,key) && row[key]!=='auto')?.[key]
const choose=(rows,name)=>inherited(rows.map(row=>row?.skills),name)==='on'

export function settings(){
  directory(root,true)
  let state=lstatSync(filename,{throwIfNoEntry:false}) ? JSON.parse(readFileSync(filename,safeRead)) :
    {catalog:[],rules:{}}
  // Read legacy project, workspace and chat choices without rewriting storage on startup.
  for(const row of Object.values(state.rules)){
    if(row.profile==='stories')row.profile='dialog'
  }
  const controls=new Set()
  let common=[],published=''
  function refresh(){
    if(!process.env.BOX_SHARED_SKILLS)return
    let raw=''
    try {raw=readFileSync('/opt/shared-skills/active.json',safeRead)} catch {}
    if(raw===published)return
    published=raw
    try {common=raw?JSON.parse(raw):[]}catch{common=[]}
    for(const c of controls)c.invalidate()
  }
  if(process.env.BOX_SHARED_SKILLS)setInterval(refresh,3000).unref()
  function catalogRows(){
    refresh()
    return state.catalog.concat(common)
  }
  function update(fn){
    const next=structuredClone(state)
    fn(next)
    directory(root)
    const temp=root+'/'+randomUUID()
    writeFileSync(temp,JSON.stringify(next),{flag:'wx',mode:0o600})
    renameSync(temp,filename)
    state=next
    for(const c of controls)c.invalidate()
  }
  function scope(key,id){
    const names=['project']
    if(key!==undefined)names.unshift('space:'+key)
    if(id)names.unshift('chat:'+id)
    const rows=names.map(name=>state.rules[name])
    const selected=catalogRows().filter(item=>item.active && !item.revoked && choose(rows,item.name))
    return {name:names[0],local:rows[0]??{},profile:inherited(rows,'profile')??'default',
      enabled:selected.map(item=>item.name)}
  }
  function change({action,key,sessionId,name,value}){
    const target=scope(key,sessionId).name
    update(({rules,catalog})=>{
      const row=rules[target]??={skills:{}}
      if(action==='profile'){
        row.profile=typeof value==='string' && (value==='default'||value==='auto'||Object.hasOwn(presets,value)) ? value : sampling(value)
      }else if(action==='skill'){
        if(!catalogRows().some(item=>item.name===name)||!['auto','on','off'].includes(value))throw Error('Unknown skill or mode')
        row.skills[name]=value
      }else throw Error('Unknown setting')
    })
  }
  function install(base64){
    const {entries,body,...meta}=inspectZip(Buffer.from(base64,'base64'))
    if(process.env.BOX_SHARED_SKILLS && meta.name.startsWith('shared-'))throw Error('Префикс shared- зарезервирован для общей библиотеки')
    const prior=state.catalog.filter(item=>item.name===meta.name)
    if(prior.some(item=>item.version===meta.version))throw Error('Такая версия уже установлена. Измените metadata.version в SKILL.md.')
    const path=mkdtempSync(directory(root)+'/skill-')
    for(const [name,value] of entries){
      mkdirSync(dirname(path+'/'+name),{recursive:true})
      writeFileSync(path+'/'+name,value,{flag:'wx',mode:0o600})
    }
    const item={...meta,path,id:randomUUID(),active:!prior.length,body}
    update(next=>next.catalog.push(item))
    return item.id
  }
  function select(id){
    update(({catalog})=>{
      const skill=catalog.find(item=>item.id===id)
      if(!skill)throw Error('Unknown skill version')
      for(const row of catalog)if(row.name===skill.name)row.active=row===skill
    })
  }
  function bind(agent,key,id){
    agent.ctx.inject(['skills'],scopeCtx=>scopeCtx.skills.registerProvider(control=>{
      controls.add(control)
      control.signal.addEventListener('abort',()=>controls.delete(control),{once:true})
      const available=()=>{
        const {enabled}=scope(key,id)
        return catalogRows().filter(item=>item.active&&!item.revoked&&enabled.includes(item.name))
      }
      const candidate=item=>({name:item.name,description:item.description,source:'custom',rank:100,
        provider:'sandbox',locator:item.id,invocation:{modelInvocable:true,userInvocable:true},
        resourceBase:{kind:'directory',path:item.path}})
      return {name:'sandbox',list:async()=>available().map(candidate),get:async selected=>{
        const item=available().find(row=>row.id===selected.locator)
        if(item)return {...candidate(item),content:item.body}
      }}
    }))
  }
  function revoke(id){
    update(({catalog})=>{
      const skill=catalog.find(item=>item.id===id)
      if(!skill)throw Error('Unknown skill version')
      skill.revoked=!skill.revoked
    })
  }
  function forget(key,ids){
    update(({rules})=>{
      if(key!==undefined)delete rules['space:'+key]
      for(const id of ids)delete rules['chat:'+id]
    })
  }
  return {bind,scope,change,install,select,revoke,forget,
    inspect:id=>catalogRows().find(item=>item.id===id)?.body,
    list:()=>({project:scope(),presets,ranges,catalog:catalogRows().map(({body,...item})=>item)})}
}
