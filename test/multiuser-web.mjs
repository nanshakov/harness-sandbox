import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {dir,config} from '../system/host.mjs'

const require=createRequire(import.meta.url)
const {chromium}=require(require.resolve('playwright-core',{paths:[import.meta.dirname,join(import.meta.dirname,'../.local')]}))
const {origin}=config()
assert.equal(new URL(origin).hostname,'127.0.0.1')
const credentials=readFileSync(join(dir,'test-users.txt'),'utf8').trim().split(/\r?\n/).map(x=>x.split(' '))
const browser=await chromium.launch({channel:'chrome',headless:true})
const errors=[]
async function open([login,password],admin){
  const context=await browser.newContext()
  context.setDefaultTimeout(20000)
  const page=await context.newPage()
  page.on('pageerror',err=>errors.push(err.message))
  await page.goto(origin)
  await page.locator('[name=login]').fill(login)
  await page.locator('[name=password]').fill(password)
  await page.locator('.signin button').click()
  await page.locator('#top [data-do=visit]').waitFor()
  assert.equal(await page.locator('nav [data-val=users]').count(),admin?1:0)
  if(admin){
    for(const tab of ['users','images','library','projects']){
      await page.locator('nav [data-val='+tab+']').click()
      await page.locator('#page .admin-list').waitFor()
    }
  }
  let connected,closed=false
  const stream=new Promise(resolve=>{
    context.on('page',p=>p.on('websocket',s=>{
      if(!s.url().includes('remote.mux'))return
      s.on('close',()=>{closed=true})
      s.on('framereceived',()=>resolve(true))
    }))
  })
  const popup=context.waitForEvent('page')
  await page.locator('#top [data-do=visit]').click()
  const chat=await popup
  await chat.waitForLoadState()
  assert.equal(await chat.title(),'DeepSeek Harness')
  assert.equal(new URL(chat.url()).search,'')
  connected=await Promise.race([stream,chat.waitForTimeout(10000).then(()=>false)])
  assert.ok(connected,'Expected a working DSH WebSocket')
  return {page,chat,closed:()=>closed}
}
try{
  const [a,b]=await Promise.all(credentials.map((row,i)=>open(row,i===0)))
  assert.notEqual(new URL(a.chat.url()).hostname,new URL(b.chat.url()).hostname)
  const logout=async p=>{
    await p.locator('[data-do="sys:logout"]').click()
    await p.locator('form.signin').waitFor()
  }
  await logout(b.page)
  await a.page.waitForTimeout(600)
  assert.ok(b.closed())
  assert.equal((await b.chat.reload()).status(),401)
  assert.equal((await a.chat.reload()).status(),200)
  await logout(a.page)
  assert.deepEqual(errors,[])
  console.log('OK · two Chrome profiles, admin navigation, WebSocket frames, logout isolation')
}finally{await browser.close()}
