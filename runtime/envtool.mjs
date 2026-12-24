#!/usr/bin/env node
import { L } from './limits.mjs'
import { open, mkdir, writeFile, readdir, readFile, realpath } from 'node:fs/promises'
import { constants, createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { basename } from 'node:path'
import { boxes, request, limit, validArgs, seconds } from './rpc.mjs'
import { runLogged } from './joblog.mjs'

const workspace = '/home/node/workspace/'
const folder = workspace + '.envtool'
const print = data => console.log(JSON.stringify(data, null, 2))

async function main(args) {
  let timeout
  if (args[0] === '--timeout') {
    timeout = seconds(args[1])
    args = args.slice(2)
  }
  const [target, tool, ...rest] = args
  if (target === 'boxes' || (target === 'list' && !tool)) {
    return print(await Promise.all(boxes.map(async box => {
      try {
        const { count, featured, timeoutSeconds, venv, pypi } = await request(box, '/tools')
        return { box, count, featured, timeoutSeconds, venv, pypi, workspace: workspace + 'tools/' + box, cwd: '/work' }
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
    console.log('envtool boxes | list BOX | search [BOX] QUERY | info BOX NAME | [--timeout SECONDS] BOX NAME [FILE] [-- ARG ...] | history | logs ID [stdout|stderr]')
    console.log('The worker runs in /work, shared with /home/node/workspace/tools/BOX.')
    console.log('The file is appended to the arguments unless a separate {file} argument is present.')
    return
  }
  const created = await mkdir(folder, { recursive: true, mode: 0o700 })
  if (created) await writeFile(folder + '/.gitignore', '*\n', { flag: 'wx' })
  if (target === 'history') {
    const names = (await readdir(folder)).filter(f => /^\d{13}-[0-9a-f-]{36}\.json$/.test(f))
    for (const name of names.sort().reverse().slice(0, L.historyRows)) {
      const { startedAt, id, box, tool, file, exitCode, durationMs } = JSON.parse(await readFile(folder + '/' + name, 'utf8'))
      console.log(JSON.stringify({ startedAt, id, box, tool, file, exitCode, durationMs }))
    }
    return
  }
  if (target === 'logs') {
    const name = (await readdir(folder)).find(f => f.endsWith('-' + tool + '.json'))
    if (!name || !/^[0-9a-f-]{36}$/.test(tool)) throw new Error('Unknown job ID')
    const summary = JSON.parse(await readFile(folder + '/' + name, 'utf8'))
    if (!rest.length) return print(summary)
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
  const { tools } = await request(target, '/tools')
  if (!tools.includes(tool)) throw new Error('Unknown command. Use envtool search or envtool list')
  const job = { args: argv, size: 0, timeout }
  try {
    if (files.length) {
      const resolved = await realpath(files[0])
      if (!resolved.startsWith(workspace)) throw new Error('Select a file inside ' + workspace)
      job.file = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const info = await job.file.stat()
      if (!info.isFile() || info.size > limit) throw new Error('Expected a regular file up to ' + L.uploadMiB + ' MiB')
      job.size = info.size
    }
    const result = await runLogged(folder, target, tool, job, files.length ? basename(files[0]) : null)
    print(result)
    process.exitCode = result.exitCode
  } finally { await job.file?.close() }
}
main(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify({ error: error.message }))
  process.exitCode = 1
})
