import assert from 'node:assert/strict'
import { toolServices } from '../environments.mjs'
import { readLimits } from '../runtime/limits.mjs'

const L = readLimits()
const table = { node: {target: 'node-worker'}, kali: {target: 'kali-worker'}, extra: {image: 'node:24-trixie-slim'} }
const limits = { ...L, toolSeconds: 30, previewKiB: 55, workerMiB: 1560, cpuCores: 1.5 }
const disabled = { mode: 'off', domains: [] }
const { services, volumes } = toolServices(table, limits, disabled)
assert.equal(services.harness.environment.HTTPS_PROXY, undefined)
assert.equal(services.gateway.environment.HARNESS_NETWORK, undefined)
assert.equal(volumes.egress, undefined)
assert.equal(services.harness.environment.TOOL_BOXES, 'node,kali,extra')
assert.equal(Object.keys(volumes).length, 6)
assert.equal(services['extra-tools'].build.args.TOOL_BASE, table.extra.image)
for (const name of Object.keys(table)) {
  const worker = services[name + '-tools']
  assert.equal(worker.mem_limit, '1560m')
  assert.equal(worker.cpus, 1.5)
  assert.deepEqual(worker.volumes, [name + '-rpc:/links/tools', name + '-work:/work'])
  assert.ok(services.harness.volumes.includes(name + '-rpc:/links/tools/' + name + ':ro'))
  assert.ok(services.harness.volumes.includes(name + '-work:/home/node/workspace/tools/' + name))
  assert.equal(services.harness.depends_on[name + '-tools'].condition, 'service_healthy')
}
for (const service of Object.values(services)) {
  const settings = JSON.parse(service.environment.BOX_LIMITS)
  assert.equal(settings.toolSeconds, 30)
  assert.equal(settings.previewKiB, 55)
}
const online = toolServices({ ...table, python: {target:'python-worker', pypi:true} }, limits, { mode: 'public', domains: [] })
assert.ok(online.services['python-tools'].volumes.includes('pypi:/links/pypi:ro'))
assert.deepEqual(online.services.gateway.volumes, ['pypi:/links/pypi', 'egress:/links/egress'])
assert.ok(online.services.harness.volumes.includes('egress:/links/egress:ro'))
assert.equal(online.services.harness.environment.https_proxy, 'http://127.0.0.1:8138')
for (const name of ['node-tools', 'python-tools', 'kali-tools', 'extra-tools']) {
  assert.ok(!online.services[name].volumes.some(v => v.startsWith('egress:')))
  assert.equal(online.services[name].environment.HTTPS_PROXY, undefined)
}
for (const name of ['harness', 'node-tools', 'kali-tools', 'extra-tools']) {
  assert.ok(!online.services[name].volumes.some(v => v.startsWith('pypi:')))
}
const web=toolServices({ui:table.node,api:table.node,chrome:{target:'browser-worker'}},limits,disabled)
assert.equal(web.services['chrome-tools'].environment.BOX_WEB_SOURCES,'ui,api')
for(const source of ['ui','api']){
  assert(web.services[source+'-tools'].volumes.includes(source+'-preview:/links/preview'))
  const mounts=web.services['chrome-tools'].volumes.filter(m=>m.startsWith(source+'-'))
  assert.deepEqual(mounts,[source+'-preview:/links/apps/'+source+':ro'])
  assert(!web.services.harness.volumes.some(m=>m.startsWith(source+'-preview:')))
}
const offline = toolServices({python:{target:'python-worker',pypi:false}}, limits)
assert.equal(offline.volumes.pypi, undefined)
assert.equal(offline.services['python-tools'].environment.PIP_NO_INDEX, '1')
assert.equal(offline.services.gateway.environment.PYPI_RELAY, undefined)
for (const bad of [{list:table.node}, {'../out':table.node}, {x:{image:'x /etc'}}, {x:{target:'harness'}}, {x:{image:'image',target:'node-worker'}},
  {kali: {target:'kali-worker',pypi:true}}, {python: {target:'python-worker',pypi:'false'}}]) {
  assert.throws(() => toolServices(bad))
}
console.log('OK · один Harness, изоляция окружений, глобальные лимиты, доступ Python к PyPI и офлайн-режим')
