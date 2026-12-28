import {providerPanel} from './provider-ui.js'
export function administration(ui){
  const {esc,ico,btn,blank,tag,hint,notice,section,label,date,dialog,modal,close,confirmAction,page,account,go,run,error}=ui
  const post=data=>account.post('/admin',data)
  const providers=providerPanel(ui,post)
  const button=(text,action,val='',cls='',icon='')=>btn(text,'sys:'+action,icon,cls,val)
  const field=(title,key,type='text',extra='')=>'<label>'+esc(title)+'<input name="'+key+'" type="'+type+'" '+extra+'></label>'
  const check=(title,key,checked=false)=>'<label class="sys-check"><input type="checkbox" name="'+key+'" '+(checked?'checked':'')+'>'+esc(title)+'</label>'
  const choose=(title,key,options,selected)=>'<label>'+title+'<select name="'+key+'">'+options.map(([k,v])=>'<option value="'+esc(k)+'" '+(k===selected?'selected':'')+'>'+esc(v)+'</option>').join('')+'</select></label>'
  const card=(title,desc,buttons='',extra='')=>'<article class="card pad"><div class="row"><h3 class="grow">'+title+'</h3></div>'+desc+'<div class="row">'+buttons+'</div>'+extra+'</article>'
  const roles=[['user','Пользователь'],['admin','Администратор']]
  const password=field('Пароль · от 10 символов','password','password','minlength="10" maxlength="256" required autocomplete="new-password"')
  const tools=(names,selected)=>'<div class="sys-tools">'+names.map(k=>check(label(k),'tool-'+k,selected.includes(k))).join('')+'</div>'
  const selected=data=>Object.keys(data).filter(k=>k.startsWith('tool-')).map(k=>k.slice(5))
  let tab,rows,revision=0
  function form(title,body,save,text='Сохранить'){
    dialog(title,'<form id="sys-form" class="sys-stack">'+body+'<div class="actions">'+btn('Отмена','close')+'<button type="submit" class="primary">'+text+'</button></div></form>')
    const form=modal.querySelector('#sys-form')
    form.onsubmit=async e=>{
      e.preventDefault()
      const submit=form.querySelector('button[type=submit]')
      submit.disabled=true
      try{
        const data=Object.fromEntries(new FormData(form))
        await save(data)
      }catch(e){submit.disabled=false;error(e)}
    }
  }
  async function update(data){
    await post(data)
    if(rows?.users?.find(u=>u.id===data.id)?.login===account.login&&['role','disable','reset','revoke'].includes(data.action)){
      location.replace('/')
      return
    }
    close()
    notice(data.action==='build'?'Сборка поставлена в очередь':'Сохранено')
    await load(tab)
  }
  function users(){
    return section('Пользователи',button('Создать пользователя','create','','primary','plus'),rows.users.length)+rows.users.map(u=>
      card(esc(u.login)+' · '+(u.role==='admin'?'Администратор':'Пользователь'),
        hint((u.disabled?'Заблокирован':'Доступ разрешён')+' · '+(u.last_login?'Вход '+date(u.last_login):'Ещё не входил')),
        button('Сбросить пароль','reset',u.id)+button('Роль','role',u.id)+button('Завершить сеансы','revoke',u.id)+
        button(u.disabled?'Разблокировать':'Заблокировать',u.disabled?'enable':'disable',u.id,'subtle'))).join('')
  }
  const status={draft:'Черновик',active:'Опубликован',previous:'Предыдущий',blocked:'Заблокирован',revoked:'Отозван',
    ready:'Работает',failed:'Ошибка',stopped:'Остановлен',starting:'Запуск',waiting:'В очереди',new:'Новый',stopping:'Остановка',running:'Выполняется',done:'Готово',interrupted:'Прервано'}
  function images(){
    return section('Центральные образы',rows.building?tag('Идёт сборка','work'):button('Подготовить выпуск','build','','primary','plus'))+
      hint('Новые проекты получают опубликованный выпуск. Для действующих проектов назначьте версию и выберите срок.')+
      rows.releases.map(r=>card('№ '+r.id+' · '+esc(r.title)+' '+tag(r.title==='Исходные локальные образы'?'Только для сборки':status[r.status],r.status==='active'?'':'work'),
        hint('По умолчанию · '+r.manifest.defaults.map(label).join(', ')+(r.manifest.build?.upgrade?' · С обновлением ОС':'')),
        r.status==='blocked'?'':(r.status!=='active'?button('Опубликовать','publish',r.id,'primary'):'')+button('Назначить проектам','assign',r.id)+
        (r.status!=='active'?button('Запретить версию','block',r.id,'subtle'):''),
        '<details><summary>Состав выпуска · '+Object.keys(r.manifest.images).length+'</summary>'+
        Object.entries(r.manifest.images).map(([k,v])=>'<code>'+esc(label(k))+' · '+esc(v.image)+' · '+esc(v.id.slice(0,19))+'</code>').join('')+'</details>')).join('')
  }
  function library(){
    return section('Общие навыки',button('Загрузить ZIP','upload','','primary','plus'))+
      hint('Проверьте инструкцию и вложения перед публикацией. Каждый пользователь сам выбирает, где включить навык.')+
      (rows.skills.map(s=>card(esc(s.name)+' · '+esc(s.version)+' '+tag(status[s.status],s.status==='active'?'':'work'),hint(s.description),
        button('Посмотреть','inspectSkill',s.id)+button(s.status==='active'?'Отозвать':'Опубликовать',s.status==='active'?'revokeSkill':'publishSkill',s.id),
        '<details><summary>Вложения</summary>'+s.files.map(f=>'<code>'+esc(f)+'</code>').join('')+'</details>')).join('')||blank('Общая библиотека пока пуста'))
  }
  function projects(){
    return section('Проекты',button('Нагрузка контейнеров','stats','','','activity'))+rows.users.filter(u=>u.key).map(u=>card(esc(u.login)+' · '+esc(status[u.status]),
      hint('Выпуск '+(u.applied||'—')+' → '+u.desired+' · '+u.tools.map(label).join(', '))+
      hint('Генерация · '+u.running+' в работе, '+u.waiting+' в очереди'+(u.deadline?' · Срок '+date(u.deadline):''))+
      (u.error?hint(u.error):''),u.disabled?'':button(u.status==='ready'?'Остановить':'Запустить',u.status==='ready'?'stop':'start',u.key)+
      button('Применить выпуск','apply',u.key)+button('Принудительно остановить','force',u.key,'subtle'))).join('')+
      section('Операции')+rows.tasks.map(t=>card(esc(t.kind)+' · '+esc(status[t.status]),hint(date(t.started)+' · '+(rows.users.find(u=>u.key===t.project)?.login||'Система'))+(t.reason?hint(t.reason):''))).join('')+
      section('Журнал администрирования')+'<div class="card pad">'+rows.events.map(e=>hint(date(e.at)+' · '+(e.login||'Система')+' · '+e.action+' · '+(e.object||''))).join('')+'</div>'
  }
  async function load(view){
    tab=view
    const n=++revision
    if(view==='providers')return providers.load()
    const data=await post({action:'list'})
    if(n!==revision||!ui.current(view))return
    rows=data
    page.innerHTML='<div class="admin-list">'+({users,images,library,projects})[view]()+'</div>'
  }
  function personal(state){
    const s=state.system
    form('Мои окружения',hint('Доступно до '+s.maxTools+' окружений. Проект перезапустится с выбранными инструментами. Рабочие тома сохранятся.')+tools(s.catalog,s.tools),
      data=>run('tools',{tools:selected(data)}),'Применить')
  }
  function profile(){
    form(account.login+' · Смена пароля',field('Текущий пароль','currentPassword','password','required autocomplete="current-password"')+password,
      async data=>{await account.post('/auth/password',data);location.replace('/')})
  }
  async function click(action,id){
    if(action.startsWith('llm'))return providers.click(action,id)
    if(action==='profile')return profile()
    if(action==='logout')return account.signOut()
    if(action==='applyMine')return confirmAction('Обновить проект','Контейнеры будут обновлены после проверки активных заданий.',()=>run('apply'))
    if(action==='stats'){
      dialog('Нагрузка контейнеров',hint('Запрашиваем статистику Docker…'))
      const stats=await post({action})
      if(!modal.open)return
      return dialog('Нагрузка контейнеров',rows.users.filter(u=>u.key).map(u=>'<h3 class="field">'+esc(u.login)+'</h3>'+
        stats.filter(s=>s.key===u.key).map(s=>'<div class="row field"><b class="grow">'+esc(s.service)+'</b><span>'+esc(s.cpu)+' CPU</span><code>'+esc(s.memory)+'</code></div>').join('')).join('')+hint('Показаны текущая память, лимит и загрузка процессора. Без модели и системной БД.'),true)
    }
    if(action==='create')return form('Новый пользователь',field('Никнейм','login','text','required maxlength="40" autocomplete="off"')+password+choose('Роль','role',roles,'user')+check('Сменить пароль при первом входе','mustChange'),data=>update({action,...data}),'Создать')
    const who=rows.users.find(u=>u.id===id)
    if(action==='reset')return form('Новый пароль · '+who.login,password+check('Сменить пароль при первом входе','mustChange',true),data=>update({action,id,...data}))
    if(action==='role')return form('Роль · '+who.login,choose('Роль','role',roles,who.role),data=>update({action,id,...data}))
    if(action==='upload')return form('Новый общий навык',field('Архив с SKILL.md','file','file','required accept=".zip"'),async({file})=>{
      const r=await fetch('/admin/skill',{method:'POST',headers:{Authorization:'Bearer '+account.csrf,'Content-Type':'application/octet-stream'},body:file})
      const v=await r.json()
      if(!r.ok)throw Error(v.error)
      close();await load(tab)
    },'Загрузить')
    if(action==='inspectSkill'){
      const data=await post({action,id})
      return dialog('Инструкция','<pre>'+esc(data.body)+'</pre>',true)
    }
    if(action==='build'){
      const current=rows.releases.find(r=>r.status==='active').manifest
      const names=Object.keys(current.images)
      const targets=[['all','Пересобрать все'],['template','Только шаблон'],['@server','Обновить адаптеры Harness и Gateway'],...[...new Set([...names,'office','media'])].map(k=>[k,label(k)]),['external','Добавить внешний образ']]
      form('Подготовить выпуск',field('Название','title','text','required maxlength="90"')+choose('Что собрать','target',targets,'all')+
        field('Имя нового внешнего обработчика','name')+field('Внешняя основа с @sha256','source')+
        check('Загрузить свежие основы и отключить кэш','clean',true)+check('Обновить пакеты ОС во встроенных образах (APT upgrade)','upgrade')+hint('По умолчанию в новых проектах')+
        tools(names.filter(k=>!['gateway','harness'].includes(k)),current.defaults),
        data=>update({action,title:data.title,target:data.target==='external'?data.name:data.target,source:data.source,clean:!!data.clean,upgrade:!!data.upgrade,defaults:selected(data)}),'Подготовить')
      const fields=modal.querySelector('form').elements
      fields.target.onchange=()=>{
        for(const key of ['clean','upgrade'])fields[key].disabled=fields.target.value==='@server'
      }
      return
    }
    if(action==='assign'){
      const release=rows.releases.find(row=>String(row.id)===id)
      const options=rows.users.filter(u=>u.key).map(u=>[u.key,u.login])
      if(release.status!=='draft')options.unshift(['','Все проекты'])
      return form('Назначить выпуск № '+id,choose('Проект','project',options)+choose('Когда применить','when',[['next','При следующем запуске'],['now','При первой возможности'],['date','По сроку']])+field('Срок обновления','date','datetime-local'),
        data=>update({action,id,project:data.project||null,deadline:data.when==='date'?new Date(data.date).toISOString():data.when==='now'?new Date().toISOString():null}))
    }
    const names={revoke:'Завершить сеансы',disable:'Заблокировать',enable:'Разблокировать',publish:'Опубликовать выпуск',block:'Запретить выпуск',publishSkill:'Опубликовать навык',revokeSkill:'Отозвать навык',start:'Запустить проект',stop:'Остановить проект',apply:'Применить выпуск',force:'Прервать работу проекта'}
    const target=who?.login||rows.users.find(u=>u.key===id)?.login||rows.skills.find(s=>s.id===id)?.name||'№ '+id
    const project=['start','stop','apply','force'].includes(action)
    return confirmAction(names[action],target+(action==='force'?' · Активные задания будут прерваны.':action==='block'?' · Установленным проектам будет назначен активный выпуск.':''),()=>update(project?{action:action==='force'?'stop':action,project:id,force:action==='force'}:{action,id}),['disable','force','block'].includes(action))
  }
  return {load,click,personal}
}
