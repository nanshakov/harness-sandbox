// Feed this script to Node inside an isolated test Harness with a disposable
// workspace. The fake provider is loopback-only. No model or gateway is used.
import { createServer } from 'node:http'
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

assert.equal(process.env.SANDBOX_PLUGIN_TEST,'isolated','Use only a disposable test stack')
const strict=process.env.HARNESS_WORKER_ROUTING==='strict'
if(strict){
  const out=spawnSync('/bin/sh',['-ec','printf "#!/bin/sh\\nexit 0\\n" > tools/python/probe; chmod +x tools/python/probe; exec tools/python/probe'])
  assert.equal(out.status,126,String(out.stderr))
  assert.match(String(out.stderr),/Permission denied/)
}
const dir = mkdtempSync('/tmp/plugin-check-')
const bin = '/opt/harness/node_modules/@deepseek-ai/dsh/lib/bin.js'
const patch = JSON.parse(readFileSync('/tmp/strata.yml','utf8'))
const model = patch.find(x=>x.id==='llm-pi-ai').config.providers.strata
const methods = ['environment_list','environment_search','environment_files','environment_exec','environment_jobs','environment_logs',
  'environment_create','environment_install','environment_packages','environment_download','environment_build','environment_remove','environment_refresh']
let namedRequest=false
let stage=0, jobId, failure, mode='baseline', seen=false, afterCheckpoint=false
const calls=[
  ['environment_list',{},/"kali"/],
  ['environment_search',{box:'excel',query:'excel-office'},/excel-office/],
  ['environment_packages',{box:'excel',manager:'pip',packages:['openpyxl']},/openpyxl/i],
  ['environment_refresh',{box:'node'},/"ok":\s*true/],
  ['environment_create',{name:'viz',base:'python',purpose:'Render a diagram',packages:['graphviz']},/pending/],
  ['environment_install',{box:'node',manager:'apt',packages:['tree']},/pending/],
  ['environment_exec',{box:'excel',command:'python',args:['-c','import openpyxl; print("Excel-ready")']},/Excel-ready/],
  ['environment_search',{box:'kali',query:'pdfinfo'},/pdfinfo/],
  ['environment_files',{box:'kali'},/pathOnWorker/],
  ['environment_exec',{box:'kali',command:'pwd'},/\/work/],
  ['environment_exec',{box:'node',command:'printf',args:['%s',"O'Reilly $(printf unsafe)"]},/O'Reilly \$\(printf unsafe\)/],
  ['environment_exec',{box:'python',command:'python',args:['-c','print(23*4)'],background:true},/"id"/],
  ['environment_jobs',{action:'wait'},/"success"/],
  ['environment_logs',{},/"stdout":\s*"92/],
  ['environment_exec',{box:'browser',command:'reset'},/"box":\s*"browser"/],
  ...(strict?[
    ['bash',{command:'cd /tmp && python3 --version'},/environment_exec.*box="python"/],
    ['bash',{command:'npm --version'},/environment_exec.*box="node"/],
    ['bash',{command:'export PATH=/home/node/workspace/tools/kali/bin:$PATH; echo unexpected'},/Worker routing.*box="kali"/],
    ['bash',{command:'pdfinfo -v'},/environment_exec.*kali, excel/],
    ['bash',{command:'cat tools/python/probe'},/exit 0/],
    ['environment_exec',{box:'node',command:'printf',args:['%s','data\npython3 -V\nDATA_OK']},/DATA_OK/],
    ['environment_exec',{box:'python',command:'sh',args:['-c','./probe && echo WORKER_OK']},/WORKER_OK/],
  ]:[['bash',{command:'python3 --version'},/Python 3/]]),
]
const server=createServer(async(req,res)=>{
  try {
    let raw=''
    for await(const chunk of req)raw+=chunk
    const {messages,tools}=JSON.parse(raw)
    const compact=JSON.stringify(messages.at(-1)).includes('CONTEXT CHECKPOINT COMPACTION')
    const continued=mode==='resume' && !compact && stage>calls.length
    const sys=messages.filter(m=>['system','developer'].includes(m.role) ||
      (mode==='resume' && typeof m.content==='string' && m.content.startsWith('<system-reminder>'))).map(m=>JSON.stringify(m.content)).join(' ')
    const names=tools?.map(t=>t.function.name)||[]
    if(!names.length && !compact){
      res.writeHead(200,{'content-type':'application/json'})
      return res.end(JSON.stringify({choices:[{index:0,message:{role:'assistant',content:'Probe'},finish_reason:'stop'}]}))
    }
    if(mode==='resume'&&!compact){
      const encoded=req.headers['x-sandbox-sampling']
      assert.ok(encoded,'Missing sampling profile')
      assert.equal(JSON.parse(Buffer.from(encoded,'base64url')).temperature,0.25)
    }else if(mode==='fresh')assert.ok(!req.headers['x-sandbox-sampling'])
    seen=true
    if(compact){
      assert.ok(JSON.stringify(messages).includes('When compacting'))
    }else if(continued){
      assert.ok(JSON.stringify(messages).includes('Continue after test checkpoint'))
      assert.ok(JSON.stringify(messages).includes('Synthetic checkpoint'))
      assert.ok(JSON.stringify(messages).includes('Worker routing is strict'))
      assert.ok(names.includes('environment_exec'))
      afterCheckpoint=true
      console.log('OK · routing context present after DSH compaction')
    }else if(mode==='baseline')assert.ok(!names.includes('environment_exec'))
    else if(mode==='fresh'||stage===0){
      console.log('Request ·',mode,'· worker methods',names.filter(n=>n.startsWith('environment_')).join(','),'· prompt',sys.includes('envtool boxes'))
      if(mode==='fresh')assert.ok(JSON.stringify(messages).includes('table-report'),'Named skill absent from fresh context')
      for(const method of methods)assert.ok(names.includes(method),method)
      assert.ok(sys.includes('envtool boxes') && sys.includes('kali') && sys.includes('environment_exec'))
      assert.equal(sys.includes('When compacting'),strict)
      assert.equal(JSON.stringify(messages).includes('Worker routing is strict'),strict)
    } else {
      const result=messages.filter(m=>m.role==='tool').at(-1)?.content || ''
      const text=typeof result==='string'?result:result.map(x=>x.text).join(' ')
      const [method,,expected]=calls[stage-1]
      console.log('Result ·',method,text.replace(/\s+/g,' ').slice(0,125))
      assert.match(text,expected)
      if(calls[stage-1][1].background)jobId=text.match(/"id":\s*"([a-f0-9-]+)"/)?.[1]
    }
    let next=mode==='resume'&&!compact&&!continued?calls[stage++]:null
    if(mode==='fresh'){
      if(!namedRequest){
        namedRequest=true
        next=['environment_exec',{box:'node',command:'pwd'}]
      }else{
        const reply=JSON.stringify(messages.filter(m=>m.role==='tool').at(-1)?.content)
        assert.ok(reply?.includes('/work/spaces/report'),reply?.slice(-490))
        console.log('OK · native workspace-write chat, skill toggle, handoff and worker cwd')
      }
    }
    const call=next&&{index:0,id:'call_'+stage,type:'function',function:{name:next[0],arguments:JSON.stringify({...next[1],...(['environment_jobs','environment_logs'].includes(next[0])?{id:jobId}:{})})}}
    const data=(delta,finish_reason=null)=>'data: '+JSON.stringify({id:'chatcmpl-probe',object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:'probe',choices:[{index:0,delta,finish_reason}]})+'\n\n'
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.end(data({role:'assistant',...(call?{tool_calls:[call]}:{content:compact?'Synthetic checkpoint':'DONE'})})+data({},call?'tool_calls':'stop')+'data: [DONE]\n\n')
  }catch(e){
    failure=e
    res.writeHead(400,{'content-type':'application/json'})
    res.end(JSON.stringify({error:{message:'Unexpected test request'}}))
  }
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
model.baseURL='http://127.0.0.1:'+server.address().port+'/v1'
// Mount the same standard preset as the web UI. The first boot seeds an old
// chat, the second resumes it with the adapter. Both use a throwaway DSH_HOME.
async function probe(ctx) {
  const load = pkg => import('/opt/harness/node_modules/@deepseek-ai/dsh-'+pkg+'/lib/index.js')
  const {createUserMessage} = await load('llm')
  const {setApprovalPolicy} = await load('user-approval')
  const sessionId=process.env.PROBE_SESSION
  const options={setup:async c=>{await ctx.agentPresets.mount(c,'standard')},agentOptions:ctx.agentDefaultModel.currentSelection()}
  const {agent} = process.env.PROBE_RESUME==='1'
    ? await ctx.agents.resume({...options,resumeSessionId:sessionId})
    : await ctx.agents.create({...options,sessionId,meta:{cwd:process.env.PROBE_NAMED==='1'?'/home/node/workspace/spaces/report':process.cwd(),agentPreset:'standard'}})
  if(process.env.PROBE_NAMED==='1'){
    const command=async line=>{
      const r=await ctx.commands.execute(agent,line,[],new AbortController().signal)
      if(r?.result.kind!=='success')throw Error(r?.result.text||line)
    }
    await command('/handoff Check totals')
    await command('/sandbox skill table-report on')
    const get=()=>ctx.skills.get('table-report',{scope:agent})
    if(!(await get())?.content)throw Error('Missing scoped skill')
    await command('/sandbox skill table-report off')
    if(await get())throw Error('Skill still visible')
    await command('/sandbox skill table-report on')
  }
  if(process.env.PROBE_RESUME==='1'){
    const result=await ctx.commands.execute(agent,'/sandbox profile code',[],new AbortController().signal)
    if(result?.result.kind!=='success')throw Error(result?.result.text||'No /sandbox command')
  }
  ctx.permissionPresets.set(agent.session,process.env.PROBE_NAMED==='1'?'workspace-write':'danger-full-access')
  setApprovalPolicy(agent.session,'never')
  agent.followup(createUserMessage({content:[{type:'text',text:'Integration test'}],source:{kind:'user'}}))
  await agent.whenIdle()
  if(process.env.HARNESS_WORKER_ROUTING==='strict' && process.env.PROBE_RESUME==='1'){
    const result=await ctx.commands.execute(agent,'/compact',[],new AbortController().signal)
    if(result?.result.kind!=='success')throw Error(result?.result.text||'No /compact command')
    agent.followup(createUserMessage({content:[{type:'text',text:'Continue after test checkpoint'}],source:{kind:'user'}}))
    await agent.whenIdle()
  }
  await agent.session.flush?.()
  process.exit(0)
}
const overlay=dir+'/probe.yml', sessionId='session-'+randomUUID()
const driver=dir+'/driver.mjs'
writeFileSync(driver,`export const name='probe',inject=['agents','agentPresets','agentDefaultModel','permissionPresets','commands','skills']
export function apply(ctx){setTimeout(()=>(${probe.toString()})(ctx).catch(e=>{console.error(e); process.exit(1)}),1000)}`)
for(mode of ['baseline','resume','fresh']){
  if(mode==='fresh'){
    const data=JSON.parse(readFileSync('/home/node/.dsh/sandbox/settings.json','utf8'))
    const {mkdirSync}=await import('node:fs')
    mkdirSync(dir+'/sandbox',{recursive:true})
    writeFileSync(dir+'/sandbox/settings.json',JSON.stringify({rules:{},catalog:data.catalog}))
  }
  seen=false
  const config=mode==='baseline'?patch.filter(x=>!x.insert):patch
  writeFileSync(overlay,JSON.stringify([...config,{insert:[{id:'probe',name:driver}]}]))
  const child=spawn(process.execPath,[bin,'web','--patch',overlay,'--host','127.0.0.1','--port','3081','--no-open'],{
    stdio:['ignore','pipe','pipe'],timeout:30000,env:{...process.env,DSH_HOME:dir,DSH_TELEMETRY_DISABLED:'1',BOX_MODEL_KEY:'dummy',
      PROBE_NAMED:mode==='fresh'?'1':'0',PROBE_SESSION:mode==='fresh'?'session-'+randomUUID():sessionId,PROBE_RESUME:mode==='resume'?'1':'0'},
  })
  let stderr=''
  child.stderr.on('data',s=>stderr+=s)
  child.stdout.resume()
  const [code]=await once(child,'close')
  if(code!==0)console.log(stderr.replace(/token=\S+/g,'[hidden]').slice(-1200))
  if(failure)throw failure
  assert.equal(code,0)
  assert.ok(seen)
}
server.close()
assert.equal(stage,calls.length+1)
assert.equal(afterCheckpoint,strict)
console.log('OK · real DSH standard profile with a loopback test provider')
