// Feed this script to Node inside an isolated test Harness with a disposable
// workspace. The fake provider is loopback-only. No model or gateway is used.
import { createServer } from 'node:http'
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

assert.equal(process.env.SANDBOX_PLUGIN_TEST,'isolated','Use only a disposable test stack')
const dir = mkdtempSync('/tmp/plugin-check-')
const bin = '/opt/harness/node_modules/@deepseek-ai/dsh/lib/bin.js'
const patch = JSON.parse(readFileSync('/tmp/strata.yml','utf8'))
const model = patch.find(x=>x.id==='llm-pi-ai').config.providers.strata
const methods = ['environment_list','environment_search','environment_files','environment_exec','environment_jobs','environment_logs']
let stage=0, jobId, failure, mode='baseline', seen=false
const calls=[
  ['environment_list',{},/"kali"/],
  ['environment_search',{box:'kali',query:'pdfinfo'},/pdfinfo/],
  ['environment_files',{box:'kali'},/pathOnWorker/],
  ['environment_exec',{box:'kali',command:'pwd'},/\/work/],
  ['environment_exec',{box:'node',command:'printf',args:['%s',"O'Reilly $(printf unsafe)"]},/O'Reilly \$\(printf unsafe\)/],
  ['environment_exec',{box:'python',command:'python',args:['-c','print(23*4)'],background:true},/"id"/],
  ['environment_jobs',{action:'wait'},/"success"/],
  ['environment_logs',{},/"stdout":\s*"92/],
  ['environment_exec',{box:'browser',command:'reset'},/"box":\s*"browser"/],
]
const server=createServer(async(req,res)=>{
  try {
    let raw=''
    for await(const chunk of req)raw+=chunk
    const {messages,tools}=JSON.parse(raw)
    const sys=messages.filter(m=>['system','developer'].includes(m.role) ||
      (mode==='resume' && typeof m.content==='string' && m.content.startsWith('<system-reminder>'))).map(m=>JSON.stringify(m.content)).join(' ')
    const names=tools?.map(t=>t.function.name)||[]
    if(!names.length){
      res.writeHead(200,{'content-type':'application/json'})
      return res.end(JSON.stringify({choices:[{index:0,message:{role:'assistant',content:'Probe'},finish_reason:'stop'}]}))
    }
    seen=true
    if(mode==='baseline')assert.ok(!names.includes('environment_exec'))
    else if(mode==='fresh'||stage===0){
      console.log('Request ·',mode,'· worker methods',names.filter(n=>n.startsWith('environment_')).join(','),'· prompt',sys.includes('envtool boxes'))
      for(const method of methods)assert.ok(names.includes(method),method)
      assert.ok(sys.includes('envtool boxes') && sys.includes('kali') && sys.includes('environment_exec'))
    } else {
      const result=messages.filter(m=>m.role==='tool').at(-1)?.content || ''
      const text=typeof result==='string'?result:result.map(x=>x.text).join(' ')
      const [method,,expected]=calls[stage-1]
      console.log('Result ·',method,text.replace(/\s+/g,' ').slice(0,125))
      assert.match(text,expected)
      if(stage===6)jobId=text.match(/"id":\s*"([a-f0-9-]+)"/)?.[1]
    }
    const next=mode==='resume'?calls[stage++]:null
    const call=next&&{index:0,id:'call_'+stage,type:'function',function:{name:next[0],arguments:JSON.stringify({...next[1],...(['environment_jobs','environment_logs'].includes(next[0])?{id:jobId}:{})})}}
    const data=(delta,finish_reason=null)=>'data: '+JSON.stringify({id:'chatcmpl-probe',object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:'probe',choices:[{index:0,delta,finish_reason}]})+'\n\n'
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.end(data({role:'assistant',...(call?{tool_calls:[call]}:{content:'DONE'})})+data({},call?'tool_calls':'stop')+'data: [DONE]\n\n')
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
    : await ctx.agents.create({...options,sessionId,meta:{cwd:process.cwd(),agentPreset:'standard'}})
  ctx.permissionPresets.set(agent.session,'danger-full-access')
  setApprovalPolicy(agent.session,'never')
  agent.followup(createUserMessage({content:[{type:'text',text:'Integration test'}],source:{kind:'user'}}))
  await agent.whenIdle()
  await agent.session.flush?.()
  process.exit(0)
}
const overlay=dir+'/probe.yml', sessionId='session-'+randomUUID()
const driver=dir+'/driver.mjs'
writeFileSync(driver,`export const name='probe',inject=['agents','agentPresets','agentDefaultModel','permissionPresets']
export function apply(ctx){setTimeout(()=>(${probe.toString()})(ctx).catch(e=>{console.error(e); process.exit(1)}),1000)}`)
for(mode of ['baseline','resume','fresh']){
  seen=false
  const config=mode==='baseline'?patch.filter(x=>!x.insert):patch
  writeFileSync(overlay,JSON.stringify([...config,{insert:[{id:'probe',name:driver}]}]))
  const child=spawn(process.execPath,[bin,'web','--patch',overlay,'--host','127.0.0.1','--port','3081','--no-open'],{
    stdio:['ignore','pipe','pipe'],timeout:30000,env:{...process.env,DSH_HOME:dir,DSH_TELEMETRY_DISABLED:'1',BOX_MODEL_KEY:'dummy',
      PROBE_SESSION:mode==='fresh'?'session-'+randomUUID():sessionId,PROBE_RESUME:mode==='resume'?'1':'0'},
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
console.log('OK · real DSH standard profile with a loopback test provider')
