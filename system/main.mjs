import {fork} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {writeFileSync,existsSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createInterface} from 'node:readline/promises'
import {Writable} from 'node:stream'
import {config,dir,initSecret,initialConfig,siteFile,databaseUp,environment,installed} from './host.mjs'
import {migrate,database} from './db.mjs'
import {createUser,passwordHash} from './auth.mjs'
import {openLocal} from '../panel/platform.mjs'

async function askPassword(){
  if(!process.stdin.isTTY)throw Error('Для пароля нужен интерактивный терминал')
  process.stdout.write('Пароль (скрытый ввод) · ')
  const rl=createInterface({input:process.stdin,output:new Writable({write(c,e,cb){cb()}}),terminal:true})
  try{return await rl.question('')}finally{rl.close();console.log()}
}
async function initialize(args){
  if(installed())throw Error('Установка уже создана')
  for(const name of ['db','panel','queue'])initSecret(name+'.secret')
  if(!existsSync(join(dir,'workspace.json')))writeFileSync(join(dir,'workspace.json'),'{}',{flag:'wx'})
  await databaseUp()
  await migrate()
  const db=database()
  try{
    if(!(await db.one('SELECT id FROM releases LIMIT 1')))await (await import('./catalog.mjs')).registerCurrent(db,args.includes('--build'))
    if(!await db.one("SELECT id FROM users WHERE role='admin'")){
      if(args.includes('--demo')){
        const file=join(dir,'test-users.txt')
        if(!existsSync(file))writeFileSync(file,['admin','tester'].map(login=>login+' '+randomBytes(18).toString('base64url')).join('\n')+'\n',{flag:'wx',mode:0o600})
        for(const row of readFileSync(file,'utf8').trim().split(/\r?\n/)){
          const [login,password]=row.split(' ')
          await createUser(db,null,{login,password,role:login==='admin'?'admin':'user'})
        }
        console.log('Данные для входа · '+file)
      }else await createUser(db,null,{login:'admin',password:await askPassword(),role:'admin'})
    }
    const settings=initialConfig()
    writeFileSync(siteFile,JSON.stringify(settings,null,2),{flag:'wx',mode:0o600})
    console.log('Панель · '+settings.origin)
  }finally{await db.close()}
}
async function serve(){
  await databaseUp()
  const {start}=await import('./server.mjs')
  const {server}=await start(config())
  console.log('Панель · '+config().origin)
  process.send?.({ready:true})
  for(const event of ['SIGINT','SIGTERM'])process.once(event,()=>server.close(()=>process.exit()))
}
export async function main(action,args){
  environment()
  if(action==='install')return initialize(args)
  if(action==='admin'){
    if(args[0]==='migrate')return migrate()
    if(args[0]!=='reset'||!args[1])throw Error('admin reset LOGIN | admin migrate')
    const db=database()
    try{
      const hash=await passwordHash(await askPassword())
      await db.transaction(async q=>{
        const [u]=await q('UPDATE users SET password_hash=$1,must_change=false WHERE login_key=$2 RETURNING id',[hash,args[1].normalize('NFKC').toLowerCase()])
        if(!u)throw Error('Нет пользователя')
        await q('DELETE FROM sessions WHERE user_id=$1',[u.id])
        await q("INSERT INTO audit_events(action,object) VALUES('local-reset',$1)",[u.id])
      })
    }finally{await db.close()}
    return
  }
  if(action==='serve'&&process.argv[1]===import.meta.filename)return serve()
  if(action==='web'){
    const url=config().origin
    const live=await fetch(url+'/live',{signal:AbortSignal.timeout(2500)}).then(r=>r.json()).catch(()=>null)
    if(!live?.multiuser){
      const child=fork(import.meta.filename,['serve'],{detached:true,windowsHide:true,stdio:['ignore','ignore','ignore','ipc']})
      try{
        await new Promise((ok,fail)=>{
          child.once('message',m=>m.ready?ok():fail(Error(m.error)))
          child.once('exit',()=>fail(Error('Не запустилась серверная панель')))
          child.once('error',fail)
        })
      }finally{if(child.connected)child.disconnect();child.unref()}
    }
    return openLocal(url)
  }
  // manager.mjs can have already loaded the legacy state module. Start a clean process.
  const child=fork(import.meta.filename,['serve'],{stdio:'inherit',windowsHide:true})
  await new Promise((ok,fail)=>{child.once('error',fail);child.once('exit',code=>code===0?ok():fail(Error('Сервер остановлен')))})
}
if(process.argv[1]===import.meta.filename){
  main(process.argv[2],process.argv.slice(3)).catch(e=>{
    process.send?.({error:e.message})
    console.error(e.message)
    process.exitCode=1
    setTimeout(()=>process.exit(1),100).unref()
  })
}
