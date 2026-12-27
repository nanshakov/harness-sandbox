export const snapshotActions = {
 snapshotStorage:'Настройка хранилища снапшотов', snapshotCreate:'Создание снапшота', snapshotRestore:'Восстановление снапшота',
 snapshotClone:'Клонирование проекта', snapshotDelete:'Удаление снапшота', snapshotProtect:'Защита снапшота',
 snapshotExport:'Экспорт снапшота', snapshotImport:'Импорт снапшота', snapshotPolicy:'Сохранение правил хранения',
 snapshotPrune:'Очистка снапшотов', snapshotRollback:'Возврат к предыдущим томам', snapshotRecover:'Снятие пауз с контейнеров',
}

const options = {chats:'Чаты',history:'История вызовов и заданий',cache:'Кэш',images:'Образы Docker'}
const byNewest = (a,b) => b.created.localeCompare(a.created)
const date = value => new Date(value).toLocaleString('ru-RU',{dateStyle:'medium',timeStyle:'short'})

export function snapshotPanel({browse=()=>'',page,modal,esc,ico,btn,tag,hint,blank,bytes,label,api,run,dialog,error,confirmAction,isDialog}) {
 let data, state, mode='tree', html=''
 const closedScopes=new Set()
 const closedBranches=new Set()
 const targetTitle = key => key==='harness' ? 'Harness' : label(key)
 const scopeTitle = scope => scope==='all' ? 'Весь проект' : scope.split(',').map(targetTitle).join(', ')
 const amount = value => typeof value==='number' ? bytes(value) : '—'
 const control = (label,action,icon='',cls='',value='') => data?.managed&&['storage','import','export','clone'].includes(action)?'':btn(label,'snap:'+action,icon,cls,value)
 const current = item => data.heads[item.scope]===item.id
 const badge = (text,icon,cls='') => '<span class="snapshot-badge '+cls+'">'+ico(icon)+esc(text)+'</span>'
 const badges = item => (current(item)?badge('Текущий','circle-check','current'):'')+
  (item.protected?badge('Защищён','shield-check','protected'):'')
 const check = (key,title,checked=false) => '<label class="snapshot-check"><input type="checkbox" name="'+key+'" '+(checked?'checked':'')+'><span>'+esc(title)+'</span></label>'
 const pathInput = (mode,title,value='',placeholder='') => '<div class="field"><label for="snapshot-path">'+esc(title)+'</label>'+
  '<div class="path-field"><input id="snapshot-path" name="path" required value="'+esc(value)+'" placeholder="'+esc(placeholder)+'" spellcheck="false">'+browse(mode)+'</div></div>'

 function form(title,body,submit,handler,danger=false) {
  const seq=dialog(title,'<form id="snapshot-form">'+body+'<div class="actions">'+btn('Отмена','close')+
   '<button type="submit" class="'+(danger?'danger':'primary')+'">'+esc(submit)+'</button></div></form>')
  const element=modal.querySelector('#snapshot-form')
  element.onsubmit=async event=>{
   event.preventDefault()
   const button=element.querySelector('button[type=submit]')
   button.disabled=true
   modal.querySelector('#msg').hidden=true
   try{await handler(new FormData(element))}
   catch(e){if(isDialog(seq)){button.disabled=false;error(e)}}
  }
  element.querySelector('input')?.focus()
  return element
 }

 function treeRows(items) {
  const groups=new Map()
  for(const item of items){
   if(!groups.has(item.scope))groups.set(item.scope,[])
   groups.get(item.scope).push(item)
  }
  const scopes=[...groups].sort(([a],[b])=>a==='all'?-1:b==='all'?1:scopeTitle(a).localeCompare(scopeTitle(b),'ru'))
  return scopes.map(([scope,items])=>{
   const ids=new Set(items.map(item=>item.id)), children=new Map()
   for(const item of items){
    const parent=ids.has(item.parent)?item.parent:null
    if(!children.has(parent))children.set(parent,[])
    children.get(parent).push(item)
   }
   const visited=new Set(), rows=[]
   const stack=[...(children.get(null)??[])].reverse().map(item=>({item,depth:0,lines:[],last:false}))
   while(stack.length||visited.size<items.length){
    if(!stack.length)stack.push({item:items.find(item=>!visited.has(item.id)),depth:0,lines:[],last:true})
    const {item,depth,lines,last,hidden}=stack.pop()
    if(visited.has(item.id))continue
    visited.add(item.id)
    const next=children.get(item.id)??[]
    const expanded=!closedBranches.has(item.id)
    const continuation=depth===0?lines:[...lines,!last].slice(-5)
    for(let i=next.length-1;i>=0;i--)stack.push({item:next[i],depth:depth+1,lines:continuation,last:i===next.length-1,hidden:hidden||!expanded})
    if(hidden)continue
    const guides='<span class="snapshot-guides" aria-hidden="true">'+lines.map(line=>'<i class="'+(line?'continuation':'')+'"></i>').join('')+
     (depth?'<i class="fork '+(last?'last-branch':'')+'"></i>':'')+'</span>'
    const marker=next.length?'<button type="button" class="snapshot-fold" data-do="snap:fold" data-val="'+esc(item.id)+'" aria-expanded="'+expanded+
     '" aria-label="'+esc((expanded?'Свернуть':'Развернуть')+' ветвь от '+item.name)+'">'+ico('chevron-down')+'</button>':
     '<span class="snapshot-point" aria-hidden="true"></span>'
    rows.push('<li class="snapshot-branch'+(current(item)?' current':'')+'">'+guides+'<span class="snapshot-marker">'+marker+'</span>'+
     '<button type="button" class="snapshot-node" data-do="snap:details" data-val="'+esc(item.id)+'" '+(current(item)?'aria-current="true"':'')+'>'+
     '<span class="snapshot-node-text"><b>'+esc(item.name)+'</b>'+
     '<small>'+esc(date(item.created))+(next.length>1?' · Ветвей '+next.length:'')+'</small></span><span class="snapshot-badges">'+
     badges(item)+'</span><span class="snapshot-size">'+esc(amount(item.bytes))+'</span>'+ico('chevron-right')+'</button></li>')
   }
   const head=items.find(current)
   return '<details class="snapshot-scope" data-snapshot-scope="'+esc(scope)+'" '+(closedScopes.has(scope)?'':'open')+'><summary>'+ico('chevron-down')+
    '<span>'+esc(scopeTitle(scope))+'</span><span class="count">'+items.length+'</span>'+(head?'<small>Текущий · '+esc(head.name)+'</small>':'')+
    '</summary><ul class="snapshot-tree" aria-label="'+esc(scopeTitle(scope))+'">'+rows.join('')+'</ul></details>'
  }).join('')
 }

 function tableRows(items) {
  return '<div class="snapshot-table-wrap" tabindex="0" role="region" aria-label="Таблица снапшотов"><table class="snapshot-table"><thead><tr>'+
   '<th scope="col">Имя</th><th scope="col">Состав</th><th scope="col">Создан</th><th scope="col">Размер</th><th scope="col">Статус</th></tr></thead><tbody>'+
   items.map(item=>'<tr><th scope="row">'+control(item.name,'details','database','subtle',item.id)+'</th><td>'+esc(scopeTitle(item.scope))+'</td><td>'+
    esc(date(item.created))+'</td><td>'+esc(amount(item.bytes))+'</td><td><span class="snapshot-badges">'+(badges(item)||'—')+'</span></td></tr>').join('')+
   '</tbody></table></div>'
 }

 function storageCard() {
  const metric = (title,value) => '<div class="snapshot-metric"><dt>'+esc(title)+'</dt><dd>'+esc(value)+'</dd></div>'
  return '<section class="snapshot-store card" aria-label="Хранилище снапшотов"><div class="snapshot-location">'+
   '<span class="logo">'+ico('hard-drive')+'</span><div class="grow"><h2>Хранилище на хосте</h2>'+
   (data.path?'<code>'+esc(data.path)+'</code>':'<p class="muted">Общая папка для снапшотов всех проектов</p>')+'</div>'+
   control(data.path?'Изменить':'Указать папку','storage',data.path?'settings-2':'folder-open')+'</div>'+
   (data.path?'<dl class="snapshot-metrics">'+metric('Снапшоты на диске',amount(data.usedBytes))+(data.managed?'':metric('Свободно на диске',amount(data.freeBytes)))+'</dl>':'')+'</section>'
 }

 function operationStatus() {
  const operation=state.operations.find(op=>op.code===null&&Object.hasOwn(snapshotActions,op.action))
  return (data.needsRecovery&&!operation?'<div class="snapshot-alert warning">'+ico('triangle-alert')+'<span>После прерванного создания снапшота контейнеры проекта могут оставаться на паузе.</span>'+
    control('Снять паузы','recover','wrench')+'</div>':'')+
   (operation?'<div class="snapshot-operation">'+tag('Выполняется','work')+'<span>'+esc(snapshotActions[operation.action])+'</span>'+
    btn('Ход операции','op','activity','subtle',operation.id)+'</div>':'')
 }

 function inventory() {
  const items=[...data.items].sort(byNewest)
  const toggle = (id,title,icon) => '<button type="button" data-do="snap:mode" data-val="'+id+'" aria-pressed="'+(mode===id)+'">'+ico(icon)+title+'</button>'
  return '<div class="snapshot-toolbar row">'+control('Создать снапшот','create','plus','primary')+control('Импорт','import','folder-input')+
   control('Правила хранения','policy','sliders-horizontal')+(data.canRollback?control('Вернуть предыдущие тома','rollback','rotate-cw'):'')+'</div>'+
   '<section class="snapshot-inventory" aria-labelledby="snapshot-title"><header class="snapshot-inventory-head"><h2 id="snapshot-title">История снапшотов <span class="count">'+items.length+'</span></h2>'+
   (items.length?'<div class="snapshot-view" role="group" aria-label="Вид истории">'+toggle('tree','Дерево','list-tree')+toggle('table','Таблица','list-checks')+'</div>':'')+'</header>'+
   '<div class="card">'+(items.length?(mode==='tree'?treeRows(items):tableRows(items)):blank('У проекта пока нет снапшотов'))+'</div></section>'
 }

 function render(nextData,nextState) {
  if(state?.project!==nextState.project){closedScopes.clear();closedBranches.clear()}
  else for(const node of page.querySelectorAll('details[data-snapshot-scope]')){
   const scope=node.dataset.snapshotScope
   if(node.open)closedScopes.delete(scope)
   else closedScopes.add(scope)
  }
  data=nextData
  state=nextState
  const unavailable=data.storageError?'<div class="snapshot-alert warning">'+ico('triangle-alert')+'<span>'+esc(data.storageError)+'</span></div>':''
  const content=data.path&&!data.storageError?inventory():(data.canRollback?'<div class="row">'+control('Вернуть предыдущие тома','rollback','rotate-cw')+'</div>':'')
  const next='<div class="snapshot-page">'+storageCard()+unavailable+operationStatus()+content+'</div>'
  if(html===next&&page.firstElementChild?.classList.contains('snapshot-page'))return
  const active=page.contains(document.activeElement)?document.activeElement:null
  html=next
  page.innerHTML=next
  if(active?.dataset.do){
   const target=[...page.querySelectorAll('[data-do]')].find(el=>el.dataset.do===active.dataset.do&&el.dataset.val===active.dataset.val)
   target?.focus({preventScroll:true})
  }else if(active?.tagName==='SUMMARY'){
   const target=[...page.querySelectorAll('details[data-snapshot-scope]')].find(el=>el.dataset.snapshotScope===active.parentElement.dataset.snapshotScope)
   target?.querySelector('summary').focus({preventScroll:true})
  }
 }

 function details(item) {
  const field = (title,value) => '<div><dt>'+esc(title)+'</dt><dd>'+esc(value)+'</dd></div>'
  const parent=data.items.find(entry=>entry.id===item.parent)
  const extra=Object.entries(options).filter(([key])=>item.options?.[key]).map(([,name])=>name)
  dialog(item.name,'<div class="snapshot-badges field">'+badges(item)+'</div><dl class="snapshot-details">'+
   field('Состав',scopeTitle(item.scope))+(item.scope==='all'&&item.targets?.length?field('Сохранённые окружения',item.targets.map(targetTitle).join(', ')):'')+
   field('Создан',date(item.created))+field('Размер',amount(item.bytes))+
   field('Родительский снапшот',parent?.name??item.parent??'—')+(extra.length?field('Дополнительно',extra.join(', ')):'')+
   '</dl>'+(item.note?'<p class="snapshot-note">'+esc(item.note)+'</p>':'')+'<code class="snapshot-id">'+esc(item.id)+'</code>'+
   '<div class="row field">'+control('Восстановить','restore','rotate-cw','primary',item.id)+control('Клонировать','clone','clipboard-copy','',item.id)+
   control('Экспорт','export','download','',item.id)+'</div><div class="row field">'+
   control(item.protected?'Снять защиту':'Защитить','protect','shield-check','',item.id)+
   (item.protected?'':control('Удалить','delete','trash-2','clean',item.id))+'</div>')
 }

 function create() {
  const element=form('Создать снапшот',hint('Контейнеры, которые пишут в выбранные тома, встанут на паузу на время упаковки. Внешние соединения могут прерваться.')+
   '<label class="field">Имя снапшота<input name="name" maxlength="'+esc(data.nameChars)+'" required autofocus></label>'+
   '<label class="field">Заметка<textarea name="note" maxlength="'+esc(data.noteChars)+'" rows="2"></textarea></label>'+
   '<fieldset class="snapshot-fields"><legend>Состав</legend><div class="snapshot-options">'+
   '<label class="snapshot-check"><input type="radio" name="scope" value="all" checked>Весь проект</label>'+
   '<label class="snapshot-check"><input type="radio" name="scope" value="selected">Выбрать компоненты</label></div>'+
   '<fieldset class="snapshot-choices" aria-label="Компоненты" hidden disabled>'+data.targets.map(key=>
    '<label class="snapshot-check"><input type="checkbox" value="'+esc(key)+'" name="target">'+esc(targetTitle(key))+'</label>').join('')+
   '</fieldset></fieldset><fieldset class="snapshot-fields"><legend>Дополнительно</legend><div class="snapshot-options">'+
   Object.entries(options).filter(([k])=>!data.managed||k!=='images').map(([key,title])=>check(key,title)).join('')+check('protect','Защитить от удаления')+'</div></fieldset>'+
   '<div class="row field"><button type="button" id="snapshot-estimate">Оценить объём</button><span class="muted" role="status" id="estimate-result">'+(data.managed?'':'Свободно · '+amount(data.freeBytes))+'</span></div>',
   'Создать',fields=>{
    const targets=fields.getAll('target')
    if(fields.get('scope')==='selected'&&!targets.length)throw Error('Выберите Harness или хотя бы одно окружение.')
    const name=fields.get('name').trim()
    if(!name)throw Error('Введите имя снапшота.')
    return run('snapshotCreate',{name,note:fields.get('note'),targets,...Object.fromEntries([...Object.keys(options),'protect'].map(key=>[key,fields.has(key)]))})
   })
  const choices=element.querySelector('.snapshot-choices')
  const estimate=element.querySelector('#snapshot-estimate')
  const output=element.querySelector('#estimate-result')
  let revision=0
  estimate.onclick=async()=>{
   const fields=new FormData(element),targets=fields.getAll('target'),seq=++revision
   if(fields.get('scope')==='selected'&&!targets.length){output.textContent='Выберите компоненты';return}
   estimate.disabled=true
   output.textContent='Подсчёт без паузы…'
   try{
    const result=await api('snapshotEstimate',{targets,images:fields.has('images')})
    if(seq===revision)output.textContent='До исключений и сжатия · '+amount(result.bytes)+(data.managed?'':' · Свободно '+amount(result.freeBytes))
   }catch(e){if(seq===revision)output.textContent=e.message}
   finally{estimate.disabled=false}
  }
  element.onchange=()=>{
   revision++
   output.textContent=data.managed?'':'Свободно · '+amount(data.freeBytes)
   choices.hidden=choices.disabled=element.elements.scope.value==='all'
   const hasHarness=choices.hidden||choices.querySelector('input[value=harness]')?.checked
   element.elements.chats.disabled=element.elements.history.disabled=!hasHarness
  }
 }

 function requireStopped() {
  if(state.engine&&state.rows.every(row=>['exited','created','dead'].includes(row.state)))return true
  dialog('Проверьте состояние проекта',hint(state.engine?'Остановите проект вручную на странице обзора, затем вернитесь к восстановлению.':'Подключите Docker и обновите состояние проекта перед восстановлением.')+
   '<div class="actions">'+btn('К обзору','go','layout-dashboard','primary','home')+'</div>')
  return false
 }

 function restore(item) {
  if(!requireStopped())return
  form('Восстановить «'+item.name+'»',hint('Проект '+state.project+' должен быть остановлен. Содержимое снапшота будет развёрнуто в новые тома. Запустите проект после завершения операции. Ход и результат доступны в разделе «Операции».')+
   check('backup','Сделать резервный снапшот перед восстановлением',true),'Восстановить',
   fields=>run('snapshotRestore',{id:item.id,backup:fields.has('backup')}),true)
 }

 function policy() {
  const {keep,days,hours,auto}=data.policy
  const number = (key,title,value) => '<label>'+esc(title)+'<input type="number" name="'+key+'" required min="0" step="1" value="'+esc(value??0)+'"></label>'
  form('Правила хранения',hint('Лимит количества применяется отдельно к каждому составу. Защищённые и текущие снапшоты сохраняются. Ноль отключает соответствующее правило.')+
   '<div class="snapshot-policy field">'+number('keep','Лимит последних снапшотов',keep)+number('days','Удалять старше, дней',days)+
   number('hours','Создавать автоматически каждые, ч',hours)+'</div><div class="field">'+check('auto','Применять очистку после создания снапшота',auto)+'</div>'+
   '<div class="field">'+control('Предпросмотр очистки','prune','trash-2','clean')+'</div>','Сохранить',fields=>
   run('snapshotPolicy',{keep:Number(fields.get('keep')),days:Number(fields.get('days')),hours:Number(fields.get('hours')),auto:fields.has('auto')}))
 }

 async function prune() {
  const seq=dialog('Предпросмотр очистки',hint('Используются сохранённые правила хранения.')+
   '<div id="snapshot-preview" role="status">'+hint('Подсчитываю снапшоты…')+'</div><div class="actions">'+control('К правилам','policy')+'</div>')
  let plan
  try{plan=await api('snapshotPrunePreview')}
  catch(e){
   if(isDialog(seq)){modal.querySelector('#snapshot-preview').replaceChildren();error(e)}
   return
  }
  if(!isDialog(seq))return
  const target=modal.querySelector('#snapshot-preview')
  target.innerHTML=plan.items.length?'<p><b>'+plan.items.length+'</b> · '+esc(amount(plan.bytes))+'</p><ul class="snapshot-prune-list">'+
   plan.items.map(item=>'<li>'+esc(item.name)+' <span class="muted">· '+esc(date(item.created))+'</span></li>').join('')+'</ul>'+control('Удалить по правилам','pruneApply','trash-2','danger'):
   hint('По сохранённым правилам удалять нечего.')
 }

 function click(action,value) {
  const item=data.items.find(entry=>entry.id===value)
  switch(action){
   case 'mode':mode=value;return render(data,state)
   case 'storage':return form('Папка хранилища',hint('Путь на хосте применяется ко всем проектам. Изменение пути переключает хранилище.')+
    pathInput('storage','Абсолютный путь',data.path??'',state.windows?'D:\\HarnessSnapshots':'/srv/harness-snapshots'),'Сохранить',
    fields=>run('snapshotStorage',{path:fields.get('path')}))
   case 'create':return create()
   case 'import':return form('Импортировать снапшот',hint('Укажите папку экспорта на хосте. Импортируйте снапшоты из доверенных источников.')+
    pathInput('directory','Абсолютный путь к папке экспорта'),'Импортировать',fields=>run('snapshotImport',{path:fields.get('path')}))
   case 'policy':return policy()
   case 'prune':return prune()
   case 'pruneApply':return confirmAction('Очистить снапшоты','Подтвердите удаление снапшотов по сохранённым правилам хранения.',()=>run('snapshotPrune'),true)
   case 'rollback':return requireStopped()&&confirmAction('Вернуть предыдущие тома','Проект должен быть остановлен. После возврата запустите проект вручную.',()=>run('snapshotRollback'),true)
   case 'recover':return confirmAction('Снять паузы с контейнеров','Будет возобновлена работа контейнеров, приостановленных для записи снапшота проекта '+state.project+'.',()=>run('snapshotRecover'))
  }
  if(!item)throw Error('Снапшот отсутствует. Обновите список.')
  switch(action){
   case 'details':return details(item)
   case 'fold':{
    if(closedBranches.has(item.id))closedBranches.delete(item.id)
    else closedBranches.add(item.id)
    return render(data,state)
   }
   case 'restore':return restore(item)
   case 'clone':return form('Клонировать «'+item.name+'»',hint('Для копии будут созданы тома нового проекта. Вы сможете выбрать и запустить его отдельно.')+
    '<label class="field">Имя нового проекта<input name="project" required maxlength="32" pattern="[a-z0-9][a-z0-9\\-]{0,31}" placeholder="demo-copy" spellcheck="false"></label>',
    'Клонировать',fields=>run('snapshotClone',{id:item.id,targetProject:fields.get('project')}))
   case 'export':return form('Экспортировать «'+item.name+'»',hint('Выберите место для экспорта. Новая подпапка будет создана при экспорте.')+
    pathInput('export','Абсолютный путь к новой папке'),'Экспортировать',fields=>run('snapshotExport',{id:item.id,path:fields.get('path')}))
   case 'protect':{
    const apply=()=>run('snapshotProtect',{id:item.id,protected:!item.protected})
    return item.protected?confirmAction('Снять защиту снапшота','К снапшоту снова будут применяться правила удаления.',apply):apply()
   }
   case 'delete':return !item.protected&&confirmAction('Удалить «'+item.name+'»','Снапшот будет удалён из хранилища. Подтвердите действие.',()=>run('snapshotDelete',{id:item.id}),true)
  }
 }

 return {render,click}
}
