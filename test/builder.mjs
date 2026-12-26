import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

// Isolated Docker integration test. Installs the small Debian "hello" package.
const cwd = resolve(import.meta.dirname, '..')
const project = 'builder-test-' + randomUUID().slice(0, 8)
const group = 'harness-sandbox-' + project
const service = 'node-tools'
const stock = group + '-' + service + ':latest'
const tmp = mkdtempSync(join(tmpdir(), 'harness-builder-'))
const docker = (args, input) => execFileSync('docker', args, {
  cwd, input, encoding:'utf8', windowsHide:true, stdio:[input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'],
}).trim()
process.env.BOX_SNAPSHOT_STATE = join(tmp, 'state')
process.env.BOX_ENVIRONMENTS = join(tmp, 'environments.json')
process.env.BOX_NETWORK = join(tmp, 'network.json')
writeFileSync(process.env.BOX_ENVIRONMENTS, JSON.stringify({node:{target:'node-worker'}}))
writeFileSync(process.env.BOX_NETWORK, JSON.stringify({mode:'off', domains:[]}))

const {buildPackage, builderInfo} = await import('../builder/manager.mjs')
const {projectServices} = await import('../environments.mjs')
const graph = projectServices(project)
const config = JSON.stringify(graph).replaceAll('$', () => '$$')
const compose = (...args) => docker(['compose', '-p', group, '-f', 'compose.yaml', '-f', '-', ...args], config)
const run = (...args) => docker(['exec', docker(['ps', '-q', '--filter', 'label=com.docker.compose.project=' + group,
  '--filter', 'label=com.docker.compose.service=' + service]), ...args])
const action = (action, packages = ['hello']) => buildPackage(project, {action, manager:'apt', box:'node', packages}, () => {})
const worker = () => docker(['ps','-q','--filter','label=com.docker.compose.project=' + group,
  '--filter','label=com.docker.compose.service=' + service])

try {
  await assert.rejects(action('install', ['hello;exit']), /имена пакетов/)
  compose('build', service)
  compose('up', '-d', '--no-deps', '--no-build', '--wait', '--wait-timeout', '120', service)
  run('sh', '-ec', 'echo persistent >/work/builder-marker')
  const first = worker()
  const job = spawn('docker', ['exec', first, 'node', '-e', `
    const http = require('node:http');
    const request = http.request({socketPath:'/links/tools/rpc.sock', path:'/run/sleep', method:'POST',
      headers:{'content-length':'0','x-envtool-file':'0','x-envtool-argv':Buffer.from('["5"]').toString('base64url')}}, res => {
      if (res.statusCode !== 200) process.exitCode = 1;
      res.pipe(process.stdout);
    });
    request.end();
  `], {stdio:['ignore','pipe','inherit'], windowsHide:true})
  const finished = new Promise(resolve => job.once('close', resolve))
  const started = Promise.race([
    new Promise((resolve, reject) => {
      job.stdout.once('data', chunk => chunk.toString().includes('"start"') ? resolve() : reject(Error(chunk.toString())))
      job.once('error', reject)
      job.once('close', code => reject(Error('Worker job exited before start · ' + code)))
    }),
    sleep(10000).then(() => { throw Error('Worker job failed to start') }),
  ])
  await started
  await assert.rejects(action('install'), /Окружение занято/)
  assert.equal(worker(), first)
  assert.equal(await finished, 0)

  assert.deepEqual((await action('install')).packages, ['hello'])
  assert.match(run('hello'), /Hello/)
  assert.equal(run('cat', '/work/builder-marker'), 'persistent')
  assert.equal((await builderInfo(project, 'node')).canRollback, true)

  // Model a lost success response after Compose has actually recreated this worker.
  const launch = childProcess.spawn
  let replacement = false
  childProcess.spawn = function (command, args, options) {
    const child = launch(command, args, options)
    if (!replacement && command === 'docker' && args[0] === 'compose' && args.includes(group) && args.includes('--force-recreate')) {
      replacement = true
      const emit = child.emit.bind(child)
      child.emit = (event, code, ...extra) => emit(event, event === 'close' && code === 0 ? 1 : code, ...extra)
    }
    return child
  }
  syncBuiltinESMExports()
  try { await assert.rejects(action('rollback', []), /Docker compose/) }
  finally {
    childProcess.spawn = launch
    syncBuiltinESMExports()
  }
  assert.ok(replacement)
  assert.deepEqual((await builderInfo(project, 'node')).packages, ['hello'])
  assert.match(run('hello'), /Hello/)
  assert.equal(run('cat', '/work/builder-marker'), 'persistent')

  await assert.rejects(action('install', ['harness-builder-test-missing-package']))
  assert.match(run('hello'), /Hello/)
  await action('update', [])
  assert.match(run('hello'), /Hello/)
  assert.deepEqual((await action('remove')).packages, [])
  assert.throws(() => run('hello'))
  await action('rollback', [])
  assert.match(run('hello'), /Hello/)
  assert.equal(run('cat', '/work/builder-marker'), 'persistent')
  assert.ok((await builderInfo(project, 'node')).history.some(row => !row.ok))
  console.log('Builder integration passed')
} finally {
  compose('down', '--volumes')
  const prefix = 'localhost/harness-packages/' + project + '/'
  const images = docker(['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}']).split(/\r?\n/)
    .filter(tag => tag === stock || tag.startsWith(prefix))
  if (images.length) docker(['image', 'rm', ...images])
  rmSync(tmp, {recursive:true, force:true})
}
