import {mkdirSync,writeFileSync,readFileSync,renameSync,existsSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {randomUUID} from 'node:crypto'
import {dir,shared} from './host.mjs'
import {audit,requireThat} from './db.mjs'
import {inspectZip} from '../runtime/skill-archive.mjs'
import {readLimits} from '../runtime/limits.mjs'
import {write} from '../snapshots/state.mjs'

const library=join(dir,'library')
export async function uploadSkill(db,actor,bytes){
  const {name,version,description,body,files}=inspectZip(bytes,readLimits())
  requireThat(name.length<=57&&!name.startsWith('shared-'),'Для общего навыка используйте имя до 57 символов без shared-',400)
  const id=randomUUID()
  mkdirSync(library,{recursive:true})
  writeFileSync(join(library,id+'.zip'),bytes,{flag:'wx'})
  await db.transaction(async q=>{
    const rows=await q('INSERT INTO skill_versions(id,name,version,description,body,files) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id',[id,name,version,description,body,JSON.stringify(files)])
    requireThat(rows.length,'Версия уже существует',409)
    await audit(q,actor,'skill-upload',id)
  })
  return {id}
}
export async function publishIndex(db){
  mkdirSync(shared,{recursive:true})
  const skills=await db.query("SELECT id,name,version,description,body,files FROM skill_versions WHERE status='active' ORDER BY name")
  const rows=skills.map(item=>{
    const path=join(shared,item.id)
    if(!existsSync(path)){
      const stage=join(library,randomUUID())
      const {entries}=inspectZip(readFileSync(join(library,item.id+'.zip')),readLimits())
      for(const [name,content] of entries){
        const file=join(stage,...name.split('/'))
        mkdirSync(dirname(file),{recursive:true})
        writeFileSync(file,content,{flag:'wx'})
      }
      renameSync(stage,path)
    }
    return {...item,name:'shared-'+item.name,shared:true,active:true,path:'/opt/shared-skills/'+item.id}
  })
  write(join(shared,'active.json'),rows)
  const retired=await db.query("SELECT id FROM skill_versions WHERE status<>'active'")
  for(const {id} of retired){
    const from=join(shared,id)
    if(existsSync(from))renameSync(from,join(library,id+'-'+randomUUID()))
  }
}
export async function changeSkill(db,user,{id,action}){
  await db.transaction(async q=>{
    const [item]=await q('SELECT name FROM skill_versions WHERE id=$1 FOR UPDATE',[id])
    requireThat(item,'Неизвестный навык',404)
    if(action==='publish')await q("UPDATE skill_versions SET status='revoked' WHERE name=$1 AND status='active'",[item.name])
    await q('UPDATE skill_versions SET status=$2 WHERE id=$1',[id,action==='publish'?'active':'revoked'])
    await audit(q,user.id,'skill-'+action,id)
  })
  await publishIndex(db)
  return {ok:true}
}
