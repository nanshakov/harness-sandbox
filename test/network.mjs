import assert from 'node:assert/strict'
import { destination, networkPolicy } from '../runtime/network.mjs'

const online = { mode: 'public', domains: [] }
const restricted = { mode: 'allowlist', domains: ['github.com'] }
for (const value of [null, {}, { ...online, mode: 'on' }, { ...online, x: true },
  { ...restricted, domains: [] }, { ...restricted, domains: ['*.com'] }, { ...restricted, domains: ['local'] }]) {
  assert.throws(() => networkPolicy(value))
}
let lookups = 0
const resolve = async host => {
  lookups++
  assert.equal(host, 'github.com.')
  return ['140.82.121.3']
}
for (const policy of [online, restricted]) {
  const select = destination(policy, [], resolve)
  for (const bad of ['localhost:443','host.docker.internal:443','gateway:443','127.0.0.1:443',
    '0x7f000001:443','127.1:443','[::1]:443','[::ffff:192.168.0.1]:443','github.com:80',
    'github.com:8091', 'user@github.com:443','github.com/path:443','home.local:443']) {
    assert.equal(await select(bad), undefined)
  }
}
assert.equal(await destination(restricted, [], resolve)('mirror.github.com:443'), undefined)
assert.equal(await destination({mode:'off', domains:[]}, [], resolve)('github.com:443'), undefined)
assert.equal(lookups, 0)
assert.equal(await destination(restricted, [], resolve)('GitHub.com:443'), '140.82.121.3')
assert.equal(lookups, 1)
for (const bad of ['0.0.0.0','127.0.0.1','10.1.1.1','172.31.255.255','192.168.10.42',
  '169.254.169.254','100.64.0.1','198.18.1.2','203.0.113.1','224.0.0.1','255.255.255.255',
  '::1','::ffff:127.0.0.1','168.63.129.16','8.8.8.8']) {
  const select = destination(online, ['8.8.8.8'], async () => ['140.82.121.3',bad])
  assert.equal(await select('github.com:443'), undefined, bad)
}
console.log('OK · public / allowlist / off, blocked addresses, mixed DNS answers, host and ports')
