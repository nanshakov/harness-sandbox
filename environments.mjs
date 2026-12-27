import {managed,planFor,config} from './system/host.mjs'
import {resolveImages} from './system/plan.mjs'
import { readLimits } from './runtime/limits.mjs'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { networkInterfaces } from 'node:os'
import { networkPolicy } from './runtime/network.mjs'
import { enableRouting, routingEnabled } from './routing.mjs'
import { creationBases, workerName } from './runtime/packages.mjs'
import { applyVolumes, state } from './snapshots/state.mjs'
import { policies } from './package-settings.mjs'

export function readNetwork() {
  const file = resolve(import.meta.dirname, process.env.BOX_NETWORK || 'network.json')
  return networkPolicy(JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')))
}

const builderTargets = creationBases.map(base => base + '-worker')
const workerTargets = [...builderTargets, 'kali-worker', 'browser-worker']

export function environments(project) {
  const path = resolve(import.meta.dirname, process.env.BOX_ENVIRONMENTS || 'environments.json')
  const plan=managed()&&project?planFor(project):null
  const table = plan?Object.fromEntries(plan.tools.map(box=>[box,plan.images[box].config])):JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
  if (project) {
    for (const [box, config] of Object.entries(state(project).environments ?? {})) {
      if (Object.hasOwn(table, box) && table[box].target !== config.target)
        throw Error('Конфликт имён окружений проекта и общей конфигурации · ' + box)
      table[box] = config
    }
  }
  if(managed()){
    const policy=readNetwork()
    for(const entry of Object.values(table)){
      if(entry.pypi && (policy.mode==='off'||policy.mode==='allowlist'&&!['pypi.org','files.pythonhosted.org'].every(domain=>policy.domains.includes(domain))))entry.pypi=false
    }
  }
  return table
}

function resources(L, role, binary = 'node') {
  const agent = role === 'harness'
  const flags = agent ? 'exec' : 'noexec'
  const service = {
    mem_limit: L[role + 'MiB'] + 'm', cpus: L.cpuCores, pids_limit: L.pids,
    tmpfs: ['/tmp:rw,' + flags + ',nosuid,nodev,size=' + L.tmpMiB + 'm,mode=1777'],
    environment: { BOX_LIMITS: JSON.stringify(L) },
    logging: { driver: 'json-file', options: { 'max-size': L.dockerLogMiB + 'm', 'max-file': String(L.dockerLogFiles) } },
  }
  if (role !== 'gateway') service.healthcheck = {
    test: ['CMD', binary, '/opt/box/ready.mjs', ...(agent ? [] : ['worker'])],
    interval: L.healthSeconds + 's', timeout: L.healthTimeoutSeconds + 's', retries: L.healthRetries,
    start_interval: L.healthInitialSeconds + 's', start_period: L.healthStartupSeconds + 's',
  }
  return service
}

export function toolServices(table, L = readLimits(), policy = readNetwork()) {
  if (!table || typeof table !== 'object' || Array.isArray(table)) throw new Error('Проверьте environments.json')
  const names = Object.keys(table)
  const harness = { ...resources(L, 'harness'), depends_on: {}, volumes: [] }
  harness.environment.TOOL_BOXES = names.join(',')
  harness.environment.BOX_APT_TARGETS = names.filter(box =>
    builderTargets.includes(table[box]?.target)).join(',')
  const services = { harness, gateway: resources(L, 'gateway') }
  const volumes = {}
  for (const [box, options] of Object.entries(table)) {
    if (!workerName(box) ||
      !options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).filter(key => key !== 'pypi').length !== 1 ||
      ('pypi' in options && (!['python-worker','excel-worker'].includes(options.target) || typeof options.pypi !== 'boolean'))) {
      throw new Error('Проверьте окружение ' + box + ' в environments.json')
    }
    const { target, image } = options
    let build
    if (typeof target === 'string' && workerTargets.includes(target)) {
      build = { context: '.', target }
    } else if (typeof image === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.:_/@-]+$/.test(image)) {
      build = { context: '.', target: 'external-worker', args: { TOOL_BASE: image } }
    } else throw new Error('Ожидается встроенный target или image для ' + box)
    const service = box + '-tools'
    const rpc = box + '-rpc'
    const work = box + '-work'
    volumes[rpc] = {}
    volumes[work] = {}
    const python = ['python-worker','excel-worker'].includes(target)
    const config = resources(L, 'worker', image || python ? '/opt/box/node' : 'node')
    config.environment.BOX = box
    config.environment.BOX_PROFILE = target || 'external'
    services[service] = {
      ...config,
      extends: { file: 'worker.yaml', service: 'worker' },
      build,
      volumes: [rpc + ':/links/tools', work + ':/work'],
    }
    if (target === 'browser-worker') {
      const browser = services[service]
      browser.tmpfs = ['/tmp:rw,noexec,nosuid,nodev,size=' + L.browserTmpMiB + 'm,mode=1777']
      browser.shm_size = L.browserShmMiB + 'm'
      browser.environment.HOME = '/tmp/browser'
      if (policy.mode !== 'off') {
        browser.environment.BROWSER_PROXY = '1'
        browser.volumes.push('egress:/links/egress:ro')
        browser.depends_on = { gateway: { condition: 'service_started' } }
      }
    }
    if (python) {
      if (options.pypi) config.environment.PIP_PROXY = 'http://127.0.0.1:8137'
      else config.environment.PIP_NO_INDEX = '1'
    }
    if (options.pypi === true) {
      // Only explicitly enabled Python workers get this socket.
      volumes.pypi = {}
      services.gateway.environment.PYPI_RELAY = '1'
      services.gateway.volumes = ['pypi:/links/pypi']
      services[service].environment.PYPI_RELAY = '1'
      services[service].environment.BOX_PYPI_PROXY = '/links/pypi/proxy.sock'
      services[service].volumes.push('pypi:/links/pypi:ro')
      services[service].depends_on = { gateway: { condition: 'service_started' } }
    }
    harness.depends_on[service] = { condition: 'service_healthy' }
    harness.volumes.push(rpc + ':/links/tools/' + box + ':ro', work + ':/home/node/workspace/tools/' + box)
  }
  // The browser receives a separate read-only preview socket directory per Node
  // worker. Neither the worker RPC channel nor its project files are mounted.
  const browsers=Object.keys(table).filter(name=>table[name].target==='browser-worker')
  const sources=Object.keys(table).filter(name=>table[name].target==='node-worker')
  if(browsers.length && sources.length){
    for(const source of sources){
      const worker=services[source+'-tools']
      const volume=source+'-preview'
      volumes[volume]={}
      worker.volumes.push(volume+':/links/preview')
      worker.environment.BOX_WEB_PREVIEW='1'
      for(const browser of browsers){
        const chromium=services[browser+'-tools']
        chromium.volumes.push(volume+':/links/apps/'+source+':ro')
        chromium.environment.BOX_WEB_SOURCES=sources.join(',')
      }
    }
  }
  const network = networkPolicy(policy)
  const gateway = services.gateway
  if (process.platform === 'linux') gateway.extra_hosts = ['host.docker.internal:host-gateway']
  gateway.environment.HOST_IPV4 = JSON.stringify(Object.values(networkInterfaces()).flat()
    .filter(n => n.family === 'IPv4').map(n => n.address).sort())
  harness.environment.HARNESS_NETWORK = JSON.stringify(network)
  if (network.mode !== 'off') {
    harness.environment.BOX_PACKAGE_PROXY = '/links/egress/proxy.sock'
    volumes.egress = {}
    gateway.environment.HARNESS_NETWORK = JSON.stringify(network)
    ;(gateway.volumes ??= []).push('egress:/links/egress')
    harness.volumes.push('egress:/links/egress:ro')
    const proxy = 'http://127.0.0.1:8138'
    const bypass = '127.0.0.1,localhost,::1'
    Object.assign(harness.environment, {
      HTTPS_PROXY: proxy, https_proxy: proxy, NO_PROXY: bypass, no_proxy: bypass, NODE_USE_ENV_PROXY: '1',
    })
  }
  return { services, volumes }
}

// Only the host chooses which sockets each worker can see. A general
// worker proxy never widens the global network policy.
export function projectServices(project,table=environments(project),added=state(project).environments??{}){
  const network=readNetwork()
  const graph=toolServices(table,{...readLimits(),...(managed()?config().memory:{})},network)
  graph.services.harness.environment.BOX_MOBILE = '1'
  const rules=policies(project,table)
  graph.services.harness.environment.BOX_PACKAGE_POLICIES=JSON.stringify(rules)
  for(const [box,policy] of Object.entries(rules)){
    if(box==='harness'||network.mode==='off')continue
    const service=graph.services[box+'-tools']
    if(policy.network){
      service.volumes.push('egress:/links/egress:ro')
      service.environment.BOX_PACKAGE_PROXY='/links/egress/proxy.sock'
    }else if(!Object.hasOwn(added,box) && table[box].target==='node-worker' &&
      (network.mode==='public'||network.domains.includes('registry.npmjs.org'))){
      const gateway=graph.services.gateway
      if(!graph.volumes.npm){
        graph.volumes.npm={}
        gateway.volumes.push('npm:/links/npm')
        gateway.environment.NPM_RELAY='1'
      }
      service.volumes.push('npm:/links/npm:ro')
      service.environment.BOX_PACKAGE_PROXY='/links/npm/proxy.sock'
    }else continue
    service.depends_on={gateway:{condition:'service_started'}}
  }
  return managed()?resolveImages(graph,project,table):graph
}

// Both CLI startup and Builder must attach the same project volumes, mounts and routing.
export function composePlan(project, {action='up', table=environments(project), additions, mounts} = {}) {
  const graph = projectServices(project, table, additions)
  if (['up','config'].includes(action) && routingEnabled(project)) enableRouting(graph,table)
  if (action !== 'build') applyVolumes(graph, project)
  if (mounts?.harness) graph.services.harness.volumes.push(...mounts.harness.volumes)
  return graph
}
