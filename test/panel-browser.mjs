// Optional Chrome test. Use a disposable panel. Decisions are intercepted before reaching Docker.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
const require=createRequire(import.meta.url)
const {chromium}=require(require.resolve('playwright-core',{paths:[import.meta.dirname,join(import.meta.dirname,'../.local/coverage-tools'),join(import.meta.dirname,'../.local')]}))
import assert from 'node:assert/strict'
import {startPanel} from '../panel/server.mjs'
const browser=await chromium.launch({channel:'chrome',headless:true})
const {server,url,token}=await startPanel(0)
const page=await browser.newPage()
const errors=[]
page.on('pageerror',err=>errors.push(err.message))
page.setDefaultTimeout(13000)
const request={box:'harness',action:'create',name:'viz',base:'python',purpose:'<u>Diagram</u>',packages:['graphviz']}
const id=crypto.randomUUID()
let submitted
try {
 if(process.env.NODE_V8_COVERAGE)await page.coverage.startJSCoverage()
 await page.addInitScript(key=>sessionStorage.setItem('panelKey',key),token)
 await page.route('**/api',route=>{
   const body=route.request().postDataJSON()
   if(body.action==='packageInfo')return route.fulfill({json:{box:'harness',online:true,packages:[],managers:[],requests:[{request,id}],pendingBoxes:['harness'],policy:{},profiles:[],builder:{}}})
   if(body.action==='packageDecide'){submitted=body;return route.fulfill({json:{id:'test'}})}
   if(body.action==='operation')return route.fulfill({json:{code:0,action:'packageDecide',output:'test'}})
   if(body.action==='overview')return route.fulfill({json:{engine:true,up:true,windows:true,model:'offline',poll:100,refresh:45,
      boxes:[{box:'node'}],rows:[],operations:[],projects:['default'],tests:[]}})
   if(body.action==='jobs')return route.fulfill({json:[]})
   return route.fulfill({status:400,json:{error:'Unexpected '+body.action}})
 })
 await page.goto(url)
 await page.locator('[data-val="programs"]').first().click()
 await page.locator('#program-content [data-do="program:tab"]').waitFor()
 await page.locator('[data-do="program:tab"][data-val="policy"]').click()
 assert.match(await page.locator('#program-policy').innerText(),/Создание окружений/)
 await page.locator('#program-content [data-do="program:tab"]').click()
 await page.locator('[data-do="program:decision"]').click()
 const dialog=page.locator('dialog[open]')
 const content=await dialog.innerText()
 for(const text of ['viz','python','graphviz','<u>Diagram</u>','пересоздан Harness'])assert(content.includes(text),text)
 assert.equal(await dialog.locator('u,#program-snapshot').count(),0)
 await page.setViewportSize({width:390,height:850})
 assert(await dialog.evaluate(el=>el.clientWidth>=el.scrollWidth-1))
 await page.locator('[data-do="program:submit"]').click()
 for(let n=0;n<50&&!submitted;n++)await page.waitForTimeout(100)
 assert.deepEqual(submitted.request,request)
 assert(submitted.approve&&submitted.confirm&&submitted.id===id&&!submitted.snapshot)
 assert.deepEqual(errors,[])
 if(process.env.NODE_V8_COVERAGE){
   // Merge Chrome's V8 ranges into the same report as the Node controller.
   const rows=await page.coverage.stopJSCoverage()
   const result=rows.filter(r=>r.url.startsWith(url)&&/^\/[a-z-]+\.js$/.test(new URL(r.url).pathname))
     .map(({url,functions,scriptId})=>({url:new URL('../panel'+new URL(url).pathname,import.meta.url).href,functions,scriptId}))
   assert(result.some(r=>r.url.endsWith('/packages-ui.js')))
   writeFileSync(join(process.env.NODE_V8_COVERAGE,'coverage-'+process.pid+'-'+Date.now()+'-1.json'),JSON.stringify({result}))
 }
 console.log('OK · real panel UI, mocked request, escaped fields, mobile, confirmation')
}finally{await browser.close();server.closeAllConnections();server.close()}
