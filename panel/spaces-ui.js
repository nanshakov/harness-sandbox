export function spacePanel(ui){
  const {page,esc,btn,opt,tag,hint,section,blank,label,api,token,dialog,close,notice,go,error,confirmAction,isDialog}=ui
  const $=s=>document.querySelector(s)
  const button=(text,action,icon='',cls='',value='')=>btn(text,'space:'+action,icon,cls,value)
  const remove=(action,id,title,text)=>'<button type="button" class="clean ws-delete" data-do="space:'+action+'" data-val="'+esc(id)+'" title="'+esc(title)+'" aria-label="'+esc(title)+'">'+ui.ico('trash-2')+esc(text)+'</button>'
  const profileName=p=>typeof p==='object'?'Свой профиль':({default:'Как в модели',code:'Код',dialog:'Диалог',auto:'Наследовать'})[p]
  const profileLabel={temperature:'Температура',top_p:'Top P',top_k:'Top K',min_p:'Min P',repetition_penalty:'Штраф за повторение',presence_penalty:'Штраф за присутствие',frequency_penalty:'Частотный штраф'}
  let project,d,key,sessionId,tab='chats',live,busy=false,models
  const store=()=>localStorage.setItem('ws:'+project,key)
  const current=()=>d.spaces.find(s=>s.key===key)
  const focus=()=>sessionId==='@'?d.project:current()?.chats.find(c=>c.id===sessionId)||current()||d.project
  const target=()=>focus()===d.project?{}:{key,...(focus()===current()?{}:{sessionId})}
  const call=input=>api('spaces',{input,confirm:true,project})
  function render(){
    const ws=current()
    const pick=ws?'<select id="ws-select" aria-label="Рабочая область">'+d.spaces.map(s=>opt(s.key,s.title+(s.key?' · '+s.key:' · корень'),key)).join('')+'</select>':''
    const tabs=[['chats','Диалоги'],['skills','Навыки'],['profile','Генерация']]
    page.innerHTML='<div class="ws-page"><div class="row ws-bar">'+pick+button('Новая область','create','plus',ws?'':'primary')+
      '<span class="grow"></span>'+tabs.map(([v,t])=>button(t,'tab','',tab===v?'ws-active':'subtle',v)).join('')+'</div>'+
      (tab==='chats'?chats(ws):scopePicker(ws)+(tab==='skills'?skills():profiles()))+'</div>'
    const select=$('#ws-select')
    if(select)select.onchange=()=>{key=select.value;sessionId=undefined;store();render()}
    const scope=$('#ws-scope')
    if(scope)scope.onchange=()=>{sessionId=scope.value||undefined;render()}
    if(tab==='skills')bindUpload()
    if(tab==='profile')bindProfile()
  }
  function chats(ws){
    if(!ws)return '<div class="card pad"><h2>Начните с рабочей области</h2>'+hint('Создайте общую папку для связанных задач. Каждый диалог получает свою историю, файлы остаются доступны следующим чатам.')+button('Создать область','create','plus','primary')+'</div>'
    return '<div class="card pad ws-detail"><div class="row"><div class="grow"><h2>'+esc(ws.title)+'</h2><code>'+esc(ws.path)+'</code></div>'+
      button('Новый диалог','chat','plus','primary')+'</div>'+hint('Новый чат начнётся с чистой историей в этой папке. Для передачи решений между чатами используйте /handoff и откройте HANDOFF.md в следующем чате.')+
      '<div class="row">'+button('Файлы Harness','files','folders','','harness')+d.boxes.map(box=>button(label(box),'files','','',box)).join('')+
      (ws.key?'<span class="grow"></span>'+remove('deleteSpace',ws.id,'Безвозвратно удалить область «'+ws.title+'», все её диалоги и файлы','Удалить область'):'')+'</div></div>'+
      section('Диалоги',button('Задания области','jobs','list-checks','subtle')+button('Журнал','history','history','subtle'),ws.chats.length)+
      '<div class="card">'+(ws.chats.map(chat=>'<div class="pad ws-chat"><div class="grow"><b>'+esc(chat.title)+'</b><small>'+esc(chat.id)+'</small>'+
        (models?modelSummary(ws.key,chat.id):'')+'</div><div class="row">'+
        button('Навыки · '+chat.enabled.length,'skills','','',chat.id)+button(profileName(chat.profile),'profile','settings-2','',chat.id)+
        button('Задания','jobs','list-checks','subtle',chat.id)+button('Журнал','history','history','subtle',chat.id)+
        remove('deleteChat',chat.id,'Безвозвратно удалить диалог «'+chat.title+'»','Удалить')+'</div></div>').join('')||
        blank('Здесь появятся диалоги этой области. Создайте первый диалог.'))+'</div>'+
      hint('Откройте Harness и выберите диалог в этой области. В уже открытой вкладке может понадобиться обновление. Одновременная правка одного файла из двух чатов может привести к потере изменений.')
  }
  function scopePicker(ws){
    return '<div class="card pad"><div class="row"><label for="ws-scope">Настройки для</label><select id="ws-scope">'+opt('@','Всего проекта',focus()===d.project?'@':'')+
      (ws?opt('','Области · '+ws.title,sessionId||'')+ws.chats.map(c=>opt(c.id,'Чата · '+c.title,sessionId)).join(''):'')+'</select></div>'+
      hint('Чат наследует настройки области, область наследует настройки проекта. Изменения действуют со следующего запроса.')+'</div>'
  }
  function skills(){
    const scoped=focus()
    const active=d.catalog.filter(item=>item.active)
    return section('Реестр проекта','',active.length)+'<div class="ws-layout"><div class="card">'+(active.map(item=>{
      const versions=d.catalog.filter(v=>v.name===item.name)
      const mode=scoped.local.skills?.[item.name]||'auto'
      return '<div class="pad"><div class="row"><b class="grow">'+esc(item.shared?'Общий · '+item.name.slice(7):item.name)+'</b>'+  (item.revoked?tag('Версия отозвана','bad'):scoped.enabled.includes(item.name)?tag('Включён'):'<span class="muted">Выключен</span>')+'</div>'+
        hint(item.description)+'<div class="row"><select data-skill="'+esc(item.name)+'" aria-label="'+esc(item.name)+'">'+
        opt('auto',scoped===d.project?'В реестре':'Наследовать',mode)+opt('on','Включить',mode)+opt('off','Выключить',mode)+'</select>'+
        button('Инструкция · '+item.version,'inspect','file-text','subtle',item.id)+(item.shared?'':button(item.revoked?'Вернуть версию':'Отозвать версию','revoke','','subtle',item.id))+'</div>'+
        (versions.length>1?'<div class="row field">'+versions.map(v=>button(v.version,'version','','',v.id)).join('')+'</div>':'')+'</div>'
    }).join('')||blank('Загрузите первый навык. Затем выберите, где его включить.'))+'</div>'+
    '<div class="card pad"><label id="ws-drop">Перетащите ZIP сюда<span>или выберите файл</span><input id="ws-zip" type="file" accept=".zip"></label>'+
    hint('Один SKILL.md и дополнительные файлы. До '+d.maxZip+' МиБ. Навык появится в реестре выключенным. Подключайте только проверенные инструкции.')+
    (d.folder?'<h3>Входящая папка</h3><code>'+esc(d.folder)+'</code>'+hint('Положите сюда ZIP и обновите список. Импортируйте нужную версию вручную.')+
    d.names.map(name=>button(name,'inbox','download','field',name)).join('')+button('Обновить список','refresh','refresh-cw','subtle field'):hint('Общие навыки публикует администратор. Загруженные здесь ZIP доступны только вам.'))+'</div></div>'
  }
  const titleOf=m=>m?m.name+' · '+m.remote_id:'Модель недоступна'
  function modelSummary(area,id){
    const m=selection({key:area,sessionId:id}).current
    return '<small>'+esc((m&&m.provider!=='strata'?'Внешняя модель · ':'')+titleOf(m))+'</small>'
  }
  function selection({key:area='*',sessionId:id=''}=target()){
    const at=(w,c)=>models.choices.find(s=>s.workspace===w&&s.chat===c)?.model
    const find=id=>models.models.find(m=>m.id===id)
    const inherited=find((id&&at(area,''))||(area!=='*'&&at('*',''))||models.preferred)
    const saved=at(area,id)
    return {saved,inherited,current:saved?find(saved):inherited}
  }
  function modelForm(){
    const {saved,inherited,current}=selection()
    return section('Модель')+'<section class="card pad llm-pick"><label>Модель для выбранного уровня<select id="ws-model">'+
      opt('','Наследовать · '+titleOf(inherited),saved||'')+
      (saved&&!current?opt(saved,'Выбранная модель недоступна',saved):'')+
      models.models.map(m=>opt(m.id,titleOf(m)+(m.provider==='strata'?'':' · внешняя'),saved)).join('')+'</select></label>'+
      '<div id="ws-model-info"></div><div class="actions">'+button('Применить модель','saveModel','check','primary')+'</div></section>'
  }
  function profiles(){
    const row=focus(),value=row.local.profile??'auto'
    const mode=typeof value==='object'?'custom':value
    const values=typeof row.profile==='object'?row.profile:d.presets[row.profile]||d.presets.code
    return (models?modelForm():'')+section('Параметры генерации')+'<div class="card pad"><div class="row"><div class="grow"><h3>'+esc(models?titleOf(selection().current):d.model)+'</h3>'+hint('Сейчас · '+profileName(row.profile))+'</div><select id="ws-profile" aria-label="Профиль">'+
      ['auto','default',...Object.keys(d.presets),'custom'].map(k=>opt(k,k==='custom'?'Свой профиль':profileName(k),mode)).join('')+'</select></div>'+
      '<div id="ws-tuning"><div class="ws-sliders">'+Object.entries(d.ranges).map(([k,[min,max,step]])=>
        '<label>'+profileLabel[k]+'<output>'+values[k]+'</output><input type="range" data-setting="'+k+'" min="'+min+'" max="'+max+'" step="'+step+'" value="'+values[k]+'"></label>').join('')+
        '<label>Глубина рассуждения<select id="ws-thinking">'+['off','low','medium','high'].map((k,i)=>opt(k,['Выкл.','Низкая','Средняя','Высокая'][i],values.reasoning_effort)).join('')+'</select></label></div></div>'+
      hint('Профиль применяется к основным запросам диалога. Поддержка параметров зависит от сервера модели. Загрузка модели не выполняется.')+
      '<div class="actions">'+button('Сохранить профиль','saveProfile','settings-2','primary')+'</div></div>'
  }
  function bindProfile(){
    if(models){
      const field=$('#ws-model')
      field.onchange=()=>{
        const m=field.value?models.models.find(m=>m.id===field.value):selection().inherited
        $('#ws-model-info').innerHTML=m?hint('Контекст · '+m.context_tokens+' токенов. Ответ до '+m.output_tokens+' токенов.')+
          (m.provider==='strata'?hint('Локальная Strata'):'<p class="llm-warn">Внешний API может получить историю текущего диалога, фрагменты файлов и результаты инструментов.</p>'):hint('Модель отключена или доступ отозван. Выберите другую.')
      }
      field.onchange()
    }
    const menu=$('#ws-profile'),thinking=$('#ws-thinking')
    const sliders=[...page.querySelectorAll('[data-setting]')]
    function sync(){
      $('#ws-tuning').hidden=['auto','default'].includes(menu.value)
      const preset=d.presets[menu.value]
      for(const field of sliders){
        if(preset)field.value=preset[field.dataset.setting]
        field.previousElementSibling.textContent=field.value
        field.oninput=()=>{field.previousElementSibling.textContent=field.value;menu.value='custom'}
      }
      if(preset)thinking.value=preset.reasoning_effort
      thinking.onchange=()=>{menu.value='custom'}
    }
    menu.onchange=sync
    sync()
  }
  async function save(input,upload){
    if(busy)return
    const valid=live
    busy=true
    const deleting=input.action==='deleteSpace'||input.action==='deleteChat'
    if(deleting)for(const el of page.querySelectorAll('.ws-page button,.ws-page select'))el.disabled=true
    try{
      let next
      if(upload){
        const res=await fetch('/skill-zip',{method:'POST',headers:{'Content-Type':'application/octet-stream',Authorization:'Bearer '+token,'X-Project':project},body:upload})
        next=await res.json()
        if(!res.ok)throw Error(next.error||'Не удалось загрузить ZIP')
      }else next=await call(input)
      if(!valid())return
      d=next
      if(input.action==='create'){key=input.key;sessionId=undefined;tab='chats';store()}
      if(input.action==='chat')sessionId=next.created
      if(deleting){
        if(input.action==='deleteSpace'){key='';store()}
        sessionId=undefined
        if(models)models.choices=models.choices.filter(c=>c.workspace!==input.key||(input.action==='deleteChat'&&c.chat!==input.sessionId))
        render()
        notice(next.warning||(input.action==='deleteSpace'?'Область, её диалоги и файлы удалены':'Диалог удалён. Общие файлы сохранены.'))
        return
      }
      close()
      render()
      if(input.action!=='list')notice(next.created?'Диалог создан. Выберите его в Harness.':next.installed?'Навык добавлен в реестр':'Сохранено')
    }finally{
      busy=false
      if(deleting&&valid())for(const el of page.querySelectorAll('.ws-page button,.ws-page select'))el.disabled=false
    }
  }
  function bindUpload(){
    const drop=$('#ws-drop')
    function upload(file){
      if(!file)return
      if(!/\.zip$/i.test(file.name)||file.size>d.maxZip*1024*1024)return notice('Выберите ZIP до '+d.maxZip+' МиБ')
      save({action:'install'},file).catch(error)
    }
    $('#ws-zip').onchange=e=>upload(e.target.files[0])
    drop.ondragover=e=>{e.preventDefault();drop.classList.add('over')}
    drop.ondragleave=()=>drop.classList.remove('over')
    drop.ondrop=e=>{e.preventDefault();drop.classList.remove('over');upload(e.dataTransfer.files[0])}
    for(const select of page.querySelectorAll('[data-skill]')){
      select.onchange=()=>save({action:'skill',...target(),name:select.dataset.skill,value:select.value}).catch(e=>{render();error(e)})
    }
  }
  async function click(action,value){
    const ws=current()
    if(action==='deleteSpace'&&ws?.key&&ws.id===value)return save({action,key:ws.key,workspaceId:ws.id})
    if(action==='deleteChat'&&ws?.chats.some(c=>c.id===value))return save({action,key:ws.key,sessionId:value})
    if(action==='saveModel'){
      const id=$('#ws-model').value
      const selected=id?models.models.find(m=>m.id===id):selection().inherited
      if(!selected)throw Error('Выберите доступную модель')
      const input={...target(),model:id||null,confirmExternal:selected.provider!=='strata'}
      const saveModel=async()=>{
        models=await api('llmChoose',{project,confirm:true,input})
        close()
        render()
        notice('Выбор модели сохранён для следующих запросов')
      }
      if(input.confirmExternal)return confirmAction('Передавать данные внешней модели?',titleOf(selected)+' получит запросы, историю и результаты инструментов на выбранном уровне. Это касается и диалогов, наследующих настройку.',saveModel)
      return saveModel()
    }
    if(action==='tab'){tab=value;sessionId=undefined;return render()}
    if(['skills','profile'].includes(action)){tab=action;sessionId=value;return render()}
    if(action==='files')return go('files',{box:value,parts:[...(value==='harness'?['workspace']:[]),...(key?['spaces',key]:[])]})
    if(['jobs','history'].includes(action)){
      const chat=ws.chats.find(c=>c.id===value)
      return go(action,{space:key,sessionId:chat?.id,title:chat?ws.title+' / '+chat.title:ws.title})
    }
    if(['create','chat'].includes(action)){
      const create=action==='create'
      dialog(create?'Новая рабочая область':'Новый диалог · '+ws.title,
        '<form id="ws-form"><label class="field">Название<input id="ws-title" required maxlength="'+d.titleLimit+'" placeholder="'+(create?'Квартальный отчёт':'Сверка итогов')+'"></label>'+
        (create?'<label class="field">Ключ папки<input id="ws-key" required maxlength="48" placeholder="report" pattern="[a-z0-9][a-z0-9\\-]{0,47}"></label>'+hint('Строчные латинские буквы, цифры и дефис. Папки появятся в Harness и подключённых окружениях.'):hint('Общие файлы и настройки области сохранятся. Переписка начнётся с чистого контекста.'))+
        '<div class="actions"><button type="submit" class="primary">Создать</button></div></form>')
      $('#ws-title').focus()
      $('#ws-form').onsubmit=e=>{e.preventDefault();save({action,key:create?$('#ws-key').value.trim():key,title:$('#ws-title').value.trim()}).catch(error)}
    }
    if(action==='refresh')return save({action:'list'})
    if(action==='inbox')return save({action,file:value})
    if(action==='inspect'){
      const item=d.catalog.find(v=>v.id===value)
      const n=dialog(item.name,hint('Загрузка…'))
      const {body}=await call({action,id:value})
      if(isDialog(n))dialog(item.name+' · '+item.version,'<pre>'+esc(body)+'</pre>'+hint(item.path)+'<pre>'+esc(item.files.join('\n'))+'</pre>',true)
    }
    if(action==='revoke')return confirmAction('Изменить доступ к версии', 'Изменение коснётся всех диалогов проекта. Правила подключения сохранятся.',()=>save({action,id:value}))
    if(action==='version')return confirmAction('Сменить активную версию', 'Инструкция изменится во всех чатах проекта, где включён этот навык.',()=>save({action,id:value}))
    if(action==='saveProfile'){
      let value=$('#ws-profile').value
      if(value==='custom'){
        value={reasoning_effort:$('#ws-thinking').value}
        for(const field of page.querySelectorAll('[data-setting]'))value[field.dataset.setting]=Number(field.value)
      }
      return save({action:'profile',...target(),value})
    }
  }
  return {click,async load(p,valid){
    if(project!==p){tab='chats';sessionId=undefined}
    project=p;live=valid
    page.innerHTML=blank('Загрузка рабочих областей…')
    const [next,catalog]=await Promise.all([call({action:'list'}),ui.account?api('llmCatalog',{project:p}):null])
    if(!valid())return
    models=catalog
    d=next
    key=localStorage.getItem('ws:'+p)
    if(!current())key=d.spaces[0]?.key
    render()
  }}
}
