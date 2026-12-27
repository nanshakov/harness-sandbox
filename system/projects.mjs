import {randomBytes,randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {root,childEnv,planPath,planFor,docker} from './host.mjs'
import {audit,requireThat} from './db.mjs'
import {checkImages,validateTools} from './catalog.mjs'
import {operations} from '../panel/actions.mjs'
import {locked,state,saveState,composeName,write} from '../snapshots/state.mjs'
import {rebasePackages} from '../builder/manager.mjs'

const run=promisify(execFile)
const infoSQL='SELECT p.*,u.disabled,r.manifest,r.status AS release_status FROM projects p JOIN users u ON p.owner_id=u.id JOIN releases r ON r.id=p.desired'
export const info=(db,key)=>db.one(infoSQL+' WHERE key=$1',[key])
export async function provision(db,user){
  return db.transaction(async q=>{
    const [account]=await q('SELECT id FROM users WHERE id=$1 AND NOT disabled FOR UPDATE',[user.id])
    requireThat(account)
    const [existing]=await q('SELECT * FROM projects WHERE owner_id=$1',[user.id])
    if(existing)return existing
    const [current]=await q("SELECT * FROM releases WHERE status='active'")
    requireThat(current,'Сначала опубликуйте базовый выпуск',409)
    const key='p-'+randomBytes(12).toString('hex')
    const tools=current.manifest.defaults
    const [project]=await q('INSERT INTO projects(key,owner_id,tools,desired) VALUES ($1,$2,$3,$4) RETURNING *',[key,user.id,tools,current.id])
    write(planPath(key),{...current.manifest,tools,release:current.id})
    await audit(q,user.id,'provision',key)
    return project
  })
}
async function manager(key,...args){
  return run(process.execPath,['manager.mjs',...args],{cwd:root,env:childEnv(key),windowsHide:true,timeout:2700000,maxBuffer:4*1024*1024})
}
async function running(key){
  return (await docker(['ps','--filter','label=com.docker.compose.project='+composeName(key),'--format','{{.Label "com.docker.compose.service"}}'])).split(/\r?\n/).filter(Boolean)
}
async function jobs(key){
  const result=await docker(['exec',composeName(key)+'-harness-1','node','--input-type=module','-e',
    "import {control} from '/opt/box/jobs.mjs';console.log(JSON.stringify(await control('environment-state')))"])
  return JSON.parse(result).pending
}
export function lifecycle(db,settings,queue,proxy,transfers){
  const active=new Map()
  let tail=Promise.resolve()
  const busy=key=>queue.busy(key)||transfers(key)||[...operations.values()].some(op=>op.project===key&&op.code===null&&!['start','stop','apply'].includes(op.action))
  const status=(key,value,error=null)=>db.query('UPDATE projects SET status=$2,error=$3 WHERE key=$1',[key,value,error])
  async function perform(op,tools,force){
    const key=op.project
    const row=await info(db,key)
    const stop=op.action==='stop'
    requireThat(stop||(!row.disabled&&row.release_status!=='blocked'),'Запуск запрещён')
    const old=existsSync(planPath(key))?planFor(key):null
    if(!stop){
      const [{count}]=await db.query("SELECT count(*)::int AS count FROM projects WHERE key<>$1 AND status IN ('ready','starting')",[key])
      if(count>=settings.maxRunning){
        await status(key,'waiting')
        return 'Ожидание свободного места для проекта'
      }
    }
    const services=await running(key)
    requireThat(force||(!busy(key)&&(!services.includes('harness')||!(await jobs(key)))),'Проект занят. Дождитесь окончания заданий и передачи файлов.',409)
    if(stop){
      await status(key,'stopping')
      proxy.drop(key)
      if(services.length)await manager(key,'stop')
      await status(key,'stopped')
      return 'Остановлено. Тома сохранены.'
    }
    const desired=tools??row.tools
    validateTools(desired,row.manifest)
    requireThat(desired.length+Object.keys(state(key).environments??{}).length<=settings.maxTools,'Превышено число окружений',409)
    const plan={...row.manifest,tools:desired,release:row.desired}
    await checkImages(row.manifest)
    let previous,switched=false
    const allowRollback=old&&row.applied===old.release&&(await db.one("SELECT id FROM releases WHERE id=$1 AND status<>'blocked'",[old.release]))
    await status(key,'starting')
    proxy.drop(key)
    try{
      await locked(async()=>{
        previous=state(key)
        write(planPath(key),plan)
        switched=true
        if(old&&old.release!==plan.release)saveState(key,await rebasePackages(key,old,previous))
      })
      const fresh=await info(db,key)
      requireThat(!fresh.disabled&&fresh.desired===row.desired&&fresh.release_status!=='blocked','Изменилось назначение выпуска. Повторите запуск.',409)
      await manager(key,'start')
      const actual=await docker(['ps','--filter','label=com.docker.compose.project='+composeName(key),'--format','{{.ID}}'])
      const ids=await docker(['inspect','--format','{{index .Config.Labels "com.docker.compose.service"}} {{.Image}}',...actual.split(/\r?\n/)])
      const map=new Map(ids.split(/\r?\n/).map(x=>x.split(' ')))
      const data=state(key)
      for(const name of ['gateway','harness',...desired]){
        const service=['harness','gateway'].includes(name)?name:name+'-tools'
        const custom=data.packageBuilder?.[service]?.current
        const expected=custom&&custom.image===data.images[service]?custom.id:plan.images[name].id
        if(map.get(service)!==expected)throw Error('Не применена версия · '+name)
      }
      await db.query("UPDATE projects SET applied=$2,tools=$3,status='ready',error=NULL,last_active=now(),deadline=NULL WHERE key=$1",[key,row.desired,desired])
      return 'Проект готов · выпуск '+row.desired
    }catch(error){
      if(!switched){
        await status(key,row.status)
        throw error
      }
      if(old)write(planPath(key),old)
      saveState(key,previous)
      if(allowRollback&&services.includes('harness')&&await db.one("SELECT id FROM releases WHERE id=$1 AND status<>'blocked'",[old.release])){
        await manager(key,'start')
        await db.query("UPDATE projects SET status='ready',deadline=NULL,error='Не удалось применить выпуск. Возвращена предыдущая версия.' WHERE key=$1",[key])
      }else{
        await manager(key,'stop').catch(()=>{})
        await status(key,'failed','Ошибка запуска. Повторите операцию.')
      }
      throw error
    }
  }
  function enqueue(key,action,actor,tools,force=false){
    const current=active.get(key)
    if(current){
      if(current.action===action&&!tools)return {id:current.id}
      if(force&&action==='stop'){
        current.done.then(()=>enqueue(key,action,actor,null,true))
        return {id:current.id}
      }
      requireThat(false,'Проект уже меняет состояние',409)
    }
    const op={id:randomUUID(),project:key,action,started:Date.now(),code:null,output:'В очереди'}
    active.set(key,op)
    operations.set(op.id,op)
    const job=tail.then(async()=>{
      await db.query("INSERT INTO operations(id,actor,project,kind,status) VALUES ($1,$2,$3,$4,'running')",[op.id,actor,key,action])
      await audit(db.query,actor,action,key)
      op.output='Проверка проекта и контейнеров'
      queue.drain(key,true)
      op.output=await perform(op,tools,force)
      op.code=0
    }).catch(async e=>{
      op.code=1
      op.output=e.status?e.message:'Не удалось выполнить операцию. См. журнал администратора.'
      console.error(key,action,e.stderr?.slice(-1400)||e.message)
      const row=await info(db,key).catch(()=>null)
      if(row&&['starting','stopping','new'].includes(row.status))await status(key,'failed',op.output)
    }).finally(async()=>{
      op.finished=Date.now()
      active.delete(key)
      queue.drain(key,false)
      await db.query('UPDATE operations SET finished=now(),status=$2,reason=$3 WHERE id=$1',[op.id,op.code?'failed':'done',op.output])
      const completed=[...operations.values()].filter(x=>x.project===key&&x.code!==null)
      while(completed.length>30)operations.delete(completed.shift().id)
    }).catch(e=>console.error(e.message))
    // Promises never become a part of the browser-facing operation record.
    Object.defineProperty(op,'done',{value:job})
    tail=job
    return {id:op.id}
  }
  async function open(user){
    const row=await provision(db,user)
    user.project=row.key
    if(row.status!=='ready'&&!active.has(row.key))enqueue(row.key,'start',user.id)
    return row
  }
  async function maintain(restart=false){
    const rows=await db.query(infoSQL+' ORDER BY p.last_active')
    for(const row of rows){
      const k=row.key
      if(active.has(k))continue
      if(row.disabled){
        if(!['stopped','new'].includes(row.status))enqueue(k,'stop',null,null,true)
        continue
      }
      if(restart&&['starting','stopping','ready'].includes(row.status)){
        const up=(await running(k)).includes('harness')
        if(row.status==='stopping')enqueue(k,'stop',null)
        else if(!up||row.status!=='ready'){await status(k,'stopped');enqueue(k,'start',null)}
        continue
      }
      if(row.status==='waiting'){
        if(rows.filter(r=>r.status==='ready').length<settings.maxRunning)enqueue(k,'start',null)
      }else if(row.status==='ready'&&!busy(k)){
        if(row.deadline&&row.deadline<=new Date()){
          if(row.applied===row.desired)await db.query('UPDATE projects SET deadline=NULL WHERE key=$1',[k])
          else enqueue(k,'apply',null)
        }
        else if(settings.idleMinutes&&!proxy.connected(k)&&Date.now()-row.last_active>settings.idleMinutes*60000)enqueue(k,'stop',null)
      }
    }
  }
  return {enqueue,open,maintain,busy:k=>active.has(k)}
}
