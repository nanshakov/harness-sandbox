import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {spawn} from 'node:child_process'
import {root,docker,childEnv} from './host.mjs'
import {audit,requireThat} from './db.mjs'
import {composeName} from '../snapshots/state.mjs'
import {workerName} from '../runtime/packages.mjs'

const builtins=['harness','gateway','node','python','kali','excel','browser','office','media']
const tagFor=(name,code)=>'localhost/harness-base/'+name+':'+code
function build(args,recipe){
  return new Promise((ok,fail)=>{
    const task=spawn('docker',['build',...args,'.'],{cwd:root,windowsHide:true,env:childEnv('system'),timeout:3600000,stdio:['pipe','ignore','pipe']})
    let error=''
    task.stderr.on('data',s=>{error=(error+s).slice(-2000)})
    task.stdin.on('error',()=>{})
    task.on('error',fail)
    task.on('close',code=>code===0?ok():fail(Error(error||'Ошибка сборки')))
    task.stdin.end(recipe)
  })
}
async function inspect(name,image,config={}){
  const [id,user,os]=JSON.parse(await docker(['image','inspect','--format','[{{json .Id}},{{json .Config.User}},{{json .Os}}]',image]))
  requireThat(user==='1000:1000'&&os==='linux','Неверные права в образе '+name,400)
  const binary=['python','excel'].includes(name)||config.image?'/opt/box/node':'node'
  const script=({gateway:'gateway',harness:'agent',browser:'browser',excel:'python',python:'python'})[name]||'worker'
  await docker(['run','--rm','--pull=never','--network=none','--read-only','--cap-drop=ALL','--entrypoint',binary,image,'--check','/opt/box/'+script+'.mjs'])
  return {image,id,config}
}
// Upgrade the panel protocol without reinstalling DSH or rebuilding user tools.
async function updateAdapters(manifest,code){
  for(const name of ['harness','gateway']){
    const base=manifest.images[name]
    const image=tagFor(name,code)
    const files=name==='harness'?'runtime/space-settings.mjs runtime/spaces-plugin.mjs runtime/space-delete.mjs runtime/space-command.mjs runtime/agent.mjs':'runtime/gateway.mjs'
    await build(['-f','-','--pull=false','-t',image],'FROM '+base.image+'\nCOPY '+files+' /opt/box/\n')
    manifest.images[name]=await inspect(name,image,base.config)
  }
}
export async function registerCurrent(db,fresh=false){
  if(await db.one('SELECT id FROM releases LIMIT 1'))throw Error('Каталог уже инициализирован')
  const environments=JSON.parse(readFileSync(join(root,'environments.json'),'utf8'))
  const manifest={images:{},defaults:['node','python']}
  const code='base-'+randomUUID().slice(0,8)
  for(const name of ['gateway','harness',...Object.keys(environments)]){
    const service=environments[name]?name+'-tools':name
    if(fresh){
      const tag=tagFor(name,code)
      const config=environments[name]
      const stage=config?.target??(config?'external-worker':name)
      await build(['--target',stage,'-t',tag,...(config?.image?['--build-arg','TOOL_BASE='+config.image]:[])])
      manifest.images[name]=await inspect(name,tag,config)
      continue
    }
    const [image,work]=JSON.parse(await docker(['inspect','--format','[{{json .Image}},{{json (index .Config.Labels "com.docker.compose.project.working_dir")}}]',composeName('default')+'-'+service+'-1']))
    requireThat(resolve(work)===root,'Контейнер другой установки')
    const tag=tagFor(name,code)
    await docker(['image','tag',image,tag])
    manifest.images[name]=await inspect(name,tag,environments[name])
    console.log('Базовый образ',name,tag)
  }
  if(fresh){
    validateTools(manifest.defaults,manifest)
    await db.query("INSERT INTO releases(manifest,title,status) VALUES($1,'Базовый серверный выпуск','active')",[manifest])
    return
  }
  const base=structuredClone(manifest)
  await updateAdapters(manifest,code+'-server')
  await db.transaction(async q=>{
    await q("INSERT INTO releases(manifest,title,status) VALUES($1,'Исходные локальные образы','blocked'),($2,'Базовый серверный выпуск','active')",[base,manifest])
  })
}
export async function candidate(db,user,{target,source,title,defaults,clean=true,upgrade=false}){
  const {manifest}=await db.one("SELECT manifest FROM releases WHERE status='active'")
  requireThat(typeof title==='string'&&title.trim()&&title.length<=90,'Требуется название выпуска',400)
  const names=target==='all'?Object.keys(manifest.images):['template','@server'].includes(target)?[]:[target]
  const code='r-'+randomUUID()
  if(target==='@server'){
    requireThat(!upgrade&&!clean,'Для обновления адаптеров снимите флаги чистой сборки и обновления пакетов',400)
    await checkImages(manifest)
    await updateAdapters(manifest,code)
  }
  for(const name of names){
    const builtin=builtins.includes(name)
    requireThat(builtin||(typeof name==='string'&&workerName(name)&&!['template','all','constructor','prototype'].includes(name)),'Недопустимое имя образа',400)
    const previous=manifest.images[name]?.config
    const external=builtin?null:(target==='all'?previous?.image:source||previous?.image)
    requireThat(builtin||/^[a-z0-9][a-z0-9._:/-]+@sha256:[a-f0-9]{64}$/.test(external),'Нужна ссылка на внешний образ с digest',400)
    const stage=external?'external-worker':(['harness','gateway'].includes(name)?name:name+'-worker')
    const tag=tagFor(name,code)
    await build(['--target',stage,'-t',tag,...(clean?['--pull','--no-cache']:[]),...(external?['--build-arg','TOOL_BASE='+external]:[])])
    if(upgrade&&builtin){
      // A new layer per built-in Debian/Kali target. Never run this recipe on an external image.
      const stageTag=tag+'-unpatched'
      await docker(['image','tag',tag,stageTag])
      await build(['--no-cache','--pull=false','-f','-','-t',tag],
        ['FROM '+stageTag,'USER 0:0',
          'RUN apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update && DEBIAN_FRONTEND=noninteractive apt-get -y --no-remove upgrade && apt-get clean && rm -rf /var/lib/apt/lists/*',
          'USER 1000:1000',''].join('\n'))
    }
    manifest.images[name]=await inspect(name,tag,external?{image:external}:previous||{target:stage})
  }
  manifest.build={target,clean:!!clean,upgrade:!!upgrade,created:new Date().toISOString()}
  if(defaults)manifest.defaults=validateTools(defaults,manifest)
  const row=await db.one('INSERT INTO releases(manifest,title) VALUES($1,$2) RETURNING id',[manifest,title])
  await audit(db.query,user.id,'release-build',row.id)
  return row
}
export function validateTools(tools,manifest){
  requireThat(Array.isArray(tools)&&tools.length&&new Set(tools).size===tools.length&&tools.every(k=>typeof k==='string'&&Object.hasOwn(manifest.images,k)&&!['harness','gateway'].includes(k)),'Проверьте выбранные инструменты',400)
  return tools
}
export async function checkImages(manifest){
  for(const [name,item] of Object.entries(manifest.images)){
    const id=await docker(['image','inspect','--format','{{.Id}}',item.image])
    requireThat(id===item.id,'Образ изменён или отсутствует · '+name,409)
  }
}
export async function releaseAction(db,user,{action,id,project,deadline}){
  const item=await db.one("SELECT * FROM releases WHERE id=$1 AND status<>'blocked'",[id])
  requireThat(item,'Выпуск недоступен',404)
  if(action!=='block')await checkImages(item.manifest)
  await db.transaction(async q=>{
    await q('SELECT pg_advisory_xact_lock(47833)')
    const [latest]=await q("SELECT status FROM releases WHERE id=$1 AND status<>'blocked' FOR UPDATE",[id])
    requireThat(latest,'Выпуск недоступен',409)
    if(action==='publish'){
      await q("UPDATE releases SET status='previous' WHERE status='active'")
      await q("UPDATE releases SET status='active' WHERE id=$1 AND status<>'blocked'",[id])
    }else if(action==='block'){
      requireThat(latest.status!=='active','Сначала опубликуйте исправленный выпуск',409)
      await q("UPDATE releases SET status='blocked' WHERE id=$1 AND status<>'active'",[id])
      await q("UPDATE projects SET desired=(SELECT id FROM releases WHERE status='active'),deadline=now() WHERE desired=$1 OR applied=$1",[id])
    }else{
      requireThat(latest.status!=='draft'||project,'Черновик доступен для пилота одного проекта',409)
      const rows=await q("UPDATE projects SET desired=$1,deadline=$2 WHERE ($3::text IS NULL OR key=$3) RETURNING key,tools",[id,deadline||null,project||null])
      requireThat(rows.length,'Нет проекта для назначения',404)
      for(const row of rows)validateTools(row.tools,item.manifest)
    }
    await audit(q,user.id,'release-'+action,id)
  })
  return {ok:true}
}
