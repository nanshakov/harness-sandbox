// An opt-in DSH policy, not an executable allowlist. Workers still resolve
// and validate every actual invocation against their own live catalog.
import { createRequire } from 'node:module'
import { request } from './rpc.mjs'
import { existsSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'

// Only skip the adapter's own fully quoted dispatch. Literal multiline
// worker arguments must never be treated as additional local commands.
export const workerDispatch=new AsyncLocalStorage()

export const routingContext='Worker routing is strict. Old local PATH, JAVA_HOME or tools/BOX launch recipes are obsolete. Use environment_search and environment_exec. Use relative paths in the worker directory from environment_list. Report the returned box and exitCode.'
export const routingPrompt='Use the Python worker for Python, the Node worker for Node.js and the matching worker for specialized commands. Local Bash is for file management and local programs. Transfer inputs using file or tools/BOX/. Never execute shared files locally, even via interpreters. On denial, split mixed commands and retry only the worker portion via environment_exec. When compacting, preserve confirmed worker names, /work paths, outputs and failures. Discard local launch recipes for worker programs. A path is not evidence that a worker ran.'

export function buildRoutes(reports, local=name=>['/usr/bin','/usr/sbin','/usr/local/bin','/usr/local/sbin']
  .some(dir=>existsSync(dir+'/'+name))){
  const entries=new Map()
  for(const {box,tools,venv,browser,profile} of reports){
    if(browser) continue
    const node=(process.env.ROUTING_NODE_BOXES||'').split(',').includes(box)
    for(const name of tools){
      const py=!!venv && /^(?:python|pip)(?:\d+(?:\.\d+)*)?$|^(?:pipx|pytest|ruff|mypy|pylint|black|virtualenv|isort)$/.test(name)
      const js=node && /^(?:node|nodejs|npm|npx|corepack|yarn|yarnpkg|pnpm|web-init|web-preview|tsc|vite|vitest|eslint|prettier)$/.test(name)
      if(!py && !js && local(name)) continue
      const priority=py && profile!=='excel-worker' || profile==='excel-worker' && /^(libreoffice|soffice|excel-office)$/.test(name) ? 2 : py||js ? 1 : 0
      if(!entries.has(name)||entries.get(name).priority<priority) entries.set(name,{priority,boxes:[]})
      if(entries.get(name).priority===priority) entries.get(name).boxes.push(box)
    }
  }
  return Object.fromEntries([...entries].map(([name,value])=>[name,value.boxes]))
}

const require=createRequire('/opt/harness/package.json')
const shared=/(?:^|[\/:])tools\/([a-z][a-z0-9-]*)(?:[\/:]|$)/
function checkCommand(words,routes,boxes,parse,nested=false){
  const destination=word=>{
    const box=word?.match(shared)?.[1]
    return boxes.includes(box)?box:null
  }
  const redirect=(box,name)=>'Worker routing: local Bash declined this command before execution. Use environment_exec with box="'+box+'"'+
    (name?' and command="'+name+'"':'')+'. Pass literal args separately. Use the cwd from environment_list. Check environment_search if needed.'
  for(const word of words){
    if(/^(?:PATH|JAVA_HOME|PYTHONPATH|VIRTUAL_ENV|NODE_PATH)=/.test(word)){
      const box=destination(word.split('=').slice(1).join('='))
      if(box)return redirect(box)
    }
  }
  let i=0
  while(i<words.length && (/^[a-zA-Z_]\w*=/.test(words[i]) ||
      /^(?:if|then|elif|else|while|until|do|!|time|exec|env|command|nohup|nice|builtin)$/.test(basename(words[i])) ||
      (i>0 && words[i].startsWith('-')))) i++
  if(i>=words.length)return
  const path=words[i],name=basename(path),args=words.slice(i+1)
  if(name==='node' && args[0]==='/opt/box/envtool.mjs')return
  const box=destination(path)
  if(box)return redirect(box,/^[\w+.-]+$/.test(name)?name:null)
  if(Object.hasOwn(routes,name)){
    const targets=routes[name]
    if(targets.length===1)return redirect(targets[0],name)
    return 'Worker routing: use environment_search for '+name+' and environment_exec in one of '+targets.join(', ')+'. Local command declined.'
  }
  if(/^(?:bash|dash|sh|zsh|source|\.|java|python[\d.]*|perl|ruby|node)$/.test(name)){
    const first=args.find(arg=>!arg.startsWith('-'))
    const source=destination(first)
    if(source)return redirect(source)
    if(!nested && /^(?:bash|dash|sh|zsh)$/.test(name)){
      const index=args.findIndex(a=>/^-[a-z]*c$/.test(a))
      if(index>=0 && args[index+1])return checkBash(args[index+1],routes,boxes,parse,true)
    }
  }
}

// Inspect common shell forms without expanding variables or executing text.
// Preserve normal read/write operations on shared files. Linux enforces the
// separate execution restriction even for indirect paths and child processes.
export function checkBash(command,routes,boxes,parse=require('shell-quote').parse,nested=false){
  if(typeof command!=='string')return
  for(const line of command.replace(/\\\r?\n/g,'').split(/\r?\n/)){
    let tokens
    try { tokens=parse(line,key=>'$'+key) }
    catch { continue }
    let words=[]
    for(const token of [...tokens,null]){
      if(typeof token==='string')words.push(token)
      else if(token?.op==='glob')words.push(token.pattern)
      else {
        const denial=checkCommand(words,routes,boxes,parse,nested)
        if(denial)return denial
        words=[]
      }
    }
  }
}

export function registerRouting(ctx,routes,boxes){
  const {parse}=require('shell-quote')
  ctx.systemPrompt.context({name:'harness-sandbox:worker-routing',required:true,interpolate:false,
    order:ctx.systemPrompt.getContextOrder('SANDBOX_POLICY'),text:routingContext})
  let stamp=0
  ctx.on('tools/pre-execute',async(exec,next)=>{
    if(exec.name==='bash' && exec.arguments?.command!==workerDispatch.getStore()){
      const version=statSync('/tmp/harness-package-change',{throwIfNoEntry:false})?.mtimeMs
      if(version && version!==stamp){
        try {
          routes=buildRoutes(await Promise.all(boxes.map(box=>request(box,'/tools'))))
          stamp=version
        } catch { /* retain previous routing while a worker is restarting */ }
      }
      const reason=checkBash(exec.arguments?.command,routes,boxes,parse)
      if(reason)return {kind:'deny',reason}
    }
    return next()
  })
}
