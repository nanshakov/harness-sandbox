import pg from 'pg'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {dir,initSecret} from './host.mjs'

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
    await db.query('COMMIT')
  }finally{await db.end()}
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
