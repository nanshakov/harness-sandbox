let account
async function post(path,payload){
  const res=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json',...(account?{Authorization:'Bearer '+account.csrf}:{})},body:JSON.stringify(payload)})
  const data=await res.json()
  if(res.status===401&&account)location.replace('/')
  if(!res.ok)throw Error(data.error)
  return data
}
async function signOut(){
  await post('/auth/logout',{})
  sessionStorage.clear()
  location.replace('/')
}
async function login(){
  const form=document.createElement('form')
  form.className='signin'
  document.body.classList.add('auth-page')
  document.body.append(form)
  const change=!!account?.mustChange
  form.innerHTML='<div class="brand"><div class="mark"><svg><use href="/icons.svg#layers"></use></svg></div><span>Harness <b>Sandbox</b></span></div>'+
    '<h1>'+(change?'Смените пароль':'Вход в проект')+'</h1><p class="hint">'+(change?'Администратор выдал временный пароль.':'Используйте данные, которые вам выдал администратор.')+'</p>'+
    (change?'':'<label>Никнейм<input autofocus name="login" required autocomplete="username" maxlength="40"></label>')+
    '<label>'+(change?'Текущий пароль':'Пароль')+'<input type="password" name="password" required autocomplete="current-password" maxlength="256"></label>'+
    (change?'<label>Новый пароль<input type="password" name="next" autocomplete="new-password" minlength="10" maxlength="256" required></label>':'')+
    '<p role="alert" hidden class="error"></p><button class="primary">'+(change?'Сохранить и войти заново':'Войти')+'</button>'
  const button=form.querySelector('button'),msg=form.querySelector('[role=alert]')
  form.onsubmit=async e=>{
    e.preventDefault()
    const input=Object.fromEntries(new FormData(form))
    try{
      button.disabled=true;msg.hidden=true
      if(change)await post('/auth/password',{currentPassword:input.password,password:input.next})
      else await post('/auth/login',input)
      location.replace('/')
    }catch(error){msg.textContent=error.message;msg.hidden=false;button.disabled=false}
  }
}
async function openChat(api){
  const {url,code}=await api('open')
  const form=document.createElement('form')
  form.action=url;form.method='POST';form.target='_blank';form.rel='noopener'
  const field=document.createElement('input')
  field.type='hidden';field.name='code';field.value=code
  form.append(field);document.body.append(form)
  form.submit();form.remove()
}
const response=await fetch('/auth/me')
if(response.ok)account=await response.json()
if(!account||account.mustChange)login()
else{
  globalThis.harnessAccount={...account,signOut,openChat,post}
  await import('/app.js')
}
