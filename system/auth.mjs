import {randomBytes,scrypt,timingSafeEqual,createHash} from 'node:crypto'
import {promisify} from 'node:util'
import {secret} from './host.mjs'
import {requireThat,audit} from './db.mjs'

const derive=promisify(scrypt)
export const digest=value=>createHash('sha256').update(value).digest('hex')
export function cookie(req,key){
  const prefix=key+'='
  return req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith(prefix))?.slice(prefix.length)
}
export function setCookie(res,name,value,secure){
  res.setHeader('Set-Cookie',name+'='+value+'; Path=/; HttpOnly; SameSite=Lax'+(secure?'; Secure':'')+(value?'':'; Max-Age=0'))
}
function normalize(name){
  requireThat(typeof name==='string'&&/^[\p{L}\p{N}_.-]{2,40}$/u.test(name),'Никнейм от 2 до 40 букв, цифр, точек или дефисов',400)
  return name.normalize('NFKC').toLowerCase()
}
let hashing=0
export async function passwordHash(password,salt=randomBytes(16).toString('hex')){
  requireThat(typeof password==='string'&&password.length>=10&&password.length<=256,'Пароль от 10 до 256 символов',400)
  requireThat(hashing<3,'Повторите вход позже',429)
  hashing++
  try{
    const key=await derive(password,salt,64,{N:131072,r:8,p:1,maxmem:160*1024*1024})
    return 'scrypt-17$'+salt+'$'+key.toString('hex')
  }finally{hashing--}
}
async function match(pw,hash){
  const calculated=await passwordHash(pw,hash?.split('$')[1])
  return hash&&timingSafeEqual(Buffer.from(calculated),Buffer.from(hash))
}
export async function createUser(db,actor,{login,password,role='user',mustChange=false}){
  const key=normalize(login)
  requireThat(['user','admin'].includes(role),'Недопустимая роль',400)
  const hash=await passwordHash(password)
  return db.transaction(async q=>{
    const [user]=await q('INSERT INTO users(login,login_key,password_hash,role,must_change) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id',[login,key,hash,role,!!mustChange])
    requireThat(user,'Такой никнейм уже занят',409)
    await audit(q,actor,'create',user.id)
    return user
  })
}
export function authentication(db,secure,invalidate){
  const name=secure?'__Host-hs':'hs_local'
  const attempts=new Map()
  function limit(key,max){
    const now=Date.now()
    for(const [k,v] of attempts)if(v.until<=now)attempts.delete(k)
    const row=attempts.get(key)??{n:0,until:now+60000}
    attempts.set(key,row)
    requireThat(++row.n<=max,'Слишком много попыток. Повторите вход через минуту.',429)
  }
  async function login(req,res,data){
    limit('ip:'+req.socket.remoteAddress,45)
    const key=normalize(data.login)
    limit('login:'+key,10)
    const user=await db.one('SELECT * FROM users WHERE login_key=$1',[key])
    const ok=typeof data.password==='string'&&data.password.length>=10&&data.password.length<=256&&await match(data.password,user?.password_hash)
    requireThat(ok&&!user.disabled,'Проверьте никнейм и пароль',401)
    const old=cookie(req,name)
    const sid=secret(),token=digest(sid),csrf=secret()
    await db.transaction(async q=>{
      const changed=await q('UPDATE users SET last_login=now() WHERE id=$1 AND NOT disabled AND password_hash=$2 RETURNING id',[user.id,user.password_hash])
      requireThat(changed.length,'Повторите вход',401)
      await q('INSERT INTO sessions(token,user_id,csrf) VALUES ($1,$2,$3)',[token,user.id,csrf])
      await audit(q,user.id,'login',user.id)
    })
    if(old){
      const token=digest(old)
      const prior=await db.one('DELETE FROM sessions WHERE token=$1 RETURNING user_id',[token])
      if(prior)invalidate(prior.user_id,token)
    }
    setCookie(res,name,sid,secure)
    return session(token)
  }
  async function session(token){
    const row=await db.one(`SELECT u.id,u.login,u.role,u.must_change,s.token,s.csrf,p.key AS project
      FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN projects p ON p.owner_id=u.id
      WHERE s.token=$1 AND NOT u.disabled AND s.created_at>now()-interval '24 hours' AND s.seen>now()-interval '2 hours'`,[token])
    requireThat(row,'Войдите в панель',401)
    await db.query("UPDATE sessions SET seen=now() WHERE token=$1 AND seen<now()-interval '1 minute'",[token])
    return row
  }
  async function current(req){
    const sid=cookie(req,name)
    requireThat(sid,'Войдите в панель',401)
    return session(digest(sid))
  }
  async function logout(user,res){
    await db.query('DELETE FROM sessions WHERE token=$1',[user.token])
    invalidate(user.id,user.token)
    setCookie(res,name,'',secure)
  }
  async function change(actor,{id,action,password,role,currentPassword,mustChange}){
    let original
    if(action==='password'){
      id=actor.id
      const u=await db.one('SELECT password_hash FROM users WHERE id=$1',[id])
      original=u.password_hash
      requireThat(await match(currentPassword,u.password_hash),'Неверный текущий пароль')
    }else requireThat(actor.role==='admin'&&['reset','disable','enable','revoke','role'].includes(action))
    const hash=['password','reset'].includes(action)?await passwordHash(password):null
    await db.transaction(async q=>{
      await q('SELECT pg_advisory_xact_lock(47832)')
      const [target]=await q('SELECT * FROM users WHERE id=$1 FOR UPDATE',[id])
      requireThat(target,'Нет пользователя',404)
      if(original)requireThat(target.password_hash===original,'Пароль изменился. Войдите заново.',409)
      const [live]=await q('SELECT s.token FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1 AND NOT u.disabled AND u.role=$2',[actor.token,actor.role])
      requireThat(live,'Войдите заново',401)
      if(action==='disable'||(action==='role'&&role==='user')){
        const [other]=await q("SELECT id FROM users WHERE role='admin' AND NOT disabled AND id<>$1 LIMIT 1",[id])
        requireThat(other,'Нужен хотя бы один активный администратор',409)
      }
      if(hash)await q('UPDATE users SET password_hash=$1,must_change=$2 WHERE id=$3',[hash,action==='reset'&&!!mustChange,id])
      if(action==='role'){
        requireThat(['admin','user'].includes(role))
        await q('UPDATE users SET role=$1 WHERE id=$2',[role,id])
      }
      if(['disable','enable'].includes(action))await q('UPDATE users SET disabled=$1 WHERE id=$2',[action==='disable',id])
      await q('DELETE FROM sessions WHERE user_id=$1',[id])
      await audit(q,actor.id,action,id)
    })
    invalidate(id)
    return {ok:true}
  }
  return {login,current,session,logout,change}
}
