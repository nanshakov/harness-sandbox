import {randomUUID} from 'node:crypto'
import {audit,requireThat} from './db.mjs'
import {initSecret,modelKey} from './host.mjs'
import {baseURL,probe,vault} from './provider-http.mjs'
import {validKey,validSession} from '../runtime/space-paths.mjs'

const builtin='strata'
const providerFields='id,name,url,slots,timeout_s,enabled,checked_at,healthy,version,credential IS NOT NULL AS has_key'
const yes=(condition,message)=>requireThat(condition,message,400)
const range=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max
const text=(s,n)=>typeof s==='string'&&s.trim().length>0&&s.length<=n&&!/[\x00-\x1f]/.test(s)
export function scopeOf({key,sessionId}){
  yes(key===undefined||key===''||validKey(key),'Проверьте рабочую область')
  yes(sessionId===undefined||key!==undefined&&validSession(sessionId),'Проверьте диалог')
  return [key??'*',sessionId??'']
}
export function effective({choices,preferred},workspace='*',chat=''){
  const at=(w,c)=>choices.find(s=>s.workspace===w&&s.chat===c)?.model
  return (chat&&at(workspace,chat))||at(workspace,'')||at('*','')||preferred
}
export function providerRegistry(db,{secret,localKey=modelKey}={}){
  const box=vault(secret??Buffer.from(initSecret('providers.secret',false),'base64url'))
  const credential=p=>p.id===builtin?localKey():box.open(p.credential,p.id,p.url)
  const get=async id=>{
    const row=await db.one('SELECT * FROM llm_providers WHERE id=$1',[id])
    requireThat(row,'Провайдер отсутствует',404)
    return row
  }
  async function catalog(owner){
    const row=await db.one('SELECT allowed,preferred,allow_external FROM llm_access WHERE owner=$1',[owner])
    const allowed=row?.allowed??[builtin]
    const models=await db.query(`SELECT m.id,m.remote_id,m.provider,p.name,m.context_tokens,m.output_tokens
      FROM llm_models m JOIN llm_providers p ON p.id=m.provider
      WHERE m.id=ANY($1::text[]) AND (p.id='strata' OR $2) AND p.enabled AND m.enabled
      ORDER BY p.id='strata' DESC,p.name,m.remote_id`,[allowed,row?.allow_external??false])
    const choices=await db.query('SELECT workspace,chat,model FROM llm_choices WHERE owner=$1',[owner])
    return {models,choices,preferred:row?.preferred??builtin}
  }
  async function choose(owner,input){
    const [workspace,chat]=scopeOf(input)
    const {model}=input
    yes(model===null||text(model,64),'Выберите модель')
    const result=await catalog(owner)
    const next=effective({...result,choices:result.choices.filter(c=>c.workspace!==workspace||c.chat!==chat)},workspace,chat)
    const entry=result.models.find(m=>m.id===(model??next))
    requireThat(entry,'Модель недоступна. Выберите другую модель.',403)
    requireThat(entry.provider===builtin||input.confirmExternal===true,'Подтвердите передачу данных внешнему провайдеру',409)
    await db.transaction(async q=>{
      if(model===null)await q('DELETE FROM llm_choices WHERE owner=$1 AND workspace=$2 AND chat=$3',[owner,workspace,chat])
      else await q(`INSERT INTO llm_choices(owner,workspace,chat,model) VALUES($1,$2,$3,$4)
        ON CONFLICT(owner,workspace,chat) DO UPDATE SET model=excluded.model`,[owner,workspace,chat,model])
      await audit(q,owner,'model-choice',model??'inherit')
    })
    return catalog(owner)
  }
  async function resolve(project,workspace,chat){
    const row=await db.one(`SELECT u.id AS owner,m.id,m.remote_id,m.provider,m.context_tokens,m.output_tokens,
      m.completion_limit,m.stream_usage,m.version AS model_version,p.version,p.url,p.credential,p.timeout_s,p.slots
      FROM projects j JOIN users u ON u.id=j.owner_id
      LEFT JOIN llm_access a ON a.owner=u.id
      JOIN llm_models m ON m.id=coalesce((
        SELECT model FROM llm_choices c WHERE c.owner=u.id AND
          (c.workspace='*' OR c.workspace=$2) AND (c.chat='' OR c.chat=$3)
        ORDER BY (c.chat<>'') DESC,(c.workspace<>'*') DESC LIMIT 1
      ),a.preferred,'strata')
      JOIN llm_providers p ON p.id=m.provider
      WHERE j.key=$1 AND NOT u.disabled AND NOT u.must_change AND j.status IN ('ready','starting')
        AND (j.deadline IS NULL OR j.deadline>now()) AND m.enabled AND p.enabled
        AND m.id=ANY(coalesce(a.allowed,ARRAY['strata'])) AND (p.id='strata' OR a.allow_external)`,
      [project,workspace,chat])
    requireThat(row,'Модель недоступна. Проверьте выбор модели и права доступа.',403)
    return row
  }
  async function record(row,usage,failed=false){
    await db.query(`INSERT INTO llm_usage(owner,model,requests,failures,unreported,input_tokens,output_tokens,total_tokens)
      VALUES($1,$2,1,$3,$4,$5,$6,$7)
      ON CONFLICT(day,owner,model) DO UPDATE SET requests=llm_usage.requests+1,
      failures=llm_usage.failures+excluded.failures, unreported=llm_usage.unreported+excluded.unreported,
      input_tokens=llm_usage.input_tokens+excluded.input_tokens,output_tokens=llm_usage.output_tokens+excluded.output_tokens,
      total_tokens=llm_usage.total_tokens+excluded.total_tokens`,
    [row.owner,row.id,failed?1:0,usage?0:1,usage?.input??0,usage?.output??0,usage?.total??0])
  }
  async function list(){
    const providers=await db.query("SELECT "+providerFields+" FROM llm_providers ORDER BY id='strata' DESC,name")
    const models=await db.query('SELECT * FROM llm_models ORDER BY remote_id')
    const users=await db.query(`SELECT u.id,u.login,a.allowed,a.preferred,a.allow_external FROM users u
      LEFT JOIN llm_access a ON u.id=a.owner ORDER BY u.login`)
    const totals=await db.query(`SELECT owner,model,sum(requests) AS requests,sum(failures) AS failures,
      sum(unreported) AS unreported,sum(input_tokens) AS input,sum(output_tokens) AS output,sum(total_tokens) AS total
      FROM llm_usage GROUP BY owner,model ORDER BY sum(total_tokens) DESC`)
    return {providers,models,users,totals}
  }
  async function admin(user,d){
    requireThat(user.role==='admin')
    const {id,action}=d
    if(action==='llmList')return list()
    if(action==='llmProbe'){
      const p=await get(id)
      const model=d.model?await db.one('SELECT * FROM llm_models WHERE provider=$1 AND id=$2',[id,d.model]):null
      yes(!d.model||model,'Выберите модель провайдера')
      let ok=false
      try{
        const result=await probe(p,credential(p),model)
        if(model)await record({owner:user.id,id:model.id},result.usage)
        ok=true
        return result
      }catch(e){
        if(model)await record({owner:user.id,id:model.id},null,true)
        requireThat(false,e.status?e.message:'Сбой при обращении к API',e.status||502)
      }finally{
        await db.query('UPDATE llm_providers SET checked_at=now(),healthy=$2 WHERE id=$1 AND version=$3',[id,ok,p.version])
        await audit(db.query,user.id,model?'model-test':'model-check',model?.id??id)
      }
    }
    const key=id||randomUUID()
    try{
      await db.transaction(async q=>{
        if(action==='llmProvider'){
          yes(range(d.slots,1,128)&&range(d.timeout_s,1,7200)&&typeof d.enabled==='boolean','Проверьте параллельность, таймаут и статус')
          const [old]=id?await q('SELECT * FROM llm_providers WHERE id=$1 FOR UPDATE',[id]):[]
          requireThat(!id||old&&old.version===d.version,'Провайдер изменился. Обновите список.',409)
          if(id===builtin){
            yes(d.enabled&&!d.key&&!d.clearKey,'Локальная Strata управляется на сервере')
            await q('UPDATE llm_providers SET slots=$2,timeout_s=$3,version=version+1 WHERE id=$1',[id,d.slots,d.timeout_s])
          }else{
            yes(text(d.name,80),'Укажите имя провайдера')
            yes(!d.key||typeof d.key==='string'&&/^[\x21-\x7e]{1,4096}$/.test(d.key),'Проверьте формат ключа')
            const url=baseURL(d.url,!!(d.key||old?.credential&&!d.clearKey))
            yes(!old||url===old.url,'Для нового адреса создайте отдельное подключение')
            const encrypted=d.key?box.seal(d.key,key,url):d.clearKey?null:old?.credential??null
            await q(`INSERT INTO llm_providers(id,name,url,slots,timeout_s,enabled,credential)
              VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET name=excluded.name,slots=excluded.slots,
              timeout_s=excluded.timeout_s,enabled=excluded.enabled,credential=excluded.credential,
              version=llm_providers.version+1,checked_at=null,healthy=null`,[key,d.name.trim(),url,d.slots,d.timeout_s,d.enabled,encrypted])
          }
        }else if(action==='llmModel'){
          yes(id!==builtin&&d.provider!==builtin,'Параметры Strata задаются на сервере')
          yes(text(d.remote_id,200)&&!/[\s]/.test(d.remote_id),'Укажите идентификатор модели')
          yes(range(d.context_tokens,1024,10000000)&&range(d.output_tokens,1,d.context_tokens-1),'Лимит ответа должен быть меньше контекста')
          yes([d.enabled,d.stream_usage,d.completion_limit].every(v=>typeof v==='boolean'),'Проверьте параметры модели')
          const [p]=await q('SELECT id FROM llm_providers WHERE id=$1',[d.provider])
          yes(p,'Выберите провайдера')
          if(id){
            const [old]=await q('SELECT * FROM llm_models WHERE id=$1 FOR UPDATE',[id])
            requireThat(old&&old.version===d.version&&old.provider===d.provider&&old.remote_id===d.remote_id,'Обновите список моделей',409)
          }
          await q(`INSERT INTO llm_models(id,provider,remote_id,context_tokens,output_tokens,enabled,stream_usage,completion_limit)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO UPDATE SET context_tokens=excluded.context_tokens,
            output_tokens=excluded.output_tokens,enabled=excluded.enabled,stream_usage=excluded.stream_usage,
            completion_limit=excluded.completion_limit,version=llm_models.version+1`,
          [key,d.provider,d.remote_id,d.context_tokens,d.output_tokens,d.enabled,d.stream_usage,d.completion_limit])
        }else if(action==='llmAccess'){
          const {allowed,preferred,allow_external}=d
          yes(Array.isArray(allowed)&&allowed.length>0&&allowed.length<=500&&allowed.every(m=>text(m,64))&&allowed.includes(preferred),'Выберите разрешённую модель по умолчанию')
          yes(typeof allow_external==='boolean'&&(allow_external||allowed.every(x=>x===builtin)),'Включите доступ к внешним моделям')
          requireThat(preferred===builtin||d.confirmExternal===true,'Подтвердите выбор внешней модели по умолчанию',409)
          const models=await q('SELECT m.id FROM llm_models m JOIN llm_providers p ON p.id=m.provider WHERE m.id=ANY($1) AND p.enabled AND m.enabled',[allowed])
          yes(models.length===allowed.length,'Одна из моделей отключена')
          await q(`INSERT INTO llm_access(owner,allowed,preferred,allow_external) VALUES($1,$2,$3,$4)
            ON CONFLICT(owner) DO UPDATE SET allowed=excluded.allowed,preferred=excluded.preferred,allow_external=excluded.allow_external`,
          [id,allowed,preferred,allow_external])
        }else requireThat(false)
        await audit(q,user.id,action,key)
      })
    }catch(error){
      if(error.code==='23505')requireThat(false,'Адрес или модель уже зарегистрированы',409)
      throw error
    }
    return {id:key}
  }
  return {admin,catalog,choose,resolve,record,token:row=>credential({...row,id:row.provider})}
}
