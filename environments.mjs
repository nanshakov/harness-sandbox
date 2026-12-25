import { readLimits } from './runtime/limits.mjs'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { networkInterfaces } from 'node:os'
import { networkPolicy } from './runtime/network.mjs'

export function readNetwork() {
  const file = resolve(import.meta.dirname, process.env.BOX_NETWORK || 'network.json')
  return networkPolicy(JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')))
}

export function environments() {
  const path = resolve(import.meta.dirname, process.env.BOX_ENVIRONMENTS || 'environments.json')
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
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
  const services = { harness, gateway: resources(L, 'gateway') }
  const volumes = {}
  for (const [box, options] of Object.entries(table)) {
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(box) ||
      ['harness', 'gateway', 'list', 'search', 'info', 'history', 'logs', 'help', 'boxes', 'run', 'jobs', 'status', 'wait', 'retry', 'cancel', 'cleanup'].includes(box) ||
      !options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).filter(key => key !== 'pypi').length !== 1 ||
      ('pypi' in options && (options.target !== 'python-worker' || typeof options.pypi !== 'boolean'))) {
      throw new Error('Проверьте окружение ' + box + ' в environments.json')
    }
    const { target, image } = options
    let build
    if (typeof target === 'string' && ['node-worker','kali-worker','python-worker','browser-worker'].includes(target)) {
      build = { context: '.', target }
    } else if (typeof image === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.:_/@-]+$/.test(image)) {
      build = { context: '.', target: 'external-worker', args: { TOOL_BASE: image } }
    } else throw new Error('Ожидается target node-worker, kali-worker, python-worker, browser-worker или image для ' + box)
    const service = box + '-tools'
    const rpc = box + '-rpc'
    const work = box + '-work'
    volumes[rpc] = {}
    volumes[work] = {}
    const config = resources(L, 'worker', image || target === 'python-worker' ? '/opt/box/node' : 'node')
    config.environment.BOX = box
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
    if (target === 'python-worker') {
      if (options.pypi) config.environment.PIP_PROXY = 'http://127.0.0.1:8137'
      else config.environment.PIP_NO_INDEX = '1'
    }
    if (options.pypi === true) {
      // Only explicitly enabled Python workers get this socket.
      volumes.pypi = {}
      services.gateway.environment.PYPI_RELAY = '1'
      services.gateway.volumes = ['pypi:/links/pypi']
      services[service].environment.PYPI_RELAY = '1'
      services[service].volumes.push('pypi:/links/pypi:ro')
      services[service].depends_on = { gateway: { condition: 'service_started' } }
    }
    harness.depends_on[service] = { condition: 'service_healthy' }
    harness.volumes.push(rpc + ':/links/tools/' + box + ':ro', work + ':/home/node/workspace/tools/' + box)
  }
  const network = networkPolicy(policy)
  const gateway = services.gateway
  if (process.platform === 'linux') gateway.extra_hosts = ['host.docker.internal:host-gateway']
  gateway.environment.HOST_IPV4 = JSON.stringify(Object.values(networkInterfaces()).flat()
    .filter(n => n.family === 'IPv4').map(n => n.address).sort())
  harness.environment.HARNESS_NETWORK = JSON.stringify(network)
  if (network.mode !== 'off') {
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
