import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawnSync, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const root = resolve(import.meta.dirname,'..')
const tmp = mkdtempSync(join(tmpdir(),'harness-snapshots-test-'))
const project = 'snaptest-' + randomUUID().slice(0,10)
const group = 'harness-sandbox-' + project
const clone = project + '-clone'
const env = {...process.env, BOX_PROJECT:project, BOX_SNAPSHOT_STATE:join(tmp,'control'),
  BOX_ENVIRONMENTS:join(tmp,'env.json'),BOX_WORKSPACE_CONFIG:join(tmp,'workspace.json')}
writeFileSync(env.BOX_ENVIRONMENTS, JSON.stringify({python:{target:'python-worker'}}))
function manager(args, success = true, p = project) {
  const result = spawnSync(process.execPath,['manager.mjs',...args],{cwd:root,windowsHide:true,encoding:'utf8',env:{...env,BOX_PROJECT:p}})
  assert.equal(result.status===0, success, result.stdout + result.stderr)
  return result.stdout.trim()
}
const snapshot = (...args) => manager(['snapshot',...args])
const deny = (...args) => manager(['snapshot',...args],false)
const list = () => JSON.parse(snapshot('list'))
const docker = (...args) => execFileSync('docker',args,{encoding:'utf8',windowsHide:true}).trim()
const created = []
const live = process.argv.includes('--docker')
try {
  assert.equal(list().path,null)
  deny('storage','relative')
  writeFileSync(env.BOX_WORKSPACE_CONFIG,JSON.stringify({[project]:{harness:[{source:tmp}]}}))
  deny('storage',join(tmp,'storage'))
  writeFileSync(env.BOX_WORKSPACE_CONFIG,'{}')
  snapshot('storage',join(tmp,'storage'))
  snapshot('policy','--keep','1','--auto','off','--hours','0')
  assert.equal(list().policy.keep,1)
  deny('policy','--hours','-1')
  deny('create','--name','bad','--env','../x')
  deny('restore',randomUUID())
  deny('delete','../../bad','--yes')
  deny('rollback')
  assert.equal(list().items.length,0)
  console.log('OK · локальная настройка, защита подключений и аргументов')
  if (live) {
    const home = group + '_node-home', work = group + '_python-work'
    for (const volume of [home,work]) docker('volume','create','--label','com.docker.compose.project='+group,volume)
    function writer(service,...volumes) {
      const cid = docker('run','--pull=never','-d','--network','none','--label','com.docker.compose.project='+group,
        '--label','com.docker.compose.service='+service,...volumes.flatMap((v,i)=>['-v',v+':/data'+i]),
        'node:24-trixie-slim','sh','-c','mkdir -p /data0/demo; echo example >/data0/demo/report; exec sleep 3600')
      created.push(cid)
      return cid
    }
    const harness = writer('harness',home,work)
    const worker = writer('python-tools',work)
    const status = cid => docker('inspect','--format','{{.State.Status}}',cid)
    const pid = cid => docker('inspect','--format','{{.State.Pid}}',cid)
    const initialPid = pid(harness)
    snapshot('policy','--hours','1')
    const policyFile = join(env.BOX_SNAPSHOT_STATE,'projects','project-'+project+'.json')
    const data = JSON.parse(readFileSync(policyFile,'utf8'))
    writeFileSync(policyFile,JSON.stringify({...data,lastScheduled:Date.now()-3600001}))
    snapshot('scheduled')
    snapshot('scheduled')
    assert.equal(list().items.length,1)
    snapshot('policy','--hours','0')
    docker('pause',worker)
    assert.ok(JSON.parse(snapshot('estimate','--env','python')).bytes > 0)
    console.log(snapshot('create','--name','Снимок A','--env','python'))
    const first = list().items[0]
    assert.equal(status(worker),'paused')
    assert.equal(status(harness),'running')
    assert.equal(pid(harness),initialPid)
    deny('restore',first.id,'--yes')
    docker('unpause',worker)
    snapshot('create','--name','Снимок B','--env','python','--protect')
    const second = list().items[0]
    assert.match(snapshot('tree'),/Снимок B/)
    assert.equal(second.parent,first.id)
    assert.equal(status(worker),'running')
    deny('delete',second.id,'--yes')
    snapshot('create','--name','Полный снимок','--chats','--history','--cache')
    const full = list().items[0]
    assert.equal(full.scope,'all')
    assert.equal(pid(harness),initialPid)
    console.log('OK · пауза писателей, исходный PID, чужая пауза, полный снимок, защита')
    snapshot('clone',first.id,'--project',clone)
    deny('clone',first.id,'--project',clone)
    assert.match(manager(['config'],true,clone),new RegExp(group+'-clone_snap-'))
    docker('stop',worker,harness)
    snapshot('restore',first.id,'--yes')
    assert.equal(list().heads.python,first.id)
    assert.equal(list().canRollback,true)
    assert.match(manager(['config']),new RegExp(group+'_snap-'))
    snapshot('rollback','--yes')
    assert.doesNotMatch(manager(['config']),new RegExp(group+'_snap-'))
    snapshot('rollback','--yes')
    snapshot('create','--name','Ветка','--env','python')
    assert.equal(list().items[0].parent,first.id)
    const plan = JSON.parse(snapshot('prune'))
    assert(plan.items.some(m => m.id === first.id))
    assert(!plan.items.some(m => m.protected))
    snapshot('prune','--yes')
    snapshot('export',second.id,join(tmp,'export'))
    snapshot('import',join(tmp,'export'))
    snapshot('protect',second.id,'off')
    snapshot('delete',second.id,'--yes')
    console.log('OK · клон, восстановление, возврат, ветка, очистка, экспорт и импорт')
  }
} finally {
  if (live) {
    for (const id of created) docker('rm','-f',id)
    const names = docker('volume','ls','--format','{{.Name}}','--filter','name=^'+group).split(/\r?\n/)
    for (const volume of names) if (volume.startsWith(group+'_') || volume.startsWith(group+'-clone_')) docker('volume','rm',volume)
  }
  rmSync(tmp,{recursive:true,force:true})
}
