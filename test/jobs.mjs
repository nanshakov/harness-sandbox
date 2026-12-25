import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'

const project = process.env.BOX_PROJECT || 'default'
const prefix = project === 'default' ? 'harness-sandbox' : 'harness-sandbox-' + project
function call(args, code=0, raw=false) {
  const r = spawnSync('docker',['exec',prefix + '-harness-1','envtool',...args],{encoding:'utf8',timeout:45000,windowsHide:true})
  assert.equal(r.status,code,r.stderr + r.stdout)
  return raw ? r.stdout : JSON.parse(r.stdout)
}
const job = (...args) => call(['run','--background',...args]).id
const marker = randomUUID()
const first = job('python','python','--','-u','-c',"import time,sys; print('" + marker + "'); print('warning',file=sys.stderr); time.sleep(6); print('end')")
const second = job('python','python','--','-c','print(2)')
assert.equal(call(['status',second]).state,'queued')
assert.ok(call(['jobs']).some(row=>row.id === first && row.state === 'running'))
const other = job('node','true')
assert.equal(call(['wait',other]).state,'success')
assert.equal(call(['cancel',second]).state,'cancelled')
assert.equal(call(['logs',second]).outputAvailable,false)
assert.equal(call(['logs',first,'--follow'],0,true),marker + '\nend\n')
assert.equal(call(['logs',first,'stderr'],0,true),'warning\n')
assert.equal(call(['wait',first]).exitCode,0)
const retry = call(['retry',second])
assert.notEqual(retry.id,second)
assert.equal(call(['wait',retry.id]).state,'success')
assert.equal(call(['logs',retry.id]).stdout,'2\n')
console.log('OK · independent clients, queued and concurrent jobs, follow, stderr, cancel queued, retry')
const cancel = job('node','sleep','--','60')
const next = job('node','true')
assert.ok(['cancelling','cancelled'].includes(call(['cancel',cancel]).state))
assert.equal(call(['wait',cancel],130).state,'cancelled')
assert.equal(call(['logs',cancel]).exitCode,130)
assert.equal(call(['wait',next]).state,'success')
const timed = job('--timeout','1','node','sleep','--','4')
assert.equal(call(['wait',timed],124).state,'timeout')
const fail = job('node','false')
assert.equal(call(['wait',fail],1).state,'failed')
const big = job('python','python','--','-c','print("x"*500000)')
assert.equal(call(['wait',big]).state,'success')
assert.equal(call(['logs',big]).stdoutBytes,500001)
console.log('OK · running cancellation and worker reuse, timeout, failure, full output')
