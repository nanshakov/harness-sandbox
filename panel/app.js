// A panel left open across an update may still serve the old API and route table.
// Keep its other views and in-memory operation log accessible until it is restarted.
const {snapshotPanel,snapshotActions}=await import('/snapshot-ui.js').catch(()=>({}))
const {mobilePanel}=await import('/mobile-ui.js').catch(()=>({}))
const {pathPicker}=await import('/picker-ui.js').catch(()=>({}))
const {spacePanel}=await import('/spaces-ui.js').catch(()=>({}))
let fileStart,jobFilter={}
const {filePanel}=await import('/files-ui.js').catch(()=>({}))
const {packagePanel,packageActions}=await import('/packages-ui.js').catch(()=>({}))

const $ = s=>document.querySelector(s)
const rail=$('#rail'), page=$('#page'), topbar=$('#top'), modal=$('#modal')
const esc = s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])
const ico = name=>'<svg aria-hidden="true"><use href="/icons.svg#'+name+'"></use></svg>'
const btn = (label,action,icon='',cls='',value='')=>'<button type="button" class="'+cls+'" data-do="'+action+'" data-val="'+esc(value)+'">'+(icon?ico(icon):'')+esc(label)+'</button>'
const ib = (label,action,icon,val='',id='')=>'<button type="button" '+(id?'id="'+id+'"':'')+' title="'+esc(label)+'" aria-label="'+esc(label)+'" class="icon" data-do="'+action+'" data-val="'+esc(val)+'">'+ico(icon)+'</button>'
const opt = (k,title,sel)=>'<option value="'+esc(k)+'" '+(sel===k?'selected':'')+'>'+esc(title)+'</option>'
const tag=(text,cls='')=>'<span class="tag '+cls+'"><i class="dot"></i>'+esc(text)+'</span>'
const blank=text=>'<div class="blank">'+esc(text)+'</div>'
const hint=text=>'<p class="hint">'+esc(text)+'</p>'
const section=(label,action='',count='')=>'<div class="section"><h2>'+esc(label)+(count!==''?'<span class="count">'+esc(count)+'</span>':'')+'</h2>'+action+'</div>'
const date=t=>new Date(t).toLocaleString('ru-RU',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'})
const pretty=obj=>JSON.stringify(obj,null,2)
const titles={node:'Node.js',kali:'Kali Linux',python:'Python 3.11',browser:'Chromium',excel:'Excel · Calc',office:'Office',media:'Media'}
const environmentIcons={node:'brand-node',kali:'brand-kali',python:'brand-python',browser:'brand-browser',excel:'file-text',office:'files',media:'monitor'}
const label=k=>Object.hasOwn(titles,k)?titles[k]:k
const menu={
 home:['Обзор','layout-dashboard'],spaces:['Рабочие области','layers'],env:['Окружения','boxes'],programs:['Программы','package'],jobs:['Задания','list-checks'],history:['Журнал вызовов','history'],files:['Файлы и папки','folders'],browser:['Браузер','globe'],mobile:['Мобильный доступ','smartphone'],snapshots:['Снапшоты','database'],
 checks:['Диагностика','stethoscope'],ops:['Операции','activity'],settings:['Настройки','settings-2']}
const actions={visit:'Открыть Harness',start:'Запуск проекта',stop:'Остановка проекта',build:'Сборка образов',model:'Запуск модели',docker:'Запуск Docker','clear-cache':'Сброс кэша WSL','apply-wsl':'Применить лимиты WSL',import:'Импорт',cookieLoad:'Загрузка cookies',cookieEdit:'Редактор cookies',cookieClear:'Удаление сессии из памяти',logs:'Результат вызова',retry:'Повтор задания',cancel:'Отмена задания',jobStatus:'Состояние задания',config:'Конфигурация Compose',status:'Состояние Docker',mounts:'Подключения',run:'Запуск задания',test:'Проверка',shutdown:'Выключение панели',packages:'Пакеты Kali',search:'Каталог команд'}
const prompts={stop:'Запущенные процессы прервутся. Рабочие тома сохранятся.',start:'Docker применит текущие настройки. При пересоздании контейнера его задания прервутся.',build:'Сборка может скачать пакеты и занять время. После неё примените изменения.',model:'Запустить локальную модель через PowerShell? Потребуется видеопамять.', 'clear-cache':'Сброс затронет кэш всех проектов WSL. Docker и WSL продолжат работать.', 'apply-wsl':'Обновить общий файл .wslconfig? Лимиты вступят в силу при следующем полном запуске WSL.',retry:'Команда повторится с текущими файлами и может снова изменить данные.',cancel:'Остановить выполнение этого задания?',cookieClear:'Закрыть вкладку и отозвать все блоки из памяти браузера? Исходный файл останется.',cookieLoad:'Все диалоги проекта смогут действовать от вашего имени. Открытая вкладка закроется.',shutdown:'Выключатся панель управления и мобильный доступ. Контейнеры и их задания продолжат работу.'}
const account=globalThis.harnessAccount
const adminViews={users:['Пользователи','users'],providers:['Провайдеры и модели','server'],images:['Образы и шаблоны','boxes'],library:['Общие навыки','book-open'],projects:['Проекты и операции','activity']}
if(account?.role==='admin')Object.assign(menu,adminViews)
if(!account&&location.hash.length>1){
 sessionStorage.setItem('panelKey',location.hash.slice(1))
 history.replaceState(null,'',location.pathname)
}
const token=account?.csrf||sessionStorage.getItem('panelKey')
let project=account?.project||localStorage.getItem('project')||'default'
let view='home',state,seq=0,timer,toastTimer,dialogSeq=0,tab='network',selected='node',saved,historyRows=[]
async function api(action,data={},endpoint='/api'){
 const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({project,action,...data})})
 if(account&&res.status===401)location.replace('/')
 const v=await res.json()
 if(!res.ok)throw Error(v.error||'Ошибка запроса')
 return v
}
function notice(text){
 clearTimeout(toastTimer)
 $('#notice').textContent=text;$('#notice').hidden=false
 toastTimer=setTimeout(()=>$('#notice').hidden=true,5000)
}
function error(e){
 if(!modal.open)return notice(e.message)
 const el=$('#msg')
 if(el){el.textContent=e.message;el.hidden=false}
}
function dialog(title,body,wide=false){
 dialogSeq++
 modal.className=wide?'wide':''
 modal.innerHTML='<div class="row"><h2 class="grow">'+esc(title)+'</h2>'+ib('Закрыть','close','x')+'</div><div class="error" id="msg" hidden></div>'+body
 if(!modal.open)modal.showModal()
 return dialogSeq
}
function close(){dialogSeq++;modal.close();modal.replaceChildren()}
modal.oncancel=()=>{dialogSeq++;modal.replaceChildren()}
function confirmAction(title,text,callback,danger=false){
 const n=dialog(title,'<p class="hint">'+esc(text)+'</p><div class="actions">'+btn('Назад','close')+btn('Подтвердить','yes','',danger?'danger':'primary')+'</div>')
 modal.querySelector('[data-do=yes]').onclick=async e=>{
  e.target.disabled=true
  try{await callback()}catch(err){if(n===dialogSeq){e.target.disabled=false;error(err)}}
 }
}
function chrome(){
 const nav=keys=>'<nav>'+keys.map(k=>btn(menu[k][0],'go',menu[k][1],view===k?'active':'',k)).join('')+'</nav>'
 rail.innerHTML='<div class="brand"><div class="mark">'+ico('layers')+'</div><span>Harness <b>Sandbox</b></span></div>'+
 (account?'<div class="sys-account"><button class="project" data-do="sys:profile">'+ico('box')+'<span><small>'+(account.role==='admin'?'Администратор':'Личный проект')+'</small><b>'+esc(account.login)+'</b></span>'+ico('settings-2')+'</button>'+ib('Выйти','sys:logout','power')+'</div>':'<button class="project" data-do="project">'+ico('box')+'<span><small>Проект</small><b>'+esc(project)+'</b></span>'+ico('chevrons-up-down')+'</button>')+
 '<div class="group">Проект</div>'+nav(['home','spaces','env','programs','jobs','history','files','browser','mobile','snapshots'].filter(k=>!account||k!=='mobile'&&(k!=='browser'||state.boxes.some(b=>b.box==='browser'))))+
 (account?nav(['ops','settings'])+(account.role==='admin'?'<div class="group">Администрирование</div>'+nav(Object.keys(adminViews)):''):'<div class="group">Система</div>'+nav(['checks','ops','settings']))+
 '<div class="sidefoot"><a href="/Guide.html" target="_blank" rel="noopener">'+ico('book-open')+'Руководство</a><a href="/Excel.html" target="_blank" rel="noopener">'+ico('file-text')+'Excel и Calc</a><a href="/Roadmap.html" target="_blank" rel="noopener">'+ico('route')+'Планы развития</a>'+
 '<div class="engine">'+ico('brand-docker')+'<span><b>Docker</b><small>'+(state.engine?'Подключён':'Нет соединения')+'</small></span>'+(account?'':ib('Выключить панель','shutdown','power'))+'</div></div>'
 topbar.innerHTML=ib('Меню','menu','menu','','mobile')+'<h1 class="grow">'+(view==='home'?'Обзор проекта':menu[view][0])+'</h1><span class="muted last">Обновлено в '+new Date(state.fetched).toLocaleTimeString('ru-RU')+'</span>'+ib('Обновить','refresh','refresh-cw')+(state.system?.busy?'':state.up?btn('Открыть Harness','visit','arrow-up-right','primary'):view==='home'?'':btn('Запустить','start','play','primary'))
}
function rowState(r){
 if(!r||r.state!=='running')return tag('Остановлен','bad')
 if(r.status.includes('unhealthy'))return tag('Ошибка','fail')
 if(r.status.includes('starting'))return tag('Запуск','work')
 return tag('Работает')
}
const envOptions=()=>state.boxes.map(b=>opt(b.box,label(b.box),selected)).join('')
const worker=box=>state.rows.find(s=>s.service===box+'-tools')
function uptime(r){
 if(r?.state!=='running')return ''
 const value=r.status.replace(/^Up /,'').replace(/ \([^)]*\)$/,'')
 return value.replace(/^Less than a second$/,'< 1 с').replace(/^About (?:an? )?/,'≈ 1 ')
   .replace(/seconds?$/,'с').replace(/minutes?$/,'мин').replace(/hours?$/,'ч')
   .replace(/days?$/,'дн.').replace(/weeks?$/,'нед.').replace(/months?$/,'мес.').replace(/years?$/,'г.')
}
function containerInfo(box){
 const r=worker(box)
 if(!r)return hint('Контейнер пока не создан или Docker недоступен.')
 return '<div class="env-container"><div class="row"><b>'+esc(r.service)+'</b>'+rowState(r)+
  (uptime(r)?'<span class="muted">Время работы · '+esc(uptime(r))+'</span>':'')+'</div>'+
  '<code>'+esc(r.container)+'</code></div>'
}
function envTable(){
 return '<div class="card"><div class="labels envrow"><span>Окружение</span><span>Состояние</span><span>Команды</span><span>Рабочая папка</span></div>'+
 (state.boxes.map(b=>{
 const r=worker(b.box)
 const known=Object.hasOwn(titles,b.box)
 return '<button class="listrow envrow" data-do="env" data-val="'+esc(b.box)+'"><span class="identity"><span class="logo '+(known?b.box:'')+'">'+ico(environmentIcons[b.box]||'box')+'</span>'+esc(label(b.box))+'</span>'+(b.error?tag('Нет ответа','fail'):rowState(r))+'<span>'+esc(b.count??'—')+'</span><code>tools/'+esc(b.box)+'/</code>'+ico('chevron-right')+'</button>'
 }).join('')||blank('Окружения не подключены'))+'</div>'
}
function model(){
 if(account){
  const m=state.system.projectModel
  const status=m?.provider==='strata'?({offline:'Сервер выключен',loaded:'Модель загружена',unloaded:'Модель выгружена',unknown:'Статус неизвестен'}[state.model]||'Локальная модель'):'Внешний провайдер'
  return '<div class="model card"><div class="heading">'+ico('cpu')+'Модель проекта</div><div><b>'+esc(m?m.name+' · '+m.remote_id:'Модель недоступна')+'</b>'+
   hint(m?status+(m.provider==='strata'?' · У области и диалога может быть свой выбор':' · Запросы и история передаются провайдеру'):'Выберите разрешённую модель или обратитесь к администратору')+'</div>'+btn('Рабочие области','go','layers','','spaces')+'</div>'
 }
 const [title,desc]=({offline:['Сервер недоступен','Нет ответа на порту 8091'],loaded:['Модель загружена','Strata · порт 8091'],unloaded:['Модель выгружена','Сервер Strata доступен'],unknown:['Статус неизвестен','Проверьте API сервера']})[state.model]
 return '<div class="model card"><div class="heading">'+ico('cpu')+'Локальная модель</div><div><b>'+esc(title)+'</b><p class="muted">'+esc(desc)+'</p></div>'+(state.windows&&state.model!=='loaded'?btn('Запустить модель','model','play'):btn('Проверить состояние','refresh','refresh-cw'))+'</div>'
}
function home(){
 const {rows,boxes,up,engine}=state, n=rows.filter(r=>r.state==='running').length
 const ready=up&&['harness','gateway',...boxes.map(b=>b.box+'-tools')].every(k=>rows.some(r=>r.service===k&&r.state==='running'&&!/unhealthy|starting/.test(r.status)))
 const mode=state.system?.busy?'Подготовка проекта':state.system?.status==='waiting'?'Ожидание ресурсов':!engine?'Docker недоступен':ready?'Проект запущен':n?'Частичный запуск':'Проект остановлен'
 const summary=state.system?.status==='waiting'?'Достигнут лимит работающих проектов. Проект запустится автоматически.':engine?'Контейнеры в работе · '+n+' из '+(rows.length||boxes.length+2):'Проверьте подключение к Docker'
 return '<div class="split"><section class="hero">'+tag(ready?'Все службы доступны':n?'Требует внимания':'Неактивен',ready?'':'bad')+
 '<h2>'+mode+'</h2><p>'+summary+'</p><div class="row">'+(!engine?(account?'':btn('Запустить Docker','docker','play','light')):state.system?.busy?'':ready?btn('Остановить','stop','square'):btn('Запустить проект','start','play','light'))+
 (!account&&engine?btn('Пересобрать','build','package'):'')+'</div></section>'+model()+'</div>'+
 (account?'<div class="card sys-info">'+hint('Выпуск '+(state.system.applied||'—')+' · Генераций в работе '+state.system.queue.running+' · Ожидают '+state.system.queue.waiting)+(state.system.applied!==state.system.desired&&!state.system.busy?btn('Применить выпуск '+state.system.desired,'sys:applyMine','refresh-cw'):'')+(state.system.deadline?hint('Срок обновления '+date(state.system.deadline)):'')+'</div>':'')+
 section('Окружения',btn('Настроить','configEnv','settings-2','subtle'),boxes.length)+envTable()+
 section('Последние задания',btn('Все задания','go','arrow-right','subtle','jobs'))+'<div id="recent" class="card"></div>'
}
const cleanupNames={jobs:'Завершённые задания',history:'Журнал вызовов',operations:'Операции панели',all:'Все три раздела'}
const cleanupInfo={
 jobs:'Будут удалены статусы завершённых заданий, их записи в журнале, stdout и stderr. Повтор по удалённому ID станет недоступен.',
 history:'Будут удалены сводки и оба потока вывода завершённых вызовов, включая фоновые. Статусы фоновых заданий сохранятся.',
 operations:'Стирается история завершённых действий в памяти веб-панели. Файлы в Docker останутся на месте.',
 all:'Будут удалены завершённые задания, журнал вызовов с выводом и история операций панели. Удалённые задания нельзя будет повторить по ID.'
}
const cleanupBtn=scope=>jobFilter.title&&['jobs','history'].includes(view)?'':btn('Очистить','cleanup','trash-2','clean',scope)
function bytes(value){
 const units=['Б','КиБ','МиБ','ГиБ','ТиБ']
 let i=0
 while(value>=1024&&i<units.length-1){value/=1024;i++}
 return value.toLocaleString('ru-RU',{maximumFractionDigits:1})+' '+units[i]
}
function cleanupDialog(scope,id){
 const single=Boolean(id)
 const n=dialog(single?'Удалить запись':'Очистка истории',
 '<p class="hint">Проект <b>'+esc(project)+'</b>'+(single?' · <code>'+esc(id)+'</code>':' · Учитываются и записи за пределами списка.')+'</p>'+
 (single?'':'<div class="cleanup-fields"><label>Данные<select id="cleanScope">'+Object.entries(cleanupNames).map(([k,title])=>opt(k,title,scope)).join('')+'</select></label>'+
 '<label>Период<select id="cleanDays">'+[[0,'За всё время'],[1,'Старше суток'],[7,'Старше 7 дней'],[30,'Старше 30 дней'],[90,'Старше 90 дней']].map(([k,name])=>opt(k,name,0)).join('')+'</select></label></div>')+
 '<p class="hint" id="cleanInfo"></p><div id="cleanPreview" role="status"></div><p class="hint">Активные задания, файлы проекта, чаты и cookies сохраняются.</p>'+
 '<div class="actions">'+btn('Отмена','close')+'<button class="danger" id="cleanApply" disabled>'+ico('trash-2')+'Удалить безвозвратно</button></div>')
 let version=0
 async function preview(){
   const requestId=++version
   const target=single?scope:$('#cleanScope').value
   const params={scope:target,...(single?{id}:{days:Number($('#cleanDays').value)})}
   const button=$('#cleanApply'),result=$('#cleanPreview')
   button.disabled=true
   $('#msg').hidden=true
   $('#cleanInfo').textContent=cleanupInfo[target]
   result.innerHTML=hint('Подсчитываю записи…')
   try{
     const plan=await api('cleanup',params)
     if(requestId!==version||n!==dialogSeq)return
     const metric=(label,value)=>'<div><span>'+esc(label)+'</span><b>'+esc(value)+'</b></div>'
     result.innerHTML='<div class="cleanup-metrics">'+
       (target==='jobs'||target==='all'?metric('Задания',plan.jobs):'')+
       (target!=='operations'?metric('Записи журнала',plan.history)+metric('Файлы на диске',plan.files+' · '+bytes(plan.bytes)):'')+
       (target==='operations'||target==='all'?metric('Операции в памяти',plan.operations):'')+
       (plan.skipped?metric('Пропущено',plan.skipped):'')+'</div>'+
       (plan.records?'':hint('Нет завершённых записей для удаления.'))+
       (plan.errors.length?'<div class="warning">'+esc(plan.errors.join('\n'))+'</div>':'')
     button.disabled=!plan.records
     button.onclick=async()=>{
       if(requestId!==version||n!==dialogSeq||button.disabled)return
       button.disabled=true
       modal.querySelectorAll('select').forEach(el=>el.disabled=true)
       const release=()=>modal.querySelectorAll('select').forEach(el=>el.disabled=false)
       button.textContent='Удаление…'
       try{
         const done=await api('cleanup',{scope:target,...(single?{id}:{}),before:plan.before,apply:true,confirm:true})
         if(n===dialogSeq)close()
         if(done.errors.length)dialog('Часть записей не удалена',hint(done.errors.join('\n'))+btn('Закрыть','close'))
         else notice('Удалено записей · '+done.records+(done.files?' · '+bytes(done.bytes)+' на диске':''))
         historyRows=[]
         await refresh()
       }catch(e){
         if(n===dialogSeq){release();error(e);button.textContent='Повторить удаление';button.disabled=false}
         else notice(e.message)
       }
     }
   }catch(e){if(n===dialogSeq&&requestId===version){result.innerHTML='';error(e)}}
 }
 if(!single)for(const el of modal.querySelectorAll('select'))el.onchange=preview
 return preview()
}

function jobTable(rows,historical=false,ops=false){
 const states={running:['В работе','work'],success:['Выполнено',''],cancelled:['Отменено','bad'],failed:['Ошибка','fail'],timeout:['Таймаут','bad'],interrupted:['Прервано','bad'],queued:['В очереди','work'],cancelling:['Остановка','bad']}
 return '<div class="labels jobrow"><span>'+(ops?'Действие':'Команда')+'</span><span>'+(ops?'Проект':'Окружение')+'</span><span>Статус</span><span>Начало</span></div>'+
 (rows.map(r=>{
 const code=ops?r.code:r.exitCode
 const status=r.state??(code===null?'running':code===0?'success':'failed')
 const cmd=ops?actions[r.action]:[r.tool,r.space,r.sessionId?.replace(/^session-/,'').slice(0,8)].filter(Boolean).join(' · ')
 return '<button class="listrow jobrow" data-do="'+(ops?'op':historical?'logs':'job')+'" data-val="'+esc(r.id)+'"><span class="identity">'+ico(ops?'activity':'square-terminal')+esc(cmd)+'</span><span>'+esc(ops?r.project:label(r.box))+'</span>'+tag(...(states[status]||['Неизвестно','bad']))+'<span class="muted">'+date(r.startedAt||r.submittedAt||r.started)+'</span>'+ico('chevron-right')+'</button>'
 }).join('')||blank('Пока нет записей'))
}
function environmentsPage(){
 const controls=account?btn('Выбрать окружения','configEnv','settings-2','primary')+btn('Программы','go','package','','programs'):
  btn('Программы','go','package','','programs')+btn('Найти пакет Kali','packages','package-search')+btn('Настроить окружения','configEnv','settings-2')+btn('Собрать всё','build','package')+btn('Применить к проекту','start','refresh-cw')
 const system=state.rows.filter(r=>['harness','gateway'].includes(r.service))
 return '<div class="row">'+controls+'</div>'+section('Подключённые окружения','',state.boxes.length)+envTable()+
  section('Системные службы',account?'':btn('Состояние','status','activity','subtle'))+services(system)
}
function services(rows=state.rows){
 const roles={harness:'Агент и чат',gateway:'Сеть и подключение к моделям'}
 return '<div class="card">'+(rows.map(r=>'<div class="listrow service"><div><b>'+esc(r.service)+'</b>'+
  (Object.hasOwn(roles,r.service)?'<small>'+esc(roles[r.service])+'</small>':'')+'</div>'+rowState(r)+
  '<span class="muted">'+esc(uptime(r)?'Время работы · '+uptime(r):r.status)+'</span></div>').join('')||blank('Нет созданных контейнеров'))+'</div>'
}
const jobActions=()=>'<div class="row">'+btn('Новое задание','newJob','plus','primary')+btn('Найти по ID','findJob','search')+cleanupBtn('jobs')+'</div>'
function jobForm(box,cmd=''){
 if(box)selected=box
 if(!state.boxes.length)throw Error('Сначала подключите окружение')
 dialog('Фоновое задание',(view==='jobs'&&jobFilter.title?hint(jobFilter.title):'')+'<label class="field">Окружение<select id="which">'+envOptions()+'</select></label><label class="field">Команда<input id="cmd" value="'+esc(cmd)+'" placeholder="python"></label><label class="field">Аргументы в формате JSON<textarea id="args" rows="2">[]</textarea></label>'+hint('Например, ["-u", "analysis.py"]. Для браузера используйте open и ["https://example.com"]. Не передавайте секреты в аргументах.')+'<label class="field">Таймаут в секундах<input id="timeout" type="number" min="0" placeholder="По умолчанию"></label><div class="actions">'+btn('Запустить в контейнере','submitJob','play','primary')+'</div>')
}
async function jobDetails(id){
 const row=await api('jobs').then(rows=>rows.find(r=>r.id===id))||historyRows.find(r=>r.id===id)
 if(!/^[a-f0-9-]{36}$/.test(id))throw Error('Проверьте ID задания')
 const active=row&&['queued','running','cancelling'].includes(row.state)
 dialog('Задание · '+(row?.tool||'ID'),'<p class="hint"><code>'+esc(id)+'</code></p>'+(row?'<pre>'+esc(pretty(row))+'</pre>':'')+'<div class="actions">'+btn('Состояние','jobStatus','activity','',id)+btn( 'Сводка','logs','logs','',id)+btn('stdout','stdout','terminal','',id)+btn('stderr','stderr','terminal','',id)+(active?btn('Отменить','cancel','square','danger',id):btn('Повторить','retry','rotate-cw','',id)+btn('Удалить','deleteJob','trash-2','clean',id))+'</div>',true)
}
const tests={config:'Схема контейнеров',network:'Правила сети',prompt:'Системные инструкции',workspace:'Подключение папок',harness:'Сборка в Harness',smoke:'Команды Node.js и Kali',python:'Python и venv',excel:'Excel · пересчёт XLSX и PDF',jobs:'Фоновые задания',browser:'Формы и загрузки Chromium','browser-cookies':'Cookies в тестовом контейнере','web-app':'React, Vitest, API и Chromium на временных томах',android:'Сборка учебного APK',panel:'Веб-панель и её API',files:'Файловый менеджер на временных томах',cleanup:'Очистка на тестовых данных','harness-online':'Интернет · GitHub и npm','python-online':'Интернет · PyPI'}
function checks(){
 return '<div class="row">'+btn('Состояние Docker','status','activity')+btn('План Compose','config','layers')+btn('Запустить Docker','docker','play')+'</div>'+section('Службы')+services()+
 (state.windows?section('Управление Windows')+'<div class="row">'+btn('Сбросить кэш WSL','clear-cache','memory-stick')+btn('Применить лимиты WSL','apply-wsl','sliders-horizontal')+btn('Запустить модель','model','cpu')+'</div>':'')+
 section('Проверки без LLM')+'<div class="card">'+state.tests.map(t=>'<div class="row pad"><div class="grow"><h3>'+esc(tests[t])+'</h3><code>test/'+esc(t.replace(/-online$/,''))+'.mjs'+(t.endsWith('-online')?' --online':'')+'</code></div>'+btn('Проверить','test','play','',t)+'</div>').join('')+'</div>'
}
const tabs={network:'Сеть',environments:'Окружения',limits:'Лимиты',routing:'Маршрутизация'}
function settings(){
 return '<div class="tabs">'+Object.keys(tabs).map(k=>btn(tabs[k],'tab','',k===tab?'active':'',k)).join('')+'</div><div class="card pad" id="settings"></div>'
}
function mounts(list){
 return list.map((m,i)=>'<div class="row field mount"><div class="path-field"><input aria-label="Путь" placeholder="Абсолютный путь" value="'+esc(m.source)+'">'+browse('either')+'</div><input class="grow" aria-label="Имя внутри host" placeholder="Имя внутри host" value="'+esc(m.as)+'"><select class="grow" aria-label="Режим">'+opt('ro','Только чтение',m.mode)+opt('rw','Чтение и запись',m.mode)+'</select>'+ib('Убрать подключение','unmount','trash-2')+'</div>').join('')
}
function filesPage(){
 if(account)return '<div id="explorer"></div>'
 return '<div class="gap"><div id="explorer"></div><details class="card pad" '+(filePanel?'':'open')+'><summary>Импорт и подключения с компьютера</summary><div class="gap field"><div><h2>Разовый импорт</h2>'+hint('Выберите файл или папку на компьютере, где запущена панель, или вставьте полный путь. Каталог передаётся вместе со скрытыми файлами. Выбирайте только данные, доступные агенту.')+
 '<div class="inline"><div class="path-field"><input aria-label="Путь для импорта" id="path" placeholder="'+(state.windows?'D:\\projects\\demo':'/home/user/demo')+'">'+browse('either')+'</div>'+btn('Импортировать','import','folder-input','primary')+'</div></div><div id="settings"></div></div></details></div>'
}
async function loadSettings(key,n){
 const response=await api('settings',{key})
 if(seq!==n)return
 saved={key,...response}
 let html=''
 const value=saved.value
 if(key==='routing'){
  const active=state.rows.find(r=>r.service==='harness'&&r.state==='running')
  html='<div class="row"><h2 class="grow">Запуск в окружениях</h2>'+tag('Эксперимент','work')+'</div>'+
   hint('Только для проекта «'+project+'». Сейчас '+(!active?'Harness не запущен':active.routing==='strict'?'включён строгий режим':'действует обычный режим')+'.')+
   '<label>При следующем запуске<select id="routing">'+opt('off','Обычный режим',value?'on':'off')+opt('on','Строгий режим',value?'on':'off')+'</select></label>'+
   hint('В строгом режиме Bash отклоняет распознанные профильные команды и подсказывает агенту окружение. Файлы в tools/ доступны для обмена. Прямой запуск из общих папок ограничен через Linux Landlock.')+
   (account?hint('Применение настроек пересоздаёт Harness. Дождитесь окончания работы.'):hint('Сначала соберите новый образ Harness. Если ядро не поддерживает Landlock, выберите обычный режим. Применение пересоздаёт Harness и прерывает его процессы. Дождитесь окончания работы.')+
   btn('Собрать Harness','build','package','','harness'))
 }
 if(key==='network')html='<h2>Выход в интернет</h2>'+hint('Общая политика HTTPS для Harness и Chromium. Канал PyPI настраивается отдельно в окружениях.')+'<label class="field">Режим<select id="net">'+opt('public','Публичные домены',value.mode)+opt('allowlist','Разрешённые домены',value.mode)+opt('off','Выключен',value.mode)+'</select></label><label class="field">Точные имена доменов, по одному в строке<textarea id="domains" rows="8">'+esc(value.domains.join('\n'))+'</textarea></label>'
 if(key==='environments')html='<h2>Конфигурация контейнеров</h2>'+hint('Используйте только доверенные образы. После изменения состава пересоберите проект и примените настройки.')+'<textarea id="boxes" aria-label="environments.json" class="mono" spellcheck="false">'+esc(pretty(value))+'</textarea>'
 if(key==='limits')html='<h2>Глобальные лимиты</h2>'+hint('Лимиты общие для проектов. Изменение порта панели действует при следующем запуске панели.')+Object.entries(value).map(([group,items],i)=>'<details '+(!i?'open':'')+'><summary>'+esc(group)+'</summary>'+Object.entries(items).map(([k,item])=>'<label class="setting"><span><code>'+esc(k)+'</code><small>'+esc(item.description)+'</small></span><input type="number" step="any" data-limit="'+esc(k)+'" value="'+esc(item.value)+'"></label>').join('')+'</details>').join('')
 if(key==='workspace')html='<h2>Постоянные подключения</h2>'+hint('Файлы появятся в host/ выбранного проекта. Режим записи позволяет изменять и удалять оригиналы.')+'<div id="mounts">'+mounts(value)+'</div><div class="row field">'+btn('Добавить путь','addMount','plus')+btn('Проверить подключения','mounts','check')+'</div>'
 $('#settings').innerHTML=html+'<div class="actions">'+btn('Сохранить','save','save','primary')+btn('Применить к проекту','start','refresh-cw')+'</div>'+hint('Сначала сохраните правки. Применение запускает проект с записанными на диск параметрами.')
}
async function save(){
 const {key,stamp}=saved
 let value=structuredClone(saved.value)
 if(key==='routing')value=$('#routing').value==='on'
 if(key==='network')value={mode:$('#net').value,domains:$('#domains').value.split(/\s+/).filter(Boolean)}
 if(key==='environments')value=JSON.parse($('#boxes').value)
 if(key==='limits')for(const section of Object.values(value))for(const [k,item] of Object.entries(section)){
   const input=document.querySelector('[data-limit="'+CSS.escape(k)+'"]')
   if(!input.value)throw Error('Заполните '+k)
   item.value=Number(input.value)
 }
 if(key==='workspace')value=Array.from(document.querySelectorAll('.mount'),row=>{
   const [source,alias]=row.querySelectorAll('input')
   return {source:source.value.trim().replace(/^"(.*)"$/,'$1'),...(alias.value?{as:alias.value}:{}),mode:row.querySelector('select').value}
 })
 const result=await api('save',{key,stamp,value})
 saved={key,...result}
 notice('Настройки сохранены. Для обновления служб примените их к проекту.')
}
function browserPage(blocks,spaces=[]){
 const current=sessionStorage.getItem('browser-space:'+project)??localStorage.getItem('ws:'+project)??''
 const sources=state.boxes.find(b=>b.box==='browser')?.sources||[]
 const local=sources.length?'<div class="card pad"><h2>Приложение Node.js</h2>'+
   hint('Запустите сервер в выбранной области фоновым заданием. Для проекта из web-init используйте npm --prefix NAME run preview. Открытие приложения заменит текущую вкладку. Внешняя сеть и ваши cookies отключены.')+
   '<div class="inline"><select id="app-source" aria-label="Окружение Node.js">'+sources.map(name=>opt(name,label(name))).join('')+'</select>'+
   '<input id="app-path" aria-label="Путь в приложении" value="/" placeholder="/reports">'+btn('Открыть приложение','openApp','monitor','primary')+'</div></div>':''
 const scope=spaces.length?'<label class="inline">Рабочая область<select id="browser-space">'+spaces.map(s=>opt(s.key,s.title+(s.key?' · '+s.key:' · корень'),current)).join('')+'</select></label>':''

 return '<div class="gap"><div class="card pad"><div class="row"><span class="logo browser">'+ico('brand-browser')+'</span><h2 class="grow">Chromium · Playwright</h2>'+rowState(state.rows.find(r=>r.service==='browser-tools'))+'</div>'+
 scope+hint('Вкладка общая для диалогов проекта. Снимки и загрузки попадают в tools/browser/. Внутренняя песочница Chromium отключена. Используйте доверенные сайты.')+
 '<div class="inline"><input id="url" aria-label="Адрес" placeholder="https://example.com"><select id="profile" aria-label="Авторизация">'+opt('','Без авторизации')+blocks.map(k=>opt(k,k)).join('')+'</select>'+btn('Открыть в Chromium','navigate','globe','primary')+'</div>'+
 '<div class="row field">'+[['snapshot','Структура'],['text','Текст'],['screenshot','Снимок'],['console','Консоль'],['network','Сеть'],['reset','Закрыть вкладку']].map(([key,title])=>btn(title,'browserAction','','',key)).join('')+btn('Все команды','env','arrow-right','subtle','browser')+'</div></div>'+
 local+(account?'':'<div class="card pad"><h2>Авторизация по cookies</h2>'+hint('Значения редактируются в локальном файле. Здесь показаны только имена блоков проекта. Загрузите блок перед открытием страницы с авторизацией. Каждая загрузка заменяет предыдущий набор.')+
 '<div class="inline"><select id="block" aria-label="Блок cookies">'+blocks.map(k=>opt(k,k)).join('')+opt('','Все блоки проекта')+'</select>'+btn('Загрузить','cookieLoad','download')+btn('Очистить','cookieClear','trash-2')+'</div><div class="row field">'+btn('Открыть файл cookies','cookieEdit','pencil')+btn('Обновить список','refresh','refresh-cw','subtle')+'</div></div>')+'</div>'
}
async function refresh(silent=false,reuse=false){
 const n=++seq
 clearTimeout(timer)
 try{
  const fresh=(reuse&&state)||await api('overview')
  if(!reuse||!state)fresh.fetched=Date.now()
  if(n!==seq)return
  state=fresh
  chrome()
  if(account&&Object.hasOwn(adminViews,view)){await admin.load(view);return}
  if(view==='mobile'){
   if(!mobile){page.innerHTML=blank('Перезапустите сервер панели.');return}
   await mobile.load(project,()=>n===seq)
   return
  }
  if(view==='spaces'){
   if(!spaces){page.innerHTML=blank('Перезапустите сервер панели.');return}
   await spaces.load(project,()=>n===seq)
   return
  }
  if(view==='programs'){
   if(!programs){page.innerHTML=blank('Для доступа к программам перезапустите сервер панели.');return}
   await programs.load(project,state.boxes,()=>n===seq)
   return
  }
  if(view==='snapshots'){
   if(!snapshots){
    page.innerHTML=blank('Обновите сервер панели. Выключите его кнопкой питания в меню и откройте Start.bat или start.sh. Контейнеры продолжат работу. Журнал операций панели очистится.')
    return
   }
   if(!page.querySelector('.snapshot-page'))page.innerHTML=blank('Загрузка снапшотов…')
   const data=await api('snapshotList')
   if(n===seq)snapshots.render(data,state)
   return
  }
  if(!silent)page.innerHTML=''
  let body
  if(view==='home'||view==='jobs'||view==='history'){
   const historical=view==='history'
   const rows=state.up?await api(historical?'history':'jobs',view==='home'?{}:jobFilter).catch(e=>{state.error=e.message;return []}):[]
   if(n!==seq)return
   historyRows=rows
   body=view==='home'?home():(historical?'<div class="row">'+btn('Найти по ID','findJob','search')+cleanupBtn('history')+'</div>':jobActions())+'<div class="card field">'+jobTable(rows,historical)+'</div>'
  }else if(view==='env')body=environmentsPage()
  else if(view==='ops')body=cleanupBtn('operations')+'<div class="card field">'+jobTable(state.operations,false,true)+'</div>'+hint('Операции хранятся до выключения панели. Нажмите на строку, чтобы увидеть вывод.')
  else if(view==='checks')body=checks()
  else if(view==='files')body=filesPage()
  else if(view==='browser'){
   const [blocks,data]=await Promise.all([api('blocks'),state.up?api('spaces',{input:{action:'list'}}).catch(()=>null):null])
   body=browserPage(blocks,data?.spaces)
  }
  else body=settings()
  if(n!==seq)return
  if(['jobs','history'].includes(view)&&jobFilter.title)body='<div class="row ws-filter"><b class="grow">'+esc(jobFilter.title)+'</b>'+btn('Весь проект','allJobs','x')+'</div>'+body
  page.innerHTML=(state.error?'<div class="warning">'+esc(state.error)+'</div>':'')+body
  if(view==='browser'&&$('#browser-space'))$('#browser-space').onchange=e=>sessionStorage.setItem('browser-space:'+project,e.target.value)
  if(view==='home')$('#recent').innerHTML=jobTable(historyRows.slice(0,4))
  if(view==='files'){
   if(filePanel)filePanel($('#explorer'),state,{start:fileStart,token,esc,ico,btn,ib,bytes,label,date,dialog,modal,close,notice,error,hint,blank,isDialog:n=>n===dialogSeq})
   else $('#explorer').innerHTML=blank('Для доступа к файловому менеджеру перезапустите только сервер панели.')
  }
  if(view==='settings'||view==='files'&&!account)await loadSettings(view==='files'?'workspace':tab,n)
 }catch(e){if(n===seq)page.innerHTML='<div class="error">'+esc(e.message)+'</div>'+btn('Повторить','refresh','refresh-cw')}
 finally{if(seq===n&&state)timer=setTimeout(tick,state.refresh*1000)}
}
function tick(){
 if(modal.open||document.hidden||Object.hasOwn(adminViews,view)||['settings','files','browser','programs','spaces','mobile'].includes(view)){timer=setTimeout(tick,state.refresh*1000);return}
 refresh(true)
}
function go(next,options){
 if(account&&next==='settings')tab='routing'
 if(next==='files')fileStart=options
 if(['jobs','history'].includes(next))jobFilter=options||{}
 close();document.body.classList.remove('open')
 if(next==='snapshots'&&next!==view)page.innerHTML=blank('Загрузка снапшотов…')
 if(next==='programs'&&next!==view)page.innerHTML=blank('Загрузка программ…')
 view=next;window.scrollTo(0,0);refresh(false,true)
}
function chooseProject(){
 dialog('Выбор проекта',hint('При переключении текущие контейнеры продолжат работу.')+'<div class="chips">'+state.projects.map(p=>btn(p,'pick','box',p===project?'primary':'',p)).join('')+'</div><label class="field">Имя нового или существующего проекта<input id="project" placeholder="demo-01" maxlength="32"></label><div class="actions">'+btn('Выбрать','choose','arrow-right','primary')+'</div>')
}
function selectProject(p){
 if(!/^[a-z0-9][a-z0-9-]{0,31}$/.test(p))throw Error('Допустимы a–z, цифры и дефис. Начните с буквы или цифры.')
 jobFilter={};fileStart=null;project=p;localStorage.setItem('project',p);state=null;topbar.innerHTML='';rail.innerHTML='';page.innerHTML=blank('Загрузка проекта…');go('home')
}
function searchDialog(k,packages=false){
 selected=k
 const items=state.boxes.find(b=>b.box===k)
 dialog(packages?'Пакеты Kali':label(k),hint(packages?'Список из репозитория на момент сборки.':'Рабочая папка tools/'+k+'/ · '+(items?.count??'—')+' команд')+
 (packages?'':containerInfo(k))+
 '<form id="searchform" class="inline"><input id="query" placeholder="Поиск по названию или описанию" aria-label="Поиск"><button class="primary">'+ico('search')+'Найти</button></form>'+
 (packages?'':'<div class="row field">'+btn('Запустить команду','newJob','play','',k)+(account?'':btn('Пересобрать','build','package','',k))+'</div>')+'<div id="results"></div>',true)
 $('#searchform').onsubmit=e=>{e.preventDefault();search(k,packages).catch(error)}
 $('#query').focus()
 search(k,packages).catch(error)
}
async function search(box,packages){
 const n=dialogSeq
 const query=$('#query').value.trim()
 const target=$('#results')
 target.innerHTML=hint('Поиск…')
 const {id}=await api(packages?'packages':'search',{box,query})
 target.dataset.id=id
 while(n===dialogSeq&&target.dataset.id===id){
   const op=await api('operation',{id})
   if(n!==dialogSeq||target.dataset.id!==id)return
   if(op.code!==null){
    if(op.code!==0||packages){target.innerHTML='<pre>'+esc(op.output)+'</pre>';return}
    const data=JSON.parse(op.output)
    const tools=data.matches||data.tools.map(name=>({name}))
    target.innerHTML=hint('Найдено · '+(data.total??data.count))+(data.matches?tools.map(t=>'<div class="row setting">'+btn(t.name,'command','terminal','',t.name)+'<span class="muted">'+esc(t.description||t.package)+'</span></div>').join(''):'<div class="chips">'+tools.map(t=>btn(t.name,'command','','',t.name)).join('')+'</div>')
    return
   }
   await new Promise(resolve=>setTimeout(resolve,state.poll))
 }
}
async function displayOperation(id,logId,targetProject){
 const n=dialog('Выполнение операции','<div id="progress" class="field"></div><pre id="output">Ожидание вывода…</pre><div id="buttons" class="actions"></div>',true)
 while(n===dialogSeq&&modal.open){
  const op=await api('operation',{id})
  if(n!==dialogSeq||!modal.open)return
  modal.querySelector('h2').textContent=actions[op.action]||op.action
  const completed=op.code!==null
  $('#progress').innerHTML=completed?(op.code===0?tag('Выполнено'):tag('Ошибка · '+op.code,'fail')):tag('Выполняется','work')
  const pre=$('#output')
  const bottom=pre.scrollHeight-pre.scrollTop<=pre.clientHeight+30
  let output=op.output
  let extra=''
  if(completed&&op.code===0){
    try {
      const parsed=JSON.parse(output)
      if(!['stdout','stderr'].includes(op.action)&&(parsed.stdout||parsed.stderr))output=(parsed.stdout||'')+(parsed.stderr||'')+'\n'+[parsed.stdoutPath,parsed.stderrPath].filter(Boolean).join('\n')
      if(parsed.id&&['run','retry'].includes(op.action))extra=btn('Открыть задание','job','list-checks','primary',parsed.id)
    } catch {}
    if(op.action==='snapshotClone'&&targetProject)extra=btn('Выбрать проект '+targetProject,'pick','arrow-right','primary',targetProject)
  }
  pre.textContent=output||(completed?'Операция завершена без вывода.':'Ожидание вывода…')
  if(bottom)pre.scrollTop=pre.scrollHeight
  if(completed&&logId&&op.action==='logs'&&view==='history')extra+=btn('Удалить запись','deleteHistory','trash-2','clean',logId)
  if(completed&&view==='ops')extra+=btn('Удалить','deleteOp','trash-2','clean',id)
  $('#buttons').innerHTML=extra+btn(completed?'Закрыть':'Свернуть','close')
  if(completed){
    if(['jobs','home'].includes(view)&&['run','retry'].includes(op.action))page.innerHTML=blank('Обновление заданий…')
    if(!['settings','files','browser'].includes(view))refresh(true)
    return
  }
  await new Promise(resolve=>setTimeout(resolve,state.poll))
 }
}
async function run(action,data={}){
 const op=await api(action,{...data,confirm:true})
 await displayOperation(op.id,data.id,data.targetProject)
}
function request(action,data={},text=prompts[action]){
 if(text)return confirmAction(actions[action]+' · '+project,text,()=>run(action,data),['stop','cancel','clear-cache'].includes(action))
 return run(action,data)
}
async function click(action,val,el){
 if(account&&action==='visit')return account.openChat(api)
 if(account&&action==='configEnv')return admin.personal(state)
 if(account&&action.startsWith('sys:'))return admin.click(action.slice(4),val)
 if(action==='allJobs')return go(view)
 if(action==='browse')return picker.open(el)
 if(action.startsWith('phone:'))return mobile.click(action.slice(6),el)
 if(action.startsWith('space:'))return spaces.click(action.slice(6),val)
 if(action.startsWith('snap:'))return snapshots.click(action.slice(5),val)
 if(action.startsWith('program:'))return programs?.click(action.slice(8),val)
 switch(action){
  case 'yes':return
  case 'close':return close()
  case 'menu':document.body.classList.toggle('open');return
  case 'go':return go(val)
  case 'project':return chooseProject()
  case 'pick':return selectProject(val)
  case 'choose':return selectProject($('#project').value.trim())
  case 'configEnv':tab='environments';return go('settings')
  case 'tab':tab=val;return go('settings')
  case 'refresh':return refresh()
  case 'env':return searchDialog(val)
  case 'packages':return searchDialog('kali',true)
  case 'command':return jobForm(selected,val)
  case 'newJob':return jobForm(val)
  case 'submitJob':{
    const args=JSON.parse($('#args').value)
    return run('run',{...(view==='jobs'?jobFilter:{}),box:$('#which').value,command:$('#cmd').value.trim(),args,timeout:$('#timeout').value})
  }
  case 'job':return jobDetails(val)
  case 'cleanup':return cleanupDialog(val)
  case 'deleteJob':return cleanupDialog('jobs',val)
  case 'deleteOp':return cleanupDialog('operations',val)
  case 'deleteHistory':return cleanupDialog('history',val)
  case 'findJob':return dialog('Найти по ID','<label class="field">Идентификатор<input id="id"></label><div class="actions">'+btn('Открыть','byId','search','primary')+'</div>')
  case 'byId':return view==='history'?run('logs',{id:$('#id').value.trim()}):jobDetails($('#id').value.trim())
  case 'op':return displayOperation(val)
  case 'build':return request(action,{box:val})
  case 'test':return request(action,{test:val},tests[val]+'. '+(val==='browser'?'Тест заменит активную вкладку Chromium. ':val==='jobs'?'Нужны свободные обработчики. ':val.endsWith('-online')?'Будут скачаны тестовые зависимости. ':'')+'Проверка выполняется без запросов к LLM.')
  case 'import':{
    const path=$('#path').value.trim()
    if(!path)throw Error('Введите путь')
    return request(action,{path},'Передать в рабочий том проекта вместе с содержимым и скрытыми файлами? '+path)
  }
  case 'unmount':return el.closest('.mount').remove()
  case 'addMount':return $('#mounts').insertAdjacentHTML('beforeend',mounts([{}]))
  case 'save':return save()
  case 'cookieLoad':return request(action,{label:$('#block').value})
  case 'openApp':return run('browserAction',{space:$('#browser-space')?.value,command:'app',args:[$('#app-source').value,$('#app-path').value.trim()||'/']})
  case 'navigate':{
    const url=$('#url').value.trim(),block=$('#profile').value
    if(!url.startsWith('https://'))throw Error('Введите адрес с https://')
    return request('browserAction',{space:$('#browser-space')?.value,command:'open',args:block?[url,block]:[url]})
  }
  case 'browserAction':return run('browserAction',{space:$('#browser-space')?.value,command:val,args:[]})
  case 'shutdown':return confirmAction('Выключить панель',prompts.shutdown,async()=>{
    await api('shutdown',{confirm:true})
    close();seq++;clearTimeout(timer);sessionStorage.clear();state=null
    document.body.innerHTML='<div class="blank">Панель выключена. Эту вкладку можно закрыть.</div>'
  },true)
  case 'stdout':case 'stderr':case 'logs':case 'jobStatus':case 'retry':case 'cancel':return request(action,{id:val})
  default:return request(action)
 }
}
const admin=account?(await import('/admin-ui.js')).administration({esc,ico,btn,blank,tag,hint,notice,section,label,date,dialog,modal,close,confirmAction,page,account,go,run,error,current:v=>view===v}):null
if(account){
 for(const key of ['network','limits','environments'])delete tabs[key]
 tab='routing'
}
Object.assign(actions,{apply:'Обновление проекта',tools:'Подключение окружений',browserAction:'Chromium',stdout:'Стандартный вывод',stderr:'Ошибки задания'},snapshotActions,packageActions)
const picker=pathPicker?.({api,esc,ico,btn})
const browse=(...args)=>picker?.button(...args)??''
const snapshots=snapshotPanel?.({browse,page,modal,esc,ico,btn,tag,hint,blank,bytes,label,api,run,dialog,error,confirmAction,isDialog:n=>n===dialogSeq})
const mobile=mobilePanel?.({page,modal,esc,btn,opt,tag,hint,date,section,api,dialog,close,notice,go,confirmAction,isDialog:n=>n===dialogSeq})
const spaces=spacePanel?.({page,modal,esc,ico,btn,opt,tag,hint,section,blank,label,api,token,dialog,error,close,notice,go,confirmAction,account,isDialog:n=>n===dialogSeq})
const programs=packagePanel?.({browse,page,modal,esc,ico,btn,opt,tag,hint,blank,bytes,label,date,api,run,dialog,error,close,notice,refresh:reuse=>refresh(true,reuse),isDialog:n=>n===dialogSeq})
document.addEventListener('click',e=>{
 const el=e.target.closest('[data-do]')
 if(!el||el.disabled)return
 click(el.dataset.do,el.dataset.val||'',el).catch(error)
})
$('#veil').onclick=()=>document.body.classList.remove('open')
refresh()
