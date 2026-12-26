// DeepSeek Harness adapter. The wire protocol, workers and execution history
// belong to envtool. Other frontends can use its CLI without loading Cordis.
import { creationBases } from './packages.mjs'
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import { boxes, seconds, validArgs } from './rpc.mjs'
import { spaceOf,validSession } from './space-paths.mjs'
import { jobId } from './cleanup.mjs'
import { registerRouting, workerDispatch } from './worker-routing.mjs'

const require = createRequire('/opt/harness/package.json')
const { defineTool, ToolArgsError } = await import(require.resolve('@deepseek-ai/dsh-tools'))
export const name = 'harness-environments'
export const inject = ['systemPrompt', 'tools']

const string = {type:'string'}
const optionalBox = {...string, ...(boxes.length ? {enum:boxes} : {}), description:'Worker name from environment_list.'}
const box = {...optionalBox, required:true}
const id = {...string, description:'envtool UUID, not a local Bash job ID.'}
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"
function check(ok, message) {
  if (!ok) throw new ToolArgsError([message])
}
const destination = {...string, required:true, enum:['harness',...boxes],description:'Target container. Browser does not support packages.'}
const manager = {...string,enum:['pip','npm','cargo','go','apt']}
const packages = {type:'array',items:string,description:'Package names, optionally pinned on install.'}
const program = (description,parameters,action) => ({description,parameters,argv:({update,...args})=>
  ['--package',JSON.stringify({...args,action:update?'update':action})]})
const definitions = {
  environment_create: {
    description:'Request a new isolated worker for this project. Built-in base, optional Debian packages. Always pending owner approval. Report ID and end this turn. Harness restarts on approval.',
    parameters:{name:{...string,required:true,description:'New lowercase worker ID, e.g. viz'},
      base:{...string,required:true,enum:creationBases},purpose:{...string,required:true,description:'Short reason for a separate worker'},
      packages:{type:'array',items:string,description:'Optional Debian APT package names only'}},
    argv:args=>['--package',JSON.stringify({...args,action:'create',box:'harness'})],
  },
  environment_install:program('Install trusted packages in one environment. apt requires host approval. A pending ID is not a successful install.',
    {box:destination,manager:{...manager,required:true},packages:{...packages,required:true},update:{type:'boolean'}},'install'),
  environment_packages:program('Inspect packages by box, manager and optional exact names, or check an approval by requestId.',
    {box:{...string,enum:destination.enum},manager,packages,requestId:string},'list'),
  environment_download:program('Download a trusted HTTPS file via the configured proxy. Executables are published in packages/bin.',
    {box:destination,url:{...string,required:true},filename:string,executable:{type:'boolean'}},'download'),
  environment_build:program('Build trusted workspace source and publish a command. Use a relative directory and output name.',
    {box:destination,source:{...string,required:true},system:{...string,required:true,enum:['make','cmake','go','cargo']},name:{...string,required:true}},'build'),
  environment_remove:program('Request removal of managed programs only. Owner approval required.',
    {box:destination,manager,packages:{...packages,required:true}},'remove'),
  environment_refresh:program('Refresh one package inventory and command catalog.',{box:destination},'refresh'),
  environment_list: {
    description:'Discover connected containers, their command counts and shared workspace paths. Use this before assuming a utility is missing.',
    parameters:{}, argv:()=>['boxes'],
  },
  environment_search: {
    description:'Search the live software catalogs of all containers or one box. Does not install or run the commands.',
    parameters:{query:{...string,required:true},box:optionalBox},
    argv:({query,box})=>['search',...(box?[box]:[]),query],
  },
  environment_files: {
    description:'List a shared directory and its corresponding /work path. This is data storage, not a container root or a software catalog.',
    parameters:{box,path:{...string,description:'Subdirectory relative to this workspace worker directory, default ".".'},offset:{type:'integer'}},
    argv:({box,path='.',offset=0})=>['--files',box,path,String(offset)],
  },
  environment_exec: {
    description:'Run one command in the selected container via Unix socket, working directory /work or /work/spaces/KEY from environment_list. Use this for worker tasks, not local Bash. Pass arguments separately. Check box and exitCode; background returns an envtool job ID.',
    parameters:{box, command:{...string,required:true,description:'One installed executable or browser action, without arguments.'},
      args:{type:'array',items:string,description:'Literal argv without the envtool separator. No shell expansion.'},
      file:{...string,description:'Optional Harness workspace file for temporary transfer. Its path replaces a standalone {file} argument or is appended.'},
      background:{type:'boolean',description:'Use for long work. Follow it with environment_jobs.'},
      timeout:{type:'integer',description:'Worker timeout in seconds. Zero disables the worker timer.'}},
    argv:({box,command,args=[],file,background,timeout})=>{
      check(/^[A-Za-z0-9_+][A-Za-z0-9_.+-]{0,254}$/.test(command),'Expected one executable name. Use args for arguments.')
      check(validArgs(args) && (!file || file!=='--') && (file || !args.includes('{file}')),'Invalid args or input file')
      return ['run',...(background?['--background']:[]),...(timeout===undefined?[]:['--timeout',String(seconds(timeout))]),
        box,command,...(file?[file]:[]),'--',...args]
    },
  },
  environment_jobs: {
    description:'List, inspect, wait for or cancel worker jobs. Retry only when repeating side effects is safe. History also includes foreground commands.',
    parameters:{action:{...string,required:true,enum:['list','history','status','wait','cancel','retry']},id},
    argv:({action,id})=>{
      if (action==='list'||action==='history') return [action==='list'?'jobs':'history']
      check(jobId.test(id),'Expected an envtool job ID')
      return [action,id]
    },
  },
  environment_logs: {
    description:'Get the worker execution record with box, status, output previews and file paths. Optionally select a single output stream.',
    parameters:{id:{...id,required:true},stream:{...string,enum:['stdout','stderr']}},
    argv:({id,stream})=>{
      check(jobId.test(id),'Expected an envtool job ID')
      return ['logs',id,...(stream?[stream]:[])]
    },
  },
}

// Dispatch through the active Bash tool, not child_process. This retains the
// agent's permissions, tool restrictions, sandbox, cancellation and job policy.
async function invoke(ctx, exec, tool, args, argv) {
  check(!args.box || boxes.includes(args.box) || (argv[0]==='--package' && args.box==='harness'),'Unknown worker. Call environment_list.')
  check(argv.every(s=>typeof s==='string' && !s.includes('\0')),'Invalid argument')
  const description = [tool,args.box,args.command].filter(Boolean).join(' · ')
  const {id:sessionId,cwd}=exec.agent.session.header
  const space=spaceOf(cwd)
  if (validSession(sessionId)) argv=['--session',sessionId,...argv]
  if (space) argv=['--space',space,...argv]
  const command = '/usr/local/bin/node /opt/box/envtool.mjs ' + argv.map(quote).join(' ')
  const batch = await workerDispatch.run(command,()=>ctx.tools.execute({
    agent:exec.agent, toolStep:exec.toolStep, signal:exec.signal,
    calls:[{type:'tool-call',id:exec.callId+':envtool',name:'bash',arguments:JSON.stringify({command,description})}],
  }))
  for (const context of batch.additionalContexts) exec.deferContext(context)
  if (batch.concluded) exec.concludeTurn()
  const result = batch.results[0]?.result
  if (!result || result.isError) throw new Error(result?.error?.message || 'Bash did not return a result')
  return result.content.filter(b=>b.type==='text').map(b=>b.text).join('\n')
}

export function apply(ctx, config) {
  if (!config.instructions?.includes('envtool')) throw new Error('Missing environment instructions')
  if (config.routes) registerRouting(ctx,config.routes,boxes)
  // An independent section survives the standard preset's empty persona suffix.
  ctx.systemPrompt.section({name:'harness-sandbox:environments',
    order:ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX'),
    text:config.instructions,interpolate:false})
  for (const [tool,def] of Object.entries(definitions)) {
    ctx.tools.register(defineTool({
      name:tool,description:def.description,parameters:def.parameters,
      output:{schema:string,render:(_,text)=>[{type:'text',text}]},
      execute:(args,exec)=>invoke(ctx,exec,tool,args,def.argv(args)),
    }))
  }
  writeFileSync('/tmp/environment-plugin.json',JSON.stringify(Object.keys(definitions)),{mode:0o600})
}
