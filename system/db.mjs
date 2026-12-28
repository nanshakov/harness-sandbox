import pg from 'pg'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {dir,initSecret,defaultModel} from './host.mjs'
import {readLimits} from '../runtime/limits.mjs'

const options={database:'harness',port:55432,host:'127.0.0.1',connectionTimeoutMillis:5000,statement_timeout:12000}
export async function migrate(){
  const db=new pg.Client({...options,user:'postgres',password:initSecret('db.secret')})
  await db.connect()
  try{
    await db.query('BEGIN')
    await db.query('SELECT pg_advisory_xact_lock(47831)')
    if(!(await db.query("SELECT FROM pg_roles WHERE rolname='harness_panel'")).rowCount){
      await db.query("CREATE ROLE harness_panel LOGIN PASSWORD '"+initSecret('panel.secret')+"'")
    }
    await db.query(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'))
    const encrypted=await db.query('SELECT 1 FROM llm_providers WHERE credential IS NOT NULL LIMIT 1')
    initSecret('providers.secret',!encrypted.rowCount)
    await seedModels(db)
    await db.query('COMMIT')
  }finally{await db.end()}
}
export async function seedModels(db){
  const l=readLimits()
  await db.query("INSERT INTO llm_providers(id,name,url,slots,timeout_s) VALUES('strata','Strata','http://127.0.0.1:8091/v1',$1,$2) ON CONFLICT(id) DO NOTHING",[l.modelSlots,l.upstreamSeconds])
  await db.query("INSERT INTO llm_models(id,provider,remote_id,context_tokens,output_tokens) VALUES('strata','strata',$1,$2,$3) ON CONFLICT(id) DO UPDATE SET remote_id=excluded.remote_id,context_tokens=excluded.context_tokens,output_tokens=excluded.output_tokens",[defaultModel(),l.contextTokens,l.replyTokens])
}
export function database(){
  const pool=new pg.Pool({...options,user:'harness_panel',password:readFileSync(join(dir,'panel.secret'),'utf8').trim()})
  pool.on('error',e=>console.error('PostgreSQL',e.code))
  const query=async (sql,params=[])=>(await pool.query(sql,params)).rows
  const one=async (...args)=>(await query(...args))[0]
  async function transaction(fn){
    const c=await pool.connect()
    try{
      await c.query('BEGIN')
      const result=await fn(async (sql,p=[])=>(await c.query(sql,p)).rows)
      await c.query('COMMIT')
      return result
    }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e}
    finally{c.release()}
  }
  return {query,one,transaction,close:()=>pool.end()}
}
export const audit=(q,actor,action,object)=>q('INSERT INTO audit_events(actor,action,object) VALUES ($1,$2,$3)',[actor,action,object])
export function requireThat(ok,message='Доступ запрещён',status=403){
  if(!ok)throw Object.assign(Error(message),{status})
}
