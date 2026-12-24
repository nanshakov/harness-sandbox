// Run after "node manager.mjs start". No real user files are used.
import { spawnSync } from 'node:child_process'
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'

const project = process.env.BOX_PROJECT
const composeProject = !project || project === 'default' ? 'harness-sandbox' : 'harness-sandbox-' + project
const docker = (box, argv, status = 0) => {
  const cmd = ['exec', composeProject + '-' + box + '-1', ...argv]
  const { stdout, stderr, status: code } = spawnSync('docker', cmd, { encoding: 'utf8', windowsHide: true, timeout: 40_000 })
  assert.equal(code, status, box + ' ' + stderr + stdout)
  return stdout.trim()
}
const evaluate = (box, script, ...args) => docker(box, ['node', '--input-type=module', '-e', script, ...args])
const checkModel = process.argv.includes('--model')

for (const box of ['harness', 'node-tools', 'kali-tools']) {
  if (box !== 'harness') evaluate(box, [
    "import assert from 'node:assert/strict'; import fs from 'node:fs';",
    "assert.equal(process.cwd(),'/work'); assert.ok(!fs.existsSync('/opt/harness'));",
    "assert.ok(!fs.existsSync('/links/model/strata.sock')); assert.ok(!fs.existsSync('/home/node/.dsh'));",
    "assert.ok(!fs.existsSync('/links/web/harness.sock')); assert.ok(!fs.existsSync('/home/node/workspace/host'));",
  ].join('\n'))
  evaluate(box, [
    "import assert from 'node:assert/strict'; import os from 'node:os'; import fs from 'node:fs';",
    "assert.deepEqual(Object.keys(os.networkInterfaces()), ['lo']);",
    "assert.equal(process.getuid(), 1000); assert.ok(!process.env.STRATA_API_KEY);",
    "assert.ok(!fs.existsSync('/var/run/docker.sock')); assert.ok(!fs.existsSync('/tmp/strata.key'));",
  ].join('\n'))
}
console.log('OK · только loopback, UID 1000, нет Docker socket и ключа Strata у Harness и обработчиков')

for (const [box, peer, tool] of [['harness', 'kali', 'file'], ['harness', 'node', 'jq']]) {
  const filename = 'тест ' + randomUUID() + ' $.json'
  const run = (...args) => JSON.parse(docker(box, ['envtool', ...args]))
  assert.ok(run('boxes').some(item => item.box === peer))
  assert.equal(run(peer, 'pwd').stdout.trim(), '/work')
  const task = 'test-' + randomUUID()
  run(peer, 'mkdir', '--', task)
  try {
    assert.equal(run(peer, 'test', '--', '-d', task).exitCode, 0)
    evaluate(box, "import fs from 'node:fs';fs.accessSync(process.argv[1],fs.constants.W_OK)", 'tools/'+peer+'/'+task)
  } finally { run(peer, 'rmdir', '--', task) }
  const catalog = run('list', peer)
  assert.equal(catalog.box, peer)
  assert.ok(catalog.tools.includes(tool))
  assert.ok(catalog.count > 30 && catalog.count === new Set(catalog.tools).size)
  assert.equal(run('search', peer, tool).matches[0].name, tool)
  assert.equal(run('info', peer, tool).command.package, tool)
  const extra = peer === 'kali' ? 'pdftotext' : 'g++'
  assert.equal(run('info', peer, extra).command.name, extra)
  assert.ok(run(peer, extra, '--', peer === 'kali' ? '-v' : '--version').exitCode === 0)
  console.log('OK · автоматический каталог', peer, catalog.count, 'команд')
  const literal = 'with spaces $HOME | * ; %s'
  assert.equal(run(peer, 'printf', '--', '%s', literal).stdout, literal)
  const before = run(peer, 'printf', '--', '%s', '')
  assert.equal(before.stdout, '')
  assert.equal(before.file, null)
  assert.equal(before.timeoutSeconds, catalog.timeoutSeconds)
  const large = run('--timeout', '0', peer, 'printf', '--', '%400000sEND', 'x')
  assert.equal(large.timeoutSeconds, 0)
  assert.equal(large.exitCode, 0)
  assert.equal(large.stdoutPreview, true)
  assert.ok(large.stdoutBytes > 390000)
  assert.equal(docker(box, ['envtool', 'logs', large.id, 'stdout']), 'xEND')
  if (peer === 'node') {
    const err = run(peer, 'node', '--', '-e', "process.stderr.write('z'.repeat(260000)+'DONE')")
    assert.ok(err.stderrPreview && err.stderrBytes > 250000)
    assert.ok(docker(box, ['envtool', 'logs', err.id, 'stderr']).endsWith('DONE'))
  }
  const timed = JSON.parse(docker(box, ['envtool', '--timeout', '1', peer, 'sleep', '--', '3'], 124))
  assert.ok(timed.timeout && timed.exitCode === 124)
  docker(box, ['envtool', '--timeout', '-1', peer, 'true'], 1)
  console.log('OK · потоковый вывод, журнал, отключение таймаута и остановка по таймауту')
  evaluate(box, "import fs from 'node:fs'; fs.writeFileSync(process.argv[1],JSON.stringify({test:true}),{flag:'wx'})", filename)
  try {
    const args = peer === 'kali' ? ['-b', '--mime-type', '--'] : ['-c', 'type', '{file}']
    const job = run(peer, tool, filename, '--', ...args)
    assert.equal(job.exitCode, 0)
    assert.ok(job.stdout.trim())
    assert.equal(run('logs', job.id).id, job.id)
    assert.ok(docker(box, ['envtool', 'history']).includes(job.id))
    console.log('OK ·', box, '→', peer, tool, job.stdout.trim())
    if (peer === 'kali') {
      const result = JSON.parse(docker(box, ['envtool', peer, 'pdfinfo', filename], 1))
      assert.ok(result.stderr)
      assert.equal(run('logs', result.id).exitCode, 1)
      console.log('OK · stderr и ненулевой код для некорректного PDF')
    }
    docker(box, ['envtool', peer, tool, '/etc/passwd'], 1)
    docker(box, ['envtool', peer, 'unknown', filename], 1)
    docker(box, ['envtool', peer, '/usr/bin/file', filename], 1)
    docker(box, ['envtool', peer, tool, '--', '{file}'], 1)
    evaluate(box, [
      "import http from 'node:http'; import assert from 'node:assert/strict';",
      "function status(options) {return new Promise((ok,fail)=>http.request(options,r=>{r.resume();ok(r.statusCode)}).on('error',fail).end())}",
      "const opts={socketPath:'/links/tools/'+process.argv[2]+'/rpc.sock',method:'POST'};",
      "assert.equal(await status({...opts,path:'/run/unknown'}),404);",
      "assert.equal(await status({...opts,path:'/run/../file'}),404);",
      "assert.equal(await status({...opts,path:'/run/'+process.argv[1],headers:{'content-length':0,'x-envtool-argv':'AA'}}),400);",
      "assert.equal(await status({...opts,path:'/run/'+process.argv[1],headers:{'content-length':70000000}}),413);",
      "assert.equal(await status({host:'127.0.0.1',port:8091,path:'/admin'}),403);",
    ].join('\n'), tool, peer)
    console.log('OK · отклонены путь вне проекта, неизвестная команда, запрос свыше лимита и посторонний маршрут')
    if (checkModel && peer === 'node') {
      console.log(evaluate(box, [
        "import assert from 'node:assert/strict';",
        "const base='http://127.0.0.1:8091/v1/';",
        "const catalog=await fetch(base+'models');assert.equal(catalog.status,200);",
        "const model=process.env.MODEL_ID;assert.ok((await catalog.json()).data.some(m=>m.id===model));",
        "const reply=await fetch(base+'chat/completions',{method:'POST',headers:{'content-type':'application/json'},",
        "body:JSON.stringify({model,stream:true,max_tokens:16,messages:[{role:'user',content:'Reply with OK'}]})});",
        "assert.equal(reply.status,200);const stream=await reply.text();assert.match(stream,/data: .*choices/);assert.ok(stream.includes('[DONE]'));",
        "console.log('OK · '+model+' · получен поток ответа Strata')",
      ].join('\n')))
    }
  } finally { evaluate(box, "import fs from 'node:fs';fs.unlinkSync(process.argv[1])", filename) }
}
