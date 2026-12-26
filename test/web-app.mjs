// Real Node, Chromium and Harness on temporary volumes, without gateway or LLM.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { toolServices } from '../environments.mjs'
import { readLimits } from '../runtime/limits.mjs'
import { exchange } from '../spaces.mjs'

const project='hs-web-'+randomUUID()
const container=project+'-harness-1'
const limits=readLimits()
const graph=toolServices({node:{target:'node-worker'},browser:{target:'browser-worker'}},limits,{mode:'off',domains:[]})
for(const [service,config] of Object.entries(graph.services)){
  config.image=(process.env.TEST_IMAGE_PREFIX||'harness-sandbox-')+service
  config.pull_policy='never'
}
graph.services.harness.environment.DSH_TELEMETRY_DISABLED='1'
const compose=(...args)=>execFileSync('docker',['compose','-p',project,'-f','compose.yaml','-f','-',...args],{
  input:JSON.stringify(graph),windowsHide:true,stdio:['pipe','ignore','inherit'],cwd:new URL('../',import.meta.url),
})
function cli(key,args,fail=false){
  const r=spawnSync('docker',['exec',container,'envtool','--space',key,...args],{windowsHide:true,encoding:'utf8'})
  const msg=r.stderr||r.stdout
  assert.equal(r.status===0,!fail,msg)
  return JSON.parse(r.stdout||r.stderr)
}
const tool=(...args)=>cli('website',args)
const browser=(action,...args)=>tool('browser',action,'--',...args).stdout.trim()
const up=(...services)=>compose('up','--no-build','--no-deps','--wait','--wait-timeout',String(limits.composeSeconds),...services)
async function openPreview(id){
  const until=Date.now()+limits.browserSeconds*1000
  while(Date.now()<until){
    const row=tool('status',id)
    if(!['queued','running'].includes(row.state))throw Error(JSON.stringify(tool('logs',id)))
    if(spawnSync('docker',['exec',project+'-node-tools-1','test','-S','/links/preview/ws-website.sock'],{windowsHide:true}).status===0)break
    await sleep(limits.jobPollMs)
  }
  assert.match(browser('app','node'),/200 https:\/\/node\.preview\.invalid/)
}
try{
  up('node-tools','browser-tools')
  up('harness')
  for(const key of ['website','separate'])await exchange(container,{action:'create',key})
  assert.deepEqual(tool('boxes').find(b=>b.box==='browser').sources,['node'])
  assert.ok(tool('search','node','react').matches.some(item=>item.name==='web-init'))
  tool('node','web-init','--','dash')
  assert.match(cli('website',['node','web-init','--','dash'],true).stderr,/already exists/)
  cli('website',['node','web-init','--','../unsafe'],true)
  const check=tool('node','npm','--','--prefix','dash','run','check')
  assert.match(check.stdout,/2 passed/)
  console.log('OK · local dependencies, lint, formatting, Vitest, typecheck, Vite build')
  const job=tool('run','--background','node','npm','--','--prefix','dash','run','preview')
  try{
    await openPreview(job.id)
    browser('wait','text=352')
    assert.match(browser('snapshot'),/Заказы/)
    browser('click','text=Прошлая')
    browser('wait','text=273')
    const network=browser('network')
    assert.match(network,/200 GET script/)
    assert.match(network,/200 GET stylesheet/)
    assert.equal(network.match(/200 POST fetch/g)?.length,2)
    assert.doesNotMatch(browser('console'),/JS error/)
    assert.match(browser('text'),/273/)
    console.log('OK · real Chromium, React, JS, CSS and Fastify POST, week change 352 -> 273')
    const png=browser('screenshot')
    if(process.env.WEB_TEST_SCREENSHOT){
      const path='/home/node/workspace/spaces/website/'+png
      const binary=execFileSync('docker',['exec',container,'cat',path],{windowsHide:true,maxBuffer:limits.browserDownloadMiB*1048576})
      writeFileSync(process.env.WEB_TEST_SCREENSHOT,binary)
    }
    cli('separate',['browser','text'],true)
    for(const url of ['//example.org','https://example.org','/\\example.org']){
      cli('website',['browser','app','--','node',url],true)
    }
    cli('website',['browser','app','--','kali'],true)
    cli('separate',['browser','app','--','node'],true)
    console.log('OK · invalid origins, unknown workers and other workspace blocked')
  }finally{
    tool('cancel',job.id)
    browser('reset')
  }
  // Start another server after SIGKILL, without changing project source.
  const next=tool('run','--background','node','web-preview','--','dash/dist')
  try{
    await openPreview(next.id)
    browser('wait','text=Не удалось загрузить заказы')
    assert.match(browser('network'),/404 POST fetch/)
    console.log('OK · static dist server and stale socket recovery')
  }finally{tool('cancel',next.id)}
}finally{compose('down','--volumes')}
