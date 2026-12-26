// A view owns its project and path. Late responses must never redraw a
// different directory or redirect an in-flight upload to another project.
export function filePanel(root,state,ui){
  const {token,esc,ico,bytes,label,date,dialog,modal,close,notice,error,hint,blank,isDialog}=ui
  const {project}=state
  const boxes=['harness',...state.boxes.map(b=>b.box)]
  const title=b=>b==='harness'?'Harness':label(b)
  const button=(text,action,icon='',cls='',value='')=>ui.btn(text,action,icon,cls,value).replace('data-do=','data-fm=')
  const icon=(text,action,image,value='')=>ui.ib(text,action,image,value).replace('data-do=','data-fm=')
  let box=ui.start?.box||'harness',parts=ui.start?.parts||['workspace'],page=0,list,version=0
  const path=()=>[box==='harness'?'/home/node':'/work',...parts].join('/')
  const destination=name=>({project,box,parts:name===undefined?parts:[...parts,name],revision:list?.revision})
  const request=async(action,data)=>{
    const res=await fetch('/files',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({action,...data})})
    const result=await res.json()
    if(!res.ok)throw Error(result.error||'Ошибка доступа к файлам')
    return result
  }
  root.innerHTML='<div class="fm-boxes" role="group" aria-label="Хранилище">'+
    boxes.map(b=>button(title(b),'box',b==='harness'?'bot':['node','kali','python','browser'].includes(b)?'brand-'+b:'box','',b)).join('')+
    '</div><div class="card fm-card"><div class="fm-head"><div class="row"><div id="crumbs" class="grow"></div>'+
    icon('Скопировать путь','copy','clipboard-copy')+icon('Обновить папку','refresh','refresh-cw')+'</div>'+
    '<div class="row fm-bar"><div class="fm-search">'+ico('search')+'<input type="search" maxlength="255" placeholder="Поиск в папке" aria-label="Поиск в папке"></div>'+
    '<label><input type="checkbox">Скрытые</label>'+button('Новая папка','mkdir','plus')+
    button('Загрузить файлы','upload','folder-input','primary')+'<input hidden type="file" multiple></div></div>'+
    '<div id="entries"></div><div class="fm-foot row"></div></div>'+
    hint('Перетащите файлы в эту область или выберите их на компьютере. Для папок tools/ выберите нужное окружение выше. Подключения host/ доступны на самом компьютере.')
  const $=s=>root.querySelector(s)
  const card=$('.fm-card'),entries=$('#entries'),foot=$('.fm-foot'),search=$('[type=search]'),hidden=$('[type=checkbox]'),input=$('[type=file]')
  function row(item,i){
    const {name,kind,size,modified}=item
    const dir=kind==='dir',file=kind==='file'
    return '<div class="fm-row '+kind+'">'+(dir||file?
      button(name,dir?'open':'preview',dir?'folder':'file-text','fm-name',i):
      '<span class="fm-name">'+ico('shield-check')+esc(name)+'</span>')+
      '<span class="fm-size">'+(dir?'Папка':file?esc(bytes(size)):'Ссылка / спецфайл')+'</span>'+
      '<span class="fm-date">'+esc(date(modified))+'</span><div class="fm-controls">'+
      (file?icon('Скачать '+name,'download','download',i):dir?icon('Открыть '+name,'open','chevron-right',i):'')+'</div></div>'
  }
  let debounce
  async function load(){
    clearTimeout(debounce)
    const n=++version
    list=null
    for(const b of root.querySelectorAll('[data-fm=box]')) b.setAttribute('aria-pressed',String(b.dataset.val===box))
    $('#crumbs').innerHTML=[box==='harness'?'/home/node':'/work',...parts].map((s,i)=>
      (i?ico('chevron-right'):'')+button(s,'level',i?'':'hard-drive','plain',i)).join('')
    entries.innerHTML=blank('Читаю папку…')
    foot.innerHTML=''
    for(const b of root.querySelectorAll('[data-fm=mkdir],[data-fm=upload]')) b.disabled=true
    try{
      const data=await request('list',{...destination(),page,filter:search.value,hidden:hidden.checked})
      if(!root.isConnected||n!==version)return
      if(page && page*data.rows>=data.total){page=0;return load()}
      list=data
      for(const b of root.querySelectorAll('[data-fm=mkdir],[data-fm=upload]')) b.disabled=false
      entries.innerHTML=data.total?'<div class="fm-row fm-heading"><span>Имя</span><span>Размер</span><span class="fm-date">Изменён</span><span></span></div>'+
        data.entries.map(row).join(''):blank(search.value?'По этому запросу ничего нет.':'Нет видимых файлов. Можно загрузить файлы или создать папку.')
      const pages=Math.ceil(data.total/data.rows)
      foot.innerHTML='<span class="muted grow">Объектов · '+data.total+'</span>'+
        (pages>1?(page?icon('Назад','prev','arrow-left'):'')+'<span>'+(page+1)+' / '+pages+'</span>'+
        (page+1<pages?icon('Далее','next','arrow-right'):''):'')
    }catch(e){
      if(n!==version)return
      entries.innerHTML='<div class="fm-error"><p>'+esc(e.message)+'</p>'+
        hint('Проверьте Docker и наличие тома проекта. Если проект ещё не запускали, сначала создайте его через «Запустить».')+
        button('Повторить','refresh','refresh-cw')+'</div>'
    }
  }
  function navigate(next){
    parts=next
    search.value=''
    page=0
    return load()
  }
  async function download(data){
    const ticket=await request('ticket',data)
    const a=document.createElement('a')
    a.href=ticket.url
    a.download=data.parts.at(-1)
    document.body.append(a)
    a.click()
    a.remove()
  }
  async function preview(item){
    const data=destination(item.name)
    const seq=dialog(item.name,'<div class="row field"><code class="grow">'+esc(path()+'/'+item.name)+'</code>'+
      button('Скачать · '+bytes(item.size),'save','download','primary')+'</div><div id="fm-preview">'+blank('Открываю…')+'</div>',true)
    modal.querySelector('[data-fm=save]').onclick=()=>download(data).catch(error)
    const content=modal.querySelector('#fm-preview')
    try{
      const result=await request('preview',data)
      if(!isDialog(seq))return
      content.innerHTML=result.binary?hint('Предпросмотр доступен для текста UTF-8. Скачайте файл, чтобы открыть его на компьютере.'):
        (result.truncated?hint('Показано начало файла. Для полного просмотра скачайте файл.'):'')+
        (result.text?'<pre>'+esc(result.text)+'</pre>':hint('Пустой файл'))
    }catch(e){if(isDialog(seq)){content.replaceChildren();error(e)}}
  }
  function newFolder(){
    clearTimeout(debounce)
    const seq=dialog('Новая папка',hint(path())+'<input id="fm-name" aria-label="Имя папки" placeholder="Имя папки">'+
      '<div class="actions">'+button('Создать','create','plus','primary')+'</div>')
    const field=modal.querySelector('input'),submit=modal.querySelector('[data-fm=create]')
    field.focus()
    field.onkeydown=e=>{if(e.key==='Enter')submit.click()}
    submit.onclick=async()=>{
      submit.disabled=true
      try{
        await request('mkdir',destination(field.value))
        if(isDialog(seq))close()
        navigate(parts)
      }catch(e){submit.disabled=false;if(isDialog(seq))error(e)}
    }
  }
  function upload(files){
    if(!files.length||!list)return
    clearTimeout(debounce)
    const limit=list.maxMiB
    const seq=dialog('Загрузка файлов',hint(title(box)+' · '+path())+
      '<div class="fm-queue">'+files.map(f=>'<label><input aria-label="Имя файла" value="'+esc(f.name)+'"><span>'+esc(bytes(f.size))+'</span></label>').join('')+
      '</div>'+hint('Можно изменить имена перед отправкой. Существующие файлы сохранятся. До '+limit+' МиБ на файл.')+
      '<progress hidden></progress><div class="actions"><span class="grow muted" id="fm-state"></span>'+
      '<button type="button" id="fm-stop" hidden>Прервать</button>'+button('Загрузить','submit','folder-input','primary')+'</div>')
    const fields=[...modal.querySelectorAll('.fm-queue input')],submit=modal.querySelector('[data-fm=submit]')
    const status=modal.querySelector('#fm-state'),progress=modal.querySelector('progress')
    const dismiss=modal.querySelector('[data-do=close]'),stop=modal.querySelector('#fm-stop')
    let sent=0
    modal.addEventListener('close',()=>{if(sent && root.isConnected)navigate(parts)},{once:true})
    submit.onclick=async()=>{
      submit.disabled=dismiss.disabled=true
      modal.addEventListener('cancel',prevent,true)
      modal.querySelector('#msg').hidden=true
      fields.forEach(field=>field.disabled=true)
      try{
        for(;sent<files.length;sent++){
          const f=files[sent],name=fields[sent].value
          status.textContent='Файл '+(sent+1)+' из '+files.length
          if(!name||/[\/\\]/.test(name))throw Error('Проверьте имя файла')
          if(f.size>limit*1024*1024)throw Error(name+' превышает лимит '+limit+' МиБ')
          progress.hidden=false
          progress.value=0
          await new Promise((ok,fail)=>{
            const xhr=new XMLHttpRequest()
            stop.hidden=false
            stop.onclick=()=>xhr.abort()
            xhr.open('POST','/upload')
            xhr.setRequestHeader('Authorization','Bearer '+token)
            xhr.setRequestHeader('Content-Type','application/octet-stream')
            xhr.setRequestHeader('X-Destination',encodeURIComponent(JSON.stringify(destination(name))))
            xhr.responseType='json'
            xhr.upload.onprogress=e=>{if(e.lengthComputable&&e.total)progress.value=e.loaded/e.total}
            xhr.onabort=()=>fail(Error('Передача прервана. Уже загруженные файлы сохранены.'))
            xhr.onload=()=>xhr.status===200&&xhr.response?.ok?ok():fail(Error(xhr.response?.error||'Ошибка загрузки'))
            xhr.onerror=()=>fail(Error('Не удалось передать файл'))
            xhr.send(f)
          })
          fields[sent].parentElement.classList.add('fm-sent')
        }
        close()
        notice('Загружено файлов · '+sent)
      }catch(e){
        if(!isDialog(seq))return
        error(e)
        fields.forEach((f,i)=>f.disabled=i<sent)
        submit.disabled=false
        submit.textContent='Продолжить'
        progress.hidden=true
      }finally{
        stop.hidden=true
        dismiss.disabled=false
        modal.removeEventListener('cancel',prevent,true)
      }
    }
    function prevent(e){e.preventDefault();e.stopImmediatePropagation()}
  }
  async function click(action,value){
    switch(action){
      case 'box':box=value;return navigate(box==='harness'?['workspace']:[])
      case 'level':return navigate(parts.slice(0,Number(value)))
      case 'open':return navigate([...parts,list.entries[value].name])
      case 'refresh':return load()
      case 'next':page++;return load()
      case 'prev':page--;return load()
      case 'preview':return preview(list.entries[value])
      case 'copy':await navigator.clipboard.writeText(path());return notice('Путь скопирован')
      case 'download':return download(destination(list.entries[value].name))
      case 'upload':return input.click()
      case 'mkdir':return newFolder()
    }
  }
  root.onclick=e=>{
    const b=e.target.closest('[data-fm]')
    if(b&&!b.disabled)click(b.dataset.fm,b.dataset.val).catch(error)
  }
  search.oninput=()=>{clearTimeout(debounce);page=0;debounce=setTimeout(()=>{if(root.isConnected)load()},350)}
  search.onkeydown=e=>{if(e.key==='Enter')load()}
  hidden.onchange=()=>{page=0;load()}
  input.onchange=()=>{upload([...input.files]);input.value=''}
  card.ondragover=e=>{e.preventDefault();if(list)card.classList.add('fm-drop')}
  card.ondragleave=e=>{if(!card.contains(e.relatedTarget))card.classList.remove('fm-drop')}
  card.ondrop=e=>{
    e.preventDefault()
    card.classList.remove('fm-drop')
    if(!list)return notice('Дождитесь открытия папки')
    if([...e.dataTransfer.items].some(i=>i.webkitGetAsEntry?.()?.isDirectory))return notice('Для папок используйте разовый импорт')
    upload([...e.dataTransfer.files])
  }
  load()
}
