#!/usr/bin/env node
import { L } from './limits.mjs'
import { readdir, readFile, realpath } from 'node:fs/promises'
import { constants, createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { resolve, relative, sep as separator } from 'node:path'
import { validKey,validSession,spaceOf,suffix,home,workerPath } from './space-paths.mjs'
import { boxes, request, validArgs, seconds } from './rpc.mjs'
import { execute, control, listJobs, monitor, workspace, folder } from './jobs.mjs'
const print = data => console.log(JSON.stringify(data, null, 2))

async function main(args) {
  let timeout, background = false
  let space = spaceOf(process.cwd()) || undefined
  let rootOnly=false
  let sessionId=process.env.DSH_SESSION_ID || undefined
  while(['--space','--session'].includes(args[0])){
    const key=args.shift(), value=args.shift()
    if(key==='--space'){
      if(value==='.'){rootOnly=true;space=undefined;continue}
      if(!validKey(value))throw Error('Invalid workspace key')
      rootOnly=false
      space=value
    }else{
      if(!validSession(value))throw Error('Invalid session ID')
      sessionId=value
    }
  }
  if(space && spaceOf(process.cwd())!==space)process.chdir(workerPath(space,home))
  const matches = row => (rootOnly?!row.space:!space||row.space===space)&&(!sessionId||row.sessionId===sessionId)
  const shared = name=>workspace+'tools/'+name+suffix(space)
  const cwd='/work'+suffix(space)
  if (args[0] === 'run') args.shift()
  while (['--background','--timeout'].includes(args[0])) {
    if (args.shift() === '--background') background = true
    else timeout = seconds(args.shift())
  }
  const [target, tool, ...rest] = args
  if (target === '--package') {
    const {agentPackage} = await import('./package-client.mjs')
    return print(await agentPackage(JSON.parse(tool)))
  }
  if (target === '--files') {
    const [path='.',start='0'] = rest
    const offset = Number(start)
    if (!boxes.includes(tool) || rest.length>2 || !/^\d+$/.test(start) || !Number.isSafeInteger(offset)) {
      throw new Error('envtool --files BOX [DIRECTORY [OFFSET]]')
    }
    const root = shared(tool)
    const pathOnHarness = await realpath(resolve(root,path))
    if (pathOnHarness !== root && !pathOnHarness.startsWith(root+separator)) throw new Error('Use a directory inside the shared worker folder')
    const entries = await readdir(pathOnHarness,{withFileTypes:true})
    const files = entries.slice(offset,offset+L.searchRows).map(e=>({
      name:e.name, type:e.isDirectory()?'directory':e.isFile()?'file':e.isSymbolicLink()?'link':'other',
    }))
    return print({box:tool,pathOnHarness,pathOnWorker:resolve(cwd,relative(root,pathOnHarness)),
      files,nextOffset:offset+files.length<entries.length?offset+files.length:null})
  }
  if (background && !boxes.includes(target)) throw new Error('Expected BOX after --background')
  if (target === 'boxes' || (target === 'list' && !tool)) {
    return print(await Promise.all(boxes.map(async box => {
      try {
        const { count, featured, timeoutSeconds, venv, pypi, profile, sources } = await request(box, '/tools')
        return { box, count, featured, profile, timeoutSeconds, venv, pypi, sources, workspace:shared(box),cwd,space }
      } catch (error) { return { box, error: error.message } }
    })))
  }
  if (target === 'list') return print(await request(tool, '/tools'))
  if (target === 'search') {
    if (!tool) throw new Error('envtool search [BOX] QUERY')
    if (boxes.includes(tool) && rest.length) return print(await request(tool, '/tools?q=' + encodeURIComponent(rest.join(' '))))
    const path = '/tools?q=' + encodeURIComponent(args.slice(1).join(' '))
    return print(await Promise.all(boxes.map(box => request(box, path).catch(error => ({ box, error: error.message })))))
  }
  if (target === 'info' && rest.length === 1 && /^[a-zA-Z0-9_+][a-zA-Z0-9_.+-]{0,254}$/.test(rest[0])) {
    return print(await request(tool, '/tools/' + rest[0]))
  }
  if (target === 'help' || !target) {
    console.log('envtool [--space KEY] [--session ID] COMMAND ...')
    console.log('envtool boxes | list BOX | search [BOX] QUERY | info BOX NAME | [--timeout SECONDS] BOX NAME [FILE] [-- ARG ...] | history | logs ID [stdout|stderr]')
    console.log('envtool run --background [--timeout SECONDS] BOX NAME [FILE] [-- ARG ...] | jobs | status ID | wait ID | cancel ID | retry ID | logs ID [stdout|stderr] --follow')
    console.log('envtool cleanup jobs|history|all [--days N] [--id UUID] [--before ISO] [--apply] (preview by default)')
    console.log('envtool --files BOX [DIRECTORY [OFFSET]] · /work is shared with /home/node/workspace/tools/BOX.')
    console.log('The file is appended to the arguments unless a separate {file} argument is present.')
    return
  }
  if (target === 'jobs') return print(listJobs(matches))
  if (target === 'cleanup') return print(await control('cleanup',tool,rest))
  if (target === 'cancel' || target === 'retry') return print(await control(target, tool))
  if (target === 'status' || target === 'wait') {
    const row = await monitor(tool,target === 'wait')
    if (target === 'wait') process.exitCode = row.exitCode
    return print(row)
  }
  if (target === 'logs' && rest.includes('--follow')) {
    const channel = rest.find(a => a !== '--follow') || 'stdout'
    if (!['stdout','stderr'].includes(channel)) throw new Error('Expected stdout or stderr')
    await monitor(tool,true,channel)
    return
  }
  if (target === 'history') {
    const names = (await readdir(folder)).filter(f => /^\d{13}-[0-9a-f-]{36}\.json$/.test(f))
    let count=0
    for (const name of names.sort().reverse()) {
      try {
        const row = JSON.parse(await readFile(folder + '/' + name, 'utf8'))
        if(!matches(row))continue
        const { startedAt, id, box, tool, file, exitCode, durationMs, space, sessionId } = row
        console.log(JSON.stringify({ startedAt, id, box, tool, file, exitCode, durationMs, space, sessionId }))
        if(++count>=L.historyRows)break
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
    return
  }
  if (target === 'logs') {
    const name = (await readdir(folder)).find(f => f.endsWith('-' + tool + '.json'))
    if (!/^[0-9a-f-]{36}$/.test(tool)) throw new Error('Unknown job ID')
    if (!name) {
      const row = await monitor(tool,false)
      if (!rest.length) return print({...row, outputAvailable:false})
      if (!['stdout','stderr'].includes(rest[0])) throw new Error('Expected stdout or stderr')
      return
    }
    const summary = JSON.parse(await readFile(folder + '/' + name, 'utf8'))
    if (!rest.length) {
      if (summary.workerId) {
        const {state,exitCode} = await monitor(tool,false)
        return print({...summary,state,exitCode:exitCode ?? summary.exitCode})
      }
      return print(summary)
    }
    const channel = rest[0]
    if (!['stdout', 'stderr'].includes(channel)) throw new Error('Expected stdout or stderr')
    if (!summary[channel + 'Path']) return process.stdout.write(summary[channel] || '')
    return pipeline(createReadStream(folder + '/' + tool + '.' + channel, {
      flags: constants.O_RDONLY | constants.O_NOFOLLOW,
    }), process.stdout)
  }
  if (!boxes.includes(target) || !tool) throw new Error('See envtool help')
  const sep = rest.indexOf('--')
  const files = sep < 0 ? rest : rest.slice(0, sep)
  const argv = sep < 0 ? [] : rest.slice(sep + 1)
  if (files.length > 1 || !validArgs(argv) || (!files.length && argv.includes('{file}'))) {
    throw new Error('Expected [FILE] [-- ARG ...] with at most ' + L.argCount + ' arguments and ' + L.argKiB + ' KiB of JSON')
  }
  const spec = {box:target, space, sessionId, tool, args:argv, timeout, path:files.length ? resolve(files[0]) : undefined}
  if (background) return print(await control('submit', undefined, spec))
  const { tools } = await request(target, '/tools')
  if (!tools.includes(tool)) throw new Error('Unknown command. Use envtool search or envtool list')
  const result = await execute(spec)
  print(result)
  process.exitCode = result.exitCode
}
main(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify({ error: error.message }))
  process.exitCode = 1
})
