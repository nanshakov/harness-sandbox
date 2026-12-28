export function providerPanel(ui,post){
  const {esc,btn,tag,hint,notice,section,blank,date,dialog,modal,close,confirmAction,page,error,current}=ui
  const button=(title,name,value='',cls='',icon='')=>btn(title,'sys:llm'+name,icon,cls,value)
  const tabs={connections:'Подключения',access:'Доступ пользователей',usage:'Статистика'}
  const check=(name,title,on)=>'<label class="sys-check"><input name="'+name+'" type="checkbox" '+(on?'checked':'')+'>'+esc(title)+'</label>'
  const field=(title,name,value='',attrs='required')=>'<label>'+esc(title)+'<input name="'+name+'" value="'+esc(value)+'" '+attrs+'></label>'
  const number=(title,name,value,min,max)=>field(title,name,value,'type="number" min="'+min+'" max="'+max+'" required')
  const count=n=>Number(n).toLocaleString('ru-RU')
  let rows,tab='connections',seq=0
  const provider=id=>rows.providers.find(p=>p.id===id)
  const model=id=>rows.models.find(m=>m.id===id)
  const title=m=>provider(m.provider).name+' · '+m.remote_id
  function connections(){
    return section('Провайдеры',button('Добавить провайдера','New','','primary','plus'),rows.providers.length)+
      rows.providers.map(p=>{
        const local=p.id==='strata'
        const status=p.checked_at?(p.healthy?'Ответ получен':'Ошибка')+' · '+date(p.checked_at):'Проверку ещё не запускали'
        const cards=rows.models.filter(m=>m.provider===p.id).map(m=>
          '<div class="row llm-model"><div class="grow"><b>'+esc(m.remote_id)+'</b>'+
          hint('Контекст '+count(m.context_tokens)+' · Ответ до '+count(m.output_tokens)+' токенов')+'</div>'+
          (p.enabled&&m.enabled?'':tag('Отключена'))+(local?'':button('Изменить','Edit',m.id))+button('Пробный запрос','Test',m.id)+'</div>').join('')
        return '<article class="card pad"><div class="row"><h3 class="grow">'+esc(p.name)+'</h3>'+
          tag(local?'Локальная · по умолчанию':p.enabled?'Внешний':'Отключён')+button('Настроить','Settings',p.id,'','settings-2')+'</div>'+
          hint(p.url+' · '+(local?'Ключ на сервере':p.has_key?'Ключ сохранён':'Без ключа'))+
          hint('Одновременно до '+p.slots+' · Таймаут '+p.timeout_s+' с · '+status)+
          '<div class="row">'+button(local?'Проверить API':'Загрузить модели','Discover',p.id,'','refresh-cw')+
          (local?'':button('Ввести ID вручную','Add',p.id))+'</div>'+cards+'</article>'
      }).join('')
  }
  function access(){
    return section('Доступ пользователей')+hint('Для новых пользователей доступна только локальная Strata. Настройки проекта, области и чата имеют приоритет над моделью по умолчанию.')+
      rows.users.map(u=>{
        const preferred=model(u.preferred??'strata')
        const available=(u.allowed??['strata']).map(model).filter(m=>m?.enabled&&provider(m.provider).enabled)
        return '<article class="card pad row"><div class="grow"><h3>'+esc(u.login)+'</h3>'+
          hint('По умолчанию · '+(available.includes(preferred)?title(preferred):'Модель недоступна'))+
          hint('Разрешено моделей · '+available.length)+'</div>'+tag(u.allow_external?'Внешние разрешены':'Только Strata')+
          button('Настроить доступ','Access',u.id)+'</article>'
      }).join('')
  }
  function usage(){
    return section('Расход за всё время')+hint('Учтены и пробные запросы. Если API не передал usage, запрос учитывается отдельно без оценки расхода токенов.')+
      (rows.totals.length?'<div class="card llm-usage"><table><thead><tr><th>Пользователь и модель</th><th>Запросы</th><th>Ошибки</th><th>Без usage</th><th>Вход</th><th>Выход</th><th>Всего токенов</th></tr></thead><tbody>'+
        rows.totals.map(r=>'<tr><td><b>'+esc(rows.users.find(u=>u.id===r.owner)?.login)+'</b>'+hint(title(model(r.model)))+'</td>'+
          [r.requests,r.failures,r.unreported,r.input,r.output,r.total].map(n=>'<td>'+count(n)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>':blank('Запросов пока не было'))
  }
  function render(){
    page.innerHTML='<div class="admin-list"><div class="row">'+Object.entries(tabs).map(([k,t])=>button(t,'Tab',k,k===tab?'ws-active':'subtle')).join('')+
      '<span class="grow"></span>'+button('Обновить','Refresh','','','refresh-cw')+'</div>'+({access,connections,usage})[tab]()+'</div>'
  }
  async function load(){
    const n=++seq,data=await post({action:'llmList'})
    if(n===seq&&current('providers')){rows=data;render()}
  }
  async function update(data){
    await post(data)
    close()
    notice('Сохранено')
    await load()
  }
  function form(name,body,save){
    dialog(name,'<form class="sys-stack" autocomplete="off">'+body+'<div class="actions">'+btn('Отмена','close')+'<button class="primary" type="submit">Сохранить</button></div></form>')
    const form=modal.querySelector('form')
    form.onsubmit=async e=>{
      e.preventDefault()
      const submit=form.querySelector('button[type=submit]')
      submit.disabled=true
      try{await save(Object.fromEntries(new FormData(form)))}
      catch(e){submit.disabled=false;error(e)}
    }
    return form
  }
  function settings(p){
    const local=p?.id==='strata'
    form(p?'Настройки · '+p.name:'Новый провайдер',local?hint('Адрес, ключ и параметры Strata задаются на сервере.')+limits(p):
      field('Название','name',p?.name,'required maxlength="80"')+
      field('Базовый адрес API','url',p?.url,'type="url" required placeholder="https://api.example.com/v1" '+(p?'readonly':''))+
      hint('Используется OpenAI Chat Completions. Для смены адреса создайте отдельное подключение.')+
      field(p?.has_key?'Новый ключ API · оставьте пустым, чтобы сохранить текущий':'Ключ API · если требуется','key','','type="password" maxlength="4096" autocomplete="new-password"')+
      (p?.has_key?check('clearKey','Удалить сохранённый ключ'):'')+limits(p)+check('enabled','Включить провайдера',p?.enabled??true),
      d=>update({action:'llmProvider',id:p?.id,version:p?.version,name:d.name,url:d.url,key:d.key,clearKey:!!d.clearKey,
        slots:+d.slots,timeout_s:+d.timeout_s,enabled:local||!!d.enabled}))
  }
  function limits(p){
    return '<div class="llm-pair">'+number('Одновременные запросы','slots',p?.slots??1,1,128)+number('Таймаут, с','timeout_s',p?.timeout_s??300,1,7200)+'</div>'
  }
  function edit(p,m,remote=''){
    form((m?'Модель':'Новая модель')+' · '+p.name,
      field('Идентификатор модели','remote_id',m?.remote_id??remote,'required maxlength="200" '+(m?'readonly':''))+
      '<div class="llm-pair">'+number('Контекст, токенов','context_tokens',m?.context_tokens??32768,1024,10000000)+
      number('Максимальный ответ','output_tokens',m?.output_tokens??4096,1,9999999)+'</div>'+hint('Сверьте ограничения с параметрами модели у провайдера.')+
      check('completion_limit','Использовать max_completion_tokens вместо max_tokens',m?.completion_limit)+
      check('stream_usage','Запрашивать usage в потоке',m?.stream_usage??true)+check('enabled','Включить модель',m?.enabled??true),
      d=>update({action:'llmModel',id:m?.id,version:m?.version,provider:p.id,remote_id:d.remote_id.trim(),
        context_tokens:+d.context_tokens,output_tokens:+d.output_tokens,enabled:!!d.enabled,completion_limit:!!d.completion_limit,stream_usage:!!d.stream_usage}))
  }
  function grant(u){
    const list=rows.models.filter(m=>m.enabled&&provider(m.provider).enabled)
    const formEl=form('Доступ · '+u.login,check('external','Разрешить передачу данных внешним провайдерам',u.allow_external)+
      '<div class="llm-options sys-stack">'+list.map(m=>check(m.id,title(m),(u.allowed??['strata']).includes(m.id))).join('')+'</div>'+
      '<label>Модель по умолчанию<select required name="preferred"></select></label>'+
      hint('После отзыва доступа диалоги с выбранной моделью потребуют нового выбора. Автоматического переключения нет.'),d=>{
        const allowed=list.filter(m=>d[m.id]).map(m=>m.id)
        const save=()=>update({action:'llmAccess',id:u.id,preferred:d.preferred,allowed,allow_external:!!d.external,confirmExternal:d.preferred!=='strata'})
        if(d.preferred!=='strata')return confirmAction('Использовать внешнюю модель?',title(model(d.preferred))+' получит историю, запросы и результаты инструментов во всех чатах, наследующих эту настройку.',save)
        return save()
      })
    const f=formEl.elements
    function sync(){
      const selected=f.preferred.value||u.preferred
      if(!f.external.checked)f.strata.checked=true
      for(const m of list){
        f[m.id].disabled=m.id!=='strata'&&!f.external.checked
        if(f[m.id].disabled)f[m.id].checked=false
      }
      f.preferred.replaceChildren(...list.filter(m=>!f[m.id].disabled&&f[m.id].checked).map(m=>new Option(title(m),m.id,false,m.id===selected)))
    }
    sync()
    formEl.onchange=e=>{if(e.target.type==='checkbox')sync()}
  }
  async function discover(p){
    const {ids}=await post({action:'llmProbe',id:p.id})
    if(p.id==='strata')notice('API доступен · Моделей '+ids.length)
    else{
      const data=ids.filter(id=>!rows.models.some(m=>m.provider===p.id&&m.remote_id===id))
      if(!data.length)notice('Новых моделей нет. Можно ввести ID вручную.')
      else{
        dialog('Модели · '+p.name,'<div class="sys-stack"><label>Выберите модель<select>'+data.map(s=>'<option>'+esc(s)+'</option>').join('')+'</select></label><div class="actions"><button type="button" class="primary">Продолжить</button></div></div>')
        modal.querySelector('.primary').onclick=()=>edit(p,null,modal.querySelector('select').value)
      }
    }
    await load()
  }
  async function click(action,id){
    if(action==='llmTab'){tab=id;return render()}
    if(action==='llmRefresh')return load()
    if(action==='llmNew')return settings()
    if(action==='llmSettings')return settings(provider(id))
    if(action==='llmAdd')return edit(provider(id))
    if(action==='llmEdit')return edit(provider(model(id).provider),model(id))
    if(action==='llmAccess')return grant(rows.users.find(u=>u.id===id))
    if(action==='llmDiscover'){
      try{return await discover(provider(id))}catch(e){await load();throw e}
    }
    if(action==='llmTest'){
      const m=model(id)
      confirmAction('Отправить пробный запрос?',title(m)+' получит только «Reply with OK.». Провайдер может списать плату за запрос.',async()=>{
        try{
          await post({action:'llmProbe',id:m.provider,model:id})
          close()
          notice('Модель ответила на пробный запрос')
        }finally{await load()}
      })
    }
  }
  return {load,click}
}
