import { spawn } from 'node:child_process'
import { join,resolve } from 'node:path'
import { readdirSync,lstatSync,mkdirSync,readFileSync } from 'node:fs'
import { composeName,projectPattern } from './snapshots/state.mjs'
import { readLimits } from './runtime/limits.mjs'

const validFile=file=>typeof file==='string' && !/[\\/:<>?"*|\x00-\x1f]/.test(file) && /\.zip$/i.test(file)
function inbox(project){
  let folder=import.meta.dirname
  for(const name of ['.local','skills','inbox',project]){
    folder=join(folder,name)
    mkdirSync(folder,{recursive:true})
    if(!lstatSync(folder).isDirectory())throw Error('Проверьте входящую папку навыков')
  }
  const names=readdirSync(folder,{withFileTypes:true}).filter(e=>e.isFile()&&validFile(e.name)).map(e=>e.name)
  return {folder,names}
}
function zip(file,L){
  const info=lstatSync(file)
  if(!info.isFile() || info.size>L.skillZipMiB*1024*1024)throw Error('Нужен обычный ZIP размером до '+L.skillZipMiB+' МиБ')
  return readFileSync(file).toString('base64')
}
export function exchange(container,input,L=readLimits()){
  return new Promise((ok,fail)=>{
    const task=spawn('docker',['exec','-i',container,'node','/opt/box/space-command.mjs'],
      {windowsHide:true,timeout:L.statusSeconds*1000,stdio:['pipe','pipe','ignore']})
    const parts=[]
    task.stdout.on('data',chunk=>parts.push(chunk))
    task.on('error',fail)
    task.stdin.on('error',fail)
    task.on('close',code=>{
      if(code!==0)return fail(Error('Для рабочих областей нужен запущенный Harness с обновлённым образом. Примените сборку в «Окружениях».'))
      try{
        const result=JSON.parse(Buffer.concat(parts).toString())
        if(result.error)throw Error(result.error)
        ok(result)
      }catch(e){fail(e)}
    })
    task.stdin.end(JSON.stringify(input))
  })
}
export async function spaceAction(project,input){
  if(typeof project!=='string'||!projectPattern.test(project))throw Error('Недопустимый проект')
  const L=readLimits()
  const {folder,names}=process.env.BOX_MULTIUSER?{folder:null,names:[]}:inbox(project)
  if(input.action==='inbox'){
    if(!names.includes(input.file))throw Error('Выберите ZIP из входящей папки проекта')
    input={action:'install',data:zip(join(folder,input.file),L)}
  }
  const result=await exchange(composeName(project)+'-harness-1',input,L)
  return {...result,folder,names,maxZip:L.skillZipMiB,titleLimit:L.spaceTitleChars}
}
export async function spacesCli(project,[action='list',first,second,...rest]){
  let input
  if(action==='list')input={action}
  else if(action==='chat'||action==='create')input={action,key:first==='.'?'':first,title:[second,...rest].join(' ')}
  else if(action==='install'&&first)input={action,data:zip(resolve(first),readLimits())}
  else if(action==='inbox')input={action,file:first}
  else if(['version','revoke','inspect'].includes(action))input={action,id:first}
  else if(['profile','skill'].includes(action)){
    const [key,sessionId]=first.split('/')
    const target=key==='@'?{}:{key:key==='.'?'':key,sessionId}
    input=action==='skill'?{action,...target,name:second,value:rest[0]}:
      {action,...target,value:second?.startsWith('{')?JSON.parse(second):second}
  }else return console.log('spaces list | create KEY TITLE | chat KEY TITLE | install FILE.zip | inbox NAME.zip | inspect ID | version ID | revoke ID | skill TARGET NAME on|off|auto | profile TARGET code|dialog|default|auto|JSON\nTARGET = @ (project), . (root), KEY, KEY/SESSION')
  console.log(JSON.stringify(await spaceAction(project,input),null,2))
}
