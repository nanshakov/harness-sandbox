// Executed in a disposable, unprivileged Linux container. /data is the
// only project mount. Every lookup is relative to an open directory handle.
const fs = require('node:fs')
const {pipeline} = require('node:stream/promises')
const {randomUUID} = require('node:crypto')
const {O_RDONLY,O_DIRECTORY,O_NOFOLLOW,O_NONBLOCK} = fs.constants
const args = JSON.parse(Buffer.from(process.argv[1],'base64url'))
const {action,parts} = args
const send = result => process.stdout.write(JSON.stringify(result))
const invalid = name => !name || name==='.' || name==='..' || /[\/\\\x00-\x1f\x7f]/.test(name) ||
  name.includes('\uFFFD') || !name.isWellFormed()

async function run(){
  if(parts.some(invalid)) throw Error('Некорректный путь')
  const dirs = [...parts]
  const name = action==='list' ? null : dirs.pop()
  const flags = O_RDONLY|O_DIRECTORY|O_NOFOLLOW
  let fd = fs.openSync('/data',flags)
  const dir = () => '/proc/self/fd/'+fd
  for(const segment of dirs){
    const next = fs.openSync(dir()+'/'+segment,flags)
    fs.closeSync(fd)
    fd = next
  }
  if(action==='list'){
    const rows = fs.readdirSync(dir(),{withFileTypes:true})
      .filter(e=>(!args.directories || e.isDirectory()) && !invalid(e.name) && (!args.workspace || !['host','tools'].includes(e.name)) &&
        (args.hidden || !e.name.startsWith('.')) && e.name.toLowerCase().includes(args.filter))
      .sort((a,b)=>Number(b.isDirectory())-Number(a.isDirectory()) || a.name.localeCompare(b.name,'ru',{numeric:true}))
    const start = args.page * args.rows
    const entries = []
    for(const entry of rows.slice(start,start+args.rows)){
      const stat = fs.lstatSync(dir()+'/'+entry.name,{throwIfNoEntry:false})
      if(!stat) continue
      entries.push({name:entry.name,kind:stat.isDirectory()?'dir':stat.isFile()?'file':'special',
        size:stat.size,modified:stat.mtimeMs})
    }
    return send({entries,total:rows.length,rows:args.rows})
  }
  if(!name) throw Error('Укажите имя')
  const file = dir()+'/'+name
  if(action==='mkdir'){
    fs.mkdirSync(file,{mode:0o700})
    return send({ok:true})
  }
  if(action==='upload'){
    if(fs.lstatSync(file,{throwIfNoEntry:false})) throw Error('Это имя уже занято. Выберите другое имя.')
    const tmp = dir()+'/.upload-'+randomUUID()
    const out = fs.openSync(tmp,'wx',0o600)
    try{
      // Docker stdin may close early when the HTTP client goes away.
      let remaining = args.length
      await pipeline(process.stdin,async function* (input){
        for await(const chunk of input){
          remaining-=chunk.length
          if(remaining<0) throw Error('Некорректный поток')
          yield chunk
        }
        if(remaining!==0) throw Error('Передача прервана')
      },fs.createWriteStream(tmp,{fd:out}),{signal:AbortSignal.timeout(args.seconds*1000)})
      // link fails atomically on an existing destination, including symlinks.
      fs.linkSync(tmp,file)
      return send({ok:true})
    } finally { fs.unlinkSync(tmp) }
  }
  const input = fs.openSync(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK)
  const stat = fs.fstatSync(input)
  if(!stat.isFile()) throw Error('Доступны только обычные файлы')
  if(action==='download'){
    if(stat.size) await pipeline(fs.createReadStream(file,{fd:input,end:stat.size-1}),process.stdout)
    return
  }
  if(action==='preview'){
    const buffer = Buffer.alloc(Math.min(stat.size,args.preview))
    const data = buffer.subarray(0,fs.readSync(input,buffer))
    const truncated = stat.size>args.preview
    if(!data.includes(0)){
      try {
        const text = new TextDecoder('utf-8',{fatal:true}).decode(data,{stream:truncated})
        return send({text,truncated})
      }catch{}
    }
    return send({binary:true})
  }
  throw Error('Неизвестная операция')
}
run().catch(e=>{
  const messages = {ENOENT:'Папка или файл не найдены',EEXIST:'Это имя уже занято. Выберите другое имя.',
    ENOTDIR:'Папка недоступна или является ссылкой',ELOOP:'Переход по ссылке запрещён',
    EACCES:'Недостаточно прав',EPERM:'Операция запрещена',ENOSPC:'В Docker закончилось место',
    ENAMETOOLONG:'Слишком длинное имя'}
  console.error(messages[e.code] || (e.code ? 'Ошибка тома · '+e.code : e.message))
  process.exitCode = 1
})
