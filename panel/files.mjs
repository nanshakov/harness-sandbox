import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { once } from 'node:events'
import { environments } from '../environments.mjs'
import { readLimits } from '../runtime/limits.mjs'
import { composeName, journalFor, locked, projectPattern, state, volumeKey } from '../snapshots/state.mjs'
import { fileVolume } from '../snapshots/docker.mjs'

const helper=readFileSync(new URL('./volume-helper.cjs',import.meta.url),'utf8')
function check(ok,message='Некорректный запрос к файловому менеджеру'){
  if(!ok) throw Error(message)
}
function target(data,action){
  const {project,box,parts}=data
  check(typeof project==='string' && projectPattern.test(project))
  check(typeof box==='string' && /^[a-z][a-z0-9-]{0,30}$/.test(box) &&
    (box==='harness' || Object.hasOwn(environments(project),box)) && box!=='gateway','Неизвестное окружение')
  check(Array.isArray(parts) && (parts.length || action==='list') && parts.every(s=>
    typeof s==='string' && s && s!=='.' && s!=='..' && s.isWellFormed() &&
    !/[\/\\\x00-\x1f\x7f\uFFFD]/.test(s) && Buffer.byteLength(s)<=255) &&
    Buffer.byteLength(parts.join('/'))<4096,'Недопустимый путь внутри тома')
  const workspace=box==='harness' && parts[0]==='workspace'
  check(!workspace || !['host','tools'].includes(parts[1]),'Используйте переключатель окружений или настройки подключений')
  const group=composeName(project)
  const volume=state(project).volumes[box] ?? group+'_'+volumeKey(box)
  if(action!=='list') check(data.revision===volume,'Том изменился. Обновите список файлов.')
  return {group,volume,workspace:workspace && parts.length===1}
}

async function execute(data,action,L,req,res,signal){
  const {group,volume,workspace}=target(data,action)
  const {box,parts,project}=data
  const writable=action==='upload'||action==='mkdir'
  if(writable) check(!existsSync(journalFor(project)),'Сначала завершите восстановление после паузы')
  const options={action,parts,workspace}
  if(action==='list'){
    const {page=0,filter='',hidden=false}=data
    check(Number.isSafeInteger(page) && page>=0 && typeof hidden==='boolean' &&
      typeof filter==='string' && filter.length<=255)
    Object.assign(options,{page,filter:filter.toLowerCase(),hidden,rows:L.filePageRows,directories:data.directories===true})
  }
  if(action==='upload'){
    const length=Number(req.headers['content-length'])
    check(Number.isSafeInteger(length) && length>=0 && length<=L.fileUploadMiB*1024*1024,
      'Нужен файл размером до '+L.fileUploadMiB+' МиБ')
    options.length=length
    options.seconds=L.fileTransferSeconds
  }
  if(action==='preview') options.preview=L.filePreviewKiB*1024
  const image=await fileVolume(group,box,volume,signal)
  signal.throwIfAborted()
  const helperName='harness-files-'+randomUUID()
  const child=spawn('docker',['run','--rm','--name',helperName,'--pull=never','--network=none','--read-only',
    '--user=1000:1000','--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit='+L.pids,
    '--memory='+L.workerMiB+'m','--cpus='+L.cpuCores,
    '--mount','type=volume,source='+volume+',target=/data,volume-nocopy'+(writable?'':',readonly'),
    ...(action==='upload'?['-i']:[]),'--entrypoint=/usr/local/bin/node',image,'-e',helper,'--',
    Buffer.from(JSON.stringify(options)).toString('base64url')],
    {windowsHide:true,stdio:[action==='upload'?'pipe':'ignore','pipe','pipe']})
  const done=new Promise(resolve=>{
    child.once('error',()=>resolve(-1))
    child.once('close',code=>resolve(code))
  })
  let stderr=''
  child.stderr.setEncoding('utf8').on('data',s=>{if(stderr.length<L.panelLogKiB*1024)stderr+=s})
  let interrupted=false
  const stop=()=>{
    interrupted=true
    child.stdin?.destroy()
    child.kill()
  }
  let grace
  const interrupt=()=>{
    if(!child.stdin) return stop()
    // Let the helper handle early EOF and unlink its temporary file before
    // terminating a stalled CLI. Never publish an incomplete request body.
    req.unpipe(child.stdin)
    child.stdin.end()
    grace=setTimeout(stop,L.dockerInfoSeconds*1000)
  }
  signal.addEventListener('abort',interrupt,{once:true})
  const chunks=[]
  try{
    if(action==='upload'){
      child.stdin.on('error',()=>{}) // Docker reports the failure on stderr.
      req.pipe(child.stdin)
    }
    if(action==='download'){
      const name=encodeURIComponent(parts.at(-1)).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))
      res.setHeader('Content-Type','application/octet-stream')
      res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+name)
    }
    for await(const chunk of child.stdout){
      if(action!=='download') chunks.push(chunk)
      else if(!res.write(chunk)) await once(res,'drain',{signal})
    }
    const code=await done
    signal.throwIfAborted()
    if(code!==0) throw Error(stderr.trim()||'Не удалось выполнить операцию в Docker')
    if(action==='download') return res.end()
    const result=JSON.parse(Buffer.concat(chunks).toString())
    if(action==='list') Object.assign(result,{revision:volume,maxMiB:L.fileUploadMiB})
    return result
  }finally{
    signal.removeEventListener('abort',interrupt)
    clearTimeout(grace)
    if(child.stdin) req.unpipe(child.stdin)
    if(child.exitCode===null && !child.signalCode) stop()
    await done
    // Killing the CLI between Docker create and start bypasses --rm.
    // Only the helper with this request's random name can be removed.
    if(interrupted) await new Promise(resolve=>execFile('docker',['rm','-f',helperName],
      {windowsHide:true,timeout:L.dockerInfoSeconds*1000},()=>resolve()))
  }
}

export function fileManager(){
  let active=0
  const tickets=new Map()
  async function handle(action,data,req,res){
    const L=readLimits()
    if(action==='ticket'){
      target(data,action)
      check(tickets.size<L.panelHistory,'Слишком много ожидающих скачиваний')
      const key=randomUUID()
      const {box,project,parts,revision}=data
      tickets.set(key,{box,project,parts,revision})
      setTimeout(()=>tickets.delete(key),L.fileTicketSeconds*1000).unref()
      return {url:'/download/'+key}
    }
    if(action==='download'){
      const key=req.url.slice('/download/'.length)
      data=tickets.get(key)
      tickets.delete(key)
      check(data,'Ссылка истекла. Скачайте файл заново из панели.')
    }
    check(active<L.panelParallel,'Дождитесь завершения передачи файлов')
    active++
    const abort=new AbortController()
    const seconds=['upload','download'].includes(action)?L.fileTransferSeconds:L.dockerInfoSeconds
    const timer=setTimeout(()=>abort.abort(Error('Истекло время операции с файлами')),seconds*1000)
    const cancel=()=>{
      if(action==='download'||action==='upload') abort.abort(Error('Передача прервана'))
    }
    if(action==='upload') req.once('error',cancel)
    res.once('close',cancel)
    try{
      if(res.destroyed) cancel()
      abort.signal.throwIfAborted()
      const run=()=>execute(data,action,L,req,res,abort.signal)
      return await (action==='upload'||action==='mkdir'?locked(run):run())
    }finally{
      active--
      clearTimeout(timer)
      res.off('close',cancel)
    }
  }
  return {handle,busy:()=>active>0}
}
