import { constants } from 'node:fs'
import { chmod, copyFile, link, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { binary, bytes, directory, download, erase, execute, httpsUrl, inspect, relay, shorten, tool, within } from './package-engine-io.mjs'

const defaults = { packageSeconds: 240, packageDownloadMiB: 128, packageLogKiB: 16,
  packageHistory: 20, packageBatch: 16, frameKiB: 128, packageListRows: 1000 }
const installedBy = process.env.BOX_PACKAGE_ACTOR === 'agent' ? 'agent' : 'user'
const managers = ['apt', 'pip', 'npm', 'cargo', 'go']
const actions = ['list', 'install', 'update', 'remove', 'download', 'build', 'clean', 'refresh', 'rollback']
const builds = ['cmake', 'make', 'cargo', 'go']
const fields = ['action', 'box', 'manager', 'packages', 'url', 'filename', 'executable', 'source', 'system', 'name']
const safeName = name => typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/.test(name) && !name.endsWith('.')
const boxName = name => typeof name === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(name)
const version = '[0-9][0-9A-Za-z.+_-]{0,62}'
const packagePatterns = {
  apt: /^([a-z0-9][a-z0-9+.-]{1,63})$/,
  pip: new RegExp(`^([a-zA-Z0-9][a-zA-Z0-9._-]{0,127}?)(?:==(${version}))?$`),
  npm: new RegExp(`^((?:@[a-z0-9][a-z0-9._-]{0,63}/)?[a-z0-9][a-z0-9._-]{0,127})(?:@(${version}|latest))?$`),
  cargo: new RegExp(`^([a-zA-Z0-9][a-zA-Z0-9_-]{0,127})(?:@(${version}))?$`),
  go: /^((?:[a-z0-9][a-z0-9-]*\.)+[a-z0-9]+(?:\/[a-zA-Z0-9][a-zA-Z0-9._-]*)+)(?:@(v[0-9][a-zA-Z0-9.+-]{0,127}|latest))?$/,
}

function packageSpec(manager, spec) {
  const parsed = packagePatterns[manager]?.exec(spec)
  if (!parsed) throw new Error('invalid ' + manager + ' package name or version')
  const name = manager === 'pip' ? parsed[1].toLowerCase().replace(/[-_.]+/g, '-') : parsed[1]
  return { name, version: parsed[2] }
}

export const creationBases = Object.freeze(['python', 'node', 'excel', 'office', 'media'])
const reserved = new Set(['harness','gateway','list','search','info','history','logs','help','boxes','run',
  'jobs','status','wait','retry','cancel','cleanup','constructor'])
export const workerName = name => typeof name === 'string' && /^[a-z][a-z0-9-]{0,30}$/.test(name) && !reserved.has(name)

// This descriptor can only be scheduled. It is never executed by a worker.
export function validatePackageRequest(data, limits = defaults) {
  if (data?.action === 'create') {
    const {name, base, purpose, packages = []} = data
    if (data.box !== 'harness' || !creationBases.includes(base) ||
        !workerName(name) || ['browser','kali'].includes(name) ||
        typeof purpose !== 'string' || !purpose.trim() || purpose.length > (limits.argKiB ?? 1)*1024 ||
        /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(purpose) ||
        Object.keys(data).some(k => !['action','box','name','base','purpose','packages'].includes(k)))
      throw Error('Invalid environment name, base or purpose')
    if (!Array.isArray(packages)) throw Error('Invalid package list')
    if (packages.length) validatePackageRequest({action:'install',box:name,manager:'apt',packages},limits)
    return {action:'create',box:'harness',name,base,purpose:purpose.trim(),packages:[...packages]}
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      Object.keys(data).some(key => !fields.includes(key)) || !actions.includes(data.action) ||
      !boxName(data.box) || (data.manager !== undefined && !managers.includes(data.manager))) {
    throw new Error('invalid package request')
  }
  const { action, box, manager, packages = [] } = data
  if (!Array.isArray(packages) || packages.length > (limits.packageBatch ?? defaults.packageBatch) ||
      packages.some(spec => typeof spec !== 'string' || spec.length > 255 || !spec)) {
    throw new Error('invalid package list')
  }
  if (['install', 'update', 'rollback'].includes(action) && !manager) throw new Error('package manager required')
  if (action === 'rollback' && manager !== 'apt') throw new Error('rollback requires apt')
  const packageAction = ['install', 'update', 'remove'].includes(action)
  if (packageAction && !packages.length && !(action === 'update' && manager === 'apt')) throw new Error('package names required')
  if (packages.length && !packageAction && !['list', 'refresh'].includes(action)) throw new Error('unexpected package names')
  const descriptions = packages.map(spec => manager ? packageSpec(manager, spec) : {
    name: safeName(spec) || ['npm', 'go'].some(kind => packagePatterns[kind].exec(spec)?.[1] === spec) ? spec : '',
  })
  if (descriptions.some(spec => !spec.name || (spec.version && !['install', 'update'].includes(action))) ||
      new Set(descriptions.map(spec => spec.name)).size !== descriptions.length) throw new Error('invalid or duplicate package name')
  const request = { action, box, ...(manager ? { manager } : {}), packages: [...packages] }
  const downloadFields = ['url', 'filename', 'executable']
  const buildFields = ['source', 'system', 'name']
  if (action !== 'download' && downloadFields.some(key => data[key] !== undefined)) throw new Error('unexpected download options')
  if (action !== 'build' && buildFields.some(key => data[key] !== undefined)) throw new Error('unexpected build options')
  if (action === 'download') {
    if (manager || (data.executable !== undefined && typeof data.executable !== 'boolean')) throw new Error('invalid download options')
    const url = httpsUrl(data.url)
    if (data.filename !== undefined && !safeName(data.filename)) throw new Error('invalid download filename')
    let filename = data.filename
    if (filename === undefined) {
      filename = decodeURIComponent(url.pathname.split('/').at(-1))
      if (!safeName(filename)) throw new Error('download filename required')
    }
    return { ...request, url: url.href, filename, executable: data.executable ?? false }
  }
  if (action === 'build') {
    if (manager || !builds.includes(data.system) || !safeName(data.name) ||
        typeof data.source !== 'string' || data.source.length > 512 || (data.source !== '.' &&
        !data.source.split('/').every(part => /^[a-zA-Z0-9_][a-zA-Z0-9._ -]{0,127}$/.test(part)))) {
      throw new Error('build requires a relative source directory, build system, and output name')
    }
    return { ...request, source: data.source, system: data.system, name: data.name }
  }
  return request
}

async function load(path) {
  let handle
  try { handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) }
  catch (error) {
    if (error.code === 'ENOENT') return { installed: [], history: [] }
    throw error
  }
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('invalid package state')
    const data = JSON.parse(await handle.readFile('utf8'))
    if (!Array.isArray(data.installed) || !Array.isArray(data.history)) throw new Error('invalid package state')
    for (const row of data.installed) {
      if (!row || !['pip', 'npm', 'cargo', 'go', 'build', 'download'].includes(row.manager) ||
        (row.manager === 'pip' ? row.artifact !== undefined || !packagePatterns.pip.test(row.name) :
          !/^item-[A-Za-z0-9]{6}$/.test(row.artifact) || !Array.isArray(row.links) ||
          row.links.some(link => !safeName(link.name) || !['bin', 'downloads'].includes(link.folder) ||
            typeof link.file !== 'string' || !link.file.split('/').every(part => part && part !== '.' && part !== '..' && !/[\\:]/.test(part))))) {
        throw new Error('invalid managed package record')
      }
    }
    return data
  } finally { await handle.close() }
}

async function save(stateFile, state) {
  const pending = stateFile + '.' + randomUUID()
  await writeFile(pending, JSON.stringify(state), { flag: 'wx', mode: 0o600 })
  try { await rename(pending, stateFile) }
  finally { await unlink(pending).catch(error => { if (error.code !== 'ENOENT') throw error }) }
}

async function owner(pid) {
  try { return (await readFile('/proc/' + pid + '/stat', 'utf8')).split(') ').at(-1).split(' ')[19] }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

async function lock(path) {
  const boot = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8').catch(() => '')).trim() || 'unavailable'
  const token = [boot, process.pid, await owner(process.pid) ?? '0', randomUUID()].join(':')
  try { await symlink(token, path) }
  catch (error) {
    if (error.code !== 'EEXIST') throw error
    const held = await readlink(path)
    const [instance, pid, started] = held.split(':')
    if (!/^\d+$/.test(pid) || !/^\d+$/.test(started) ||
      (instance === boot && (started === '0' || await owner(pid) === started))) throw new Error('another package operation is running')
    if (await readlink(path) !== held) throw new Error('another package operation is running')
    await unlink(path)
    await symlink(token, path)
  }
  return async () => { if (await readlink(path) === token) await unlink(path) }
}

function installedRow(name, version, manager, artifact, links, extra = {}) {
  return { name, version, manager, source: 'managed', managed: true, installedBy, ...(artifact ? { artifact, links } : {}), ...extra }
}

async function optionalRead(path) {
  try { return await readFile(path, 'utf8') }
  catch (error) { if (error.code !== 'ENOENT') throw error; return '' }
}

function baseRow(name, version, manager, bytes) {
  return { name, version, manager, source: 'base', managed: false, ...(bytes ? { bytes } : {}) }
}

async function basePackages() {
  const rows = []
  for (const paragraph of (await optionalRead('/var/lib/dpkg/status')).split('\n\n')) {
    if (!/^Status: install ok installed$/m.test(paragraph)) continue
    const name = /^Package: (.+)$/m.exec(paragraph)?.[1]
    const version = /^Version: (.+)$/m.exec(paragraph)?.[1]
    const size = Number(/^Installed-Size: (\d+)$/m.exec(paragraph)?.[1]) * 1024
    if (name && version) rows.push(baseRow(name, version, 'apt', size))
  }
  const python = await optionalRead('/opt/excel-installed.txt') || await optionalRead('/opt/python-installed.txt')
  for (const line of python.split('\n')) {
    const [name, version] = line.split('==')
    if (name && version) rows.push(baseRow(name, version, 'pip'))
  }
  for (const [file, name] of [
    ['/usr/local/lib/node_modules/npm/package.json', 'npm'],
    ['/opt/harness/node_modules/@deepseek-ai/dsh/package.json', '@deepseek-ai/dsh'],
  ]) {
    const data = await optionalRead(file)
    if (data) rows.push(baseRow(name, JSON.parse(data).version, 'npm'))
  }
  return rows
}

async function visibleManagers() {
  const entries = await Promise.all(Object.entries({ apt: 'dpkg', pip: 'python3', npm: 'npm', cargo: 'cargo', go: 'go' })
    .map(async ([manager, command]) => [manager, await tool(command)]))
  return Object.fromEntries(entries.filter(([, path]) => path))
}

function proxyPath(manager) {
  const egress = process.env.BOX_PACKAGE_PROXY === '/links/egress/proxy.sock' && '/links/egress/proxy.sock'
  const pypi = process.env.BOX_PYPI_PROXY === '/links/pypi/proxy.sock' && '/links/pypi/proxy.sock'
  const npm = process.env.BOX_PACKAGE_PROXY === '/links/npm/proxy.sock' && '/links/npm/proxy.sock'
  if (manager === 'npm') return npm || egress
  return manager === 'pip' ? pypi || egress : egress
}

async function changeLinks(context, row, next) {
  const links = entry => new Map((entry?.links ?? []).map(({ folder, name, file }) => {
    const path = join(context.publicDir, folder, name)
    return [path, { target: join(context.artifacts, entry.artifact, file), hard: folder === 'downloads' }]
  }))
  const publish = (path, item) => item.hard ? link(item.target, path) : symlink(relative(dirname(path), item.target), path)
  async function owned(path, item, entry) {
    if (!item || !entry) return false
    if (!item.hard) return entry.isSymbolicLink() && await readlink(path) === relative(dirname(path), item.target)
    if (!entry.isFile()) return false
    const target = await inspect(item.target)
    return target?.isFile() && entry.dev === target.dev && entry.ino === target.ino
  }
  const current = links(row)
  const replacement = links(next)
  const changed = []
  for (const path of new Set([...current.keys(), ...replacement.keys()])) {
    await directory(context.root, dirname(path))
    const before = current.get(path)
    const entry = await inspect(path)
    if (entry && !await owned(path, before, entry)) {
      if (replacement.has(path)) throw new Error('destination already exists: ' + relative(context.root, path))
      continue
    }
    changed.push({ path, before: entry ? before : undefined, after: replacement.get(path) })
  }
  const applied = []
  try {
    for (const item of changed) {
      if (item.before) await unlink(item.path)
      applied.push(item)
      if (item.after) await publish(item.path, item.after)
    }
    if (row) context.state.installed.splice(context.state.installed.indexOf(row), 1)
    if (next) context.state.installed.unshift(next)
    await save(context.stateFile, context.state)
  } catch (error) {
    if (next && context.state.installed.includes(next)) context.state.installed.splice(context.state.installed.indexOf(next), 1)
    if (row && !context.state.installed.includes(row)) context.state.installed.unshift(row)
    for (const item of applied.reverse()) {
      if (await owned(item.path, item.after, await inspect(item.path))) await unlink(item.path)
      if (item.before && !await inspect(item.path)) await publish(item.path, item.before)
    }
    throw error
  }
  if (row?.artifact) await erase(context.root, join(context.artifacts, row.artifact)).catch(error => context.log(error.message))
}

async function packageLinks(stage, dir) {
  if (!await inspect(join(stage, dir))) return []
  const names = await readdir(join(stage, dir))
  const rows = []
  for (const name of names) {
    if (!safeName(name)) continue
    const file = dir + '/' + name
    if (await binary(stage, join(stage, file))) rows.push({ name, file, folder: 'bin' })
  }
  return rows
}

async function stageItem(context, previous, create) {
  const stage = await mkdtemp(join(context.artifacts, 'item-'))
  try {
    const artifact = relative(context.artifacts, stage)
    const row = await create(stage, artifact)
    row.bytes = await bytes(stage)
    await changeLinks(context, previous, row)
    return row
  } catch (error) {
    await erase(context.root, stage)
    throw error
  }
}

async function pipCommand(context, args, extra = {}) {
  const path = join(context.venv, 'bin', 'python')
  if (!await inspect(path)) {
    await directory(context.root, context.venv)
    await context.command(context.tools.pip, ['-I', '-m', 'venv', context.venv], extra)
  }
  await directory(context.root, join(context.venv, 'bin'), false)
  const target = await realpath(path)
  if (!(await inspect(target))?.isFile() || (!within(context.venv, target) &&
      !['/usr/bin/', '/usr/local/bin/'].some(dir => target.startsWith(dir)))) throw new Error('unsafe Python interpreter')
  return context.command(path, ['-I', '-m', 'pip', '--disable-pip-version-check', '--no-input', ...args], extra)
}

async function pipPackages(context) {
  return JSON.parse(await pipCommand(context, ['list', '--local', '--format=json'], { maxOutput: 512 * 1024 }))
}

async function installPip(context, spec, requested, previous, env) {
  const current = await pipPackages(context)
  if (!previous && current.some(row => packageSpec('pip', row.name).name === spec.name)) {
    throw new Error('Python package already exists in the venv: ' + spec.name)
  }
  const args = ['install', '--only-binary=:all:', '--cache-dir', join(context.cache, 'pip')]
  if (await inspect('/opt/wheels')) args.push('--find-links', '/opt/wheels')
  if (!env.HTTPS_PROXY) args.push('--no-index')
  if (previous) args.push('--upgrade')
  await pipCommand(context, [...args, requested], { env })
  const find = row => packageSpec('pip', row.name).name === spec.name
  let found = (await pipPackages(context)).find(find)
  if (!found && !previous) {
    // A package provided by the base image needs an explicit venv overlay.
    await pipCommand(context, [...args, '--ignore-installed', '--no-deps', requested], { env })
    found = (await pipPackages(context)).find(find)
  }
  if (!found) throw new Error('package was not installed in the venv')
  await changeLinks(context, previous, installedRow(spec.name, found.version, 'pip'))
}

async function installArchive(context, manager, spec, requested, previous, env) {
  return stageItem(context, previous, async (stage, artifact) => {
    let version = spec.version || 'latest'
    if (manager === 'npm') {
      await context.command(context.tools.npm, ['install', '--global', '--prefix', stage, '--cache', join(context.cache, 'npm'),
        '--ignore-scripts', '--no-audit', '--no-fund', '--registry', 'https://registry.npmjs.org', '--', requested], { env })
      const path = join(stage, 'lib', 'node_modules', ...spec.name.split('/'), 'package.json')
      version = JSON.parse(await readFile(path, 'utf8')).version
    } else if (manager === 'cargo') {
      const args = ['install', '--root', stage, '--locked', '--registry', 'crates-io', spec.name]
      if (spec.version) args.push('--version', '=' + spec.version)
      await context.command(context.tools.cargo, args, { env })
      const manifest = JSON.parse(await readFile(join(stage, '.crates2.json'), 'utf8'))
      version = Object.keys(manifest.installs).find(key => key.startsWith(spec.name + ' '))?.split(' ')[1] ?? version
    } else {
      await context.command(context.tools.go, ['install', spec.name + '@' + version], { env: { ...env, GOBIN: join(stage, 'bin') } })
      const file = (await packageLinks(stage, 'bin'))[0]?.file
      if (file) {
        const data = await context.command(context.tools.go, ['version', '-m', join(stage, file)], { maxOutput: 65536 })
        version = /^\s*mod\s+\S+\s+(\S+)/m.exec(data)?.[1] ?? version
      }
    }
    return installedRow(spec.name, version, manager, artifact, await packageLinks(stage, 'bin'))
  })
}

async function applyPackages(context, request) {
  const { action, manager, packages } = request
  if (manager === 'apt') throw new Error('apt operations require the host image builder')
  const base = { ...context.env, PIP_CONFIG_FILE: '/dev/null', NPM_CONFIG_USERCONFIG: '/dev/null', NPM_CONFIG_GLOBALCONFIG: '/opt/box/empty-global.npmrc',
    CARGO_HOME: join(context.cache, 'cargo'), CARGO_REGISTRIES_CRATES_IO_PROTOCOL: 'sparse', CARGO_NET_GIT_FETCH_WITH_CLI: 'true',
    GOENV: 'off', GOWORK: 'off', GOTOOLCHAIN: 'local', GOPROXY: 'https://proxy.golang.org', GONOPROXY: 'none',
    GOSUMDB: 'sum.golang.org', GONOSUMDB: 'none', GOVCS: '*:off',
    GOCACHE: join(context.cache, 'go', 'build'), GOMODCACHE: join(context.cache, 'go', 'mod') }
  if (manager && !context.tools[manager]) throw new Error('package manager is unavailable: ' + manager)
  let network
  const done = []
  try {
    if (action !== 'remove') {
      await directory(context.root, join(context.cache, manager))
      if (manager === 'go') {
        await directory(context.root, base.GOCACHE)
        await directory(context.root, base.GOMODCACHE)
      }
      const socket = proxyPath(manager)
      if (socket) network = await relay(socket, context.signal)
      if (!network && (manager !== 'pip' || !await inspect('/opt/wheels'))) throw new Error('package gateway is disabled')
    }
    const env = { ...base, ...(network ? {
      HTTP_PROXY: network.address, HTTPS_PROXY: network.address, http_proxy: network.address, https_proxy: network.address,
    } : {}) }
    for (const requested of packages) {
      const spec = manager ? packageSpec(manager, requested) : { name: requested }
      const candidates = context.state.installed.filter(row => row.name === spec.name && (!manager || manager === row.manager))
      if (candidates.length > 1) throw new Error('package name is ambiguous: ' + spec.name)
      const previous = candidates[0]
      if (action === 'install' && previous) throw new Error('package is already managed: ' + spec.name)
      if (action !== 'install' && !previous) throw new Error('package is not managed: ' + spec.name)
      if (action === 'remove') {
        if (previous.manager === 'pip') await pipCommand(context, ['uninstall', '--yes', previous.name], { env })
        await changeLinks(context, previous)
      } else if (manager === 'pip') await installPip(context, spec, requested, previous, env)
      else await installArchive(context, manager, spec, requested, previous, env)
      done.push(spec.name)
    }
  } catch (error) {
    if (done.length) context.log('Completed: ' + done.join(', ') + '\n')
    throw error
  } finally { network?.close() }
  return { completed: done }
}

async function locateBinary(stage, name) {
  const candidates = [stage]
  for (const folder of candidates) {
    if (candidates.length > 4096) break
    const direct = join(folder, name)
    if (await binary(stage, direct).catch(error => { if (error.code !== 'EACCES') throw error })) return direct
    for (const child of await readdir(folder, { withFileTypes: true })) {
      if (child.isDirectory() && !child.name.startsWith('.')) candidates.push(join(folder, child.name))
    }
  }
}

async function build(context, request) {
  const { source, system, name } = request
  const cwd = await directory(context.root, join(context.root, source), false)
  if (within(context.store, cwd) || within(context.publicDir, cwd) || within(context.venv, cwd)) {
    throw new Error('invalid package source directory')
  }
  const command = await tool(system)
  if (!command) throw new Error('build system is unavailable: ' + system)
  return stageItem(context, undefined, async (stage, artifact) => {
    const output = join(stage, 'output')
    await mkdir(output)
    const path = context.env.PATH + ':' + join(context.publicDir, 'bin')
    const cmd = (args, env = {}) => context.command(command, args, { cwd, env: { ...context.env, PATH: path, ...env } })
    if (system === 'cmake') {
      await cmd(['-S', cwd, '-B', output, '-DCMAKE_BUILD_TYPE=Release'])
      await cmd(['--build', output])
    } else if (system === 'make') {
      await cmd([])
    } else if (system === 'cargo') {
      await cmd(['build', '--offline', '--locked', '--release', '--target-dir', output, '--bin', name], {
        CARGO_HOME: join(context.cache, 'cargo'),
      })
    } else {
      await cmd(['build', '-o', join(output, name), '.'], {
        GOENV: 'off', GOWORK: 'off', GOTOOLCHAIN: 'local', GOPROXY: 'off', GOSUMDB: 'off',
        GOCACHE: join(context.cache, 'go', 'build'), GOMODCACHE: join(context.cache, 'go', 'mod'),
      })
    }
    const file = system === 'make' ?
      await binary(cwd, join(cwd, name)) || await binary(cwd, join(cwd, 'bin', name)) || await binary(cwd, join(cwd, 'build', name)) :
      await locateBinary(output, name)
    if (!file) throw new Error('build output was not found: ' + name)
    await copyFile(file, join(stage, name), constants.COPYFILE_EXCL)
    await chmod(join(stage, name), 0o755)
    await erase(context.root, output)
    return installedRow(name, '', 'build', artifact, [{ name, file: name, folder: 'bin' }], { system, origin: source })
  })
}

async function view(context, request) {
  const { manager, packages } = request
  const base = await basePackages()
  const registered = context.state.installed.map(({ artifact, links, ...row }) => row)
  const names = new Set(packages.map(name => manager ? packageSpec(manager, name).name : name))
  const rows = [...registered, ...base].filter(row => (!manager || manager === row.manager) &&
    (!names.size || names.has(row.manager === 'pip' ? packageSpec('pip', row.name).name : row.name)))
  return {
    packages: rows.slice(0, context.limits.packageListRows), totalPackages: rows.length, managers: Object.keys(context.tools),
    cacheBytes: await bytes(context.cache),
    installedBytes: await bytes(context.artifacts) + await bytes(context.venv),
    history: context.state.history,
  }
}

export async function runPackages(data, root, overrides = {}) {
  if (data?.action === 'create') throw Error('Owner approval in the host panel is required')
  const limits = { ...defaults, ...overrides }
  const request = validatePackageRequest(data, limits)
  const { action, box, manager, packages } = request
  const reply = { ok: false, box, action }
  const signal = AbortSignal.timeout(limits.packageSeconds * 1000)
  const maxLog = limits.packageLogKiB * 1024
  let logText = ''
  const log = chunk => { logText = shorten(logText + chunk.toString(), maxLog) }
  let release
  try {
    root = await realpath(root)
    const store = await directory(root, join(root, '.package-engine'))
    release = await lock(join(store, 'operation-lock'))
    const cache = await directory(root, join(store, 'cache'))
    const publicDir = join(root, 'packages')
    const artifacts = await directory(root, join(publicDir, '.managed'))
    const home = await directory(root, join(store, 'home'))
    const temp = await directory(root, join(store, 'tmp'))
    const venv = process.env.VIRTUAL_ENV === '/work/.venv' && root === '/work' ? '/work/.venv' : join(publicDir, 'pip')
    const stateFile = join(store, 'state.json')
    const state = await load(stateFile)
    const tools = await visibleManagers()
    const env = { PATH: '/usr/local/bin:/usr/bin:/bin:/usr/local/go/bin:/usr/local/cargo/bin:/opt/box',
      HOME: home, LANG: 'C.UTF-8', TMPDIR: temp, XDG_CACHE_HOME: cache, GIT_ALLOW_PROTOCOL: '' }
    const command = (path, args, options = {}) => execute(path, args, { cwd: home, env, signal, log, ...options })
    const context = { root, publicDir, venv, store, artifacts, cache, stateFile, state, limits, signal, env, tools, command, log }
    let details
    try {
      if (action === 'list' || action === 'refresh') details = await view(context, request)
      else if (action === 'clean') {
        const target = manager ? join(cache, manager) : cache
        const freedBytes = await bytes(target)
        await erase(root, target)
        details = { freedBytes }
      } else if (action === 'download') {
        const socket = proxyPath()
        if (!socket) throw new Error('package gateway is disabled')
        const { filename, executable, url } = request
        if (state.installed.some(row => row.manager === 'download' && row.name === filename) ||
            await inspect(join(publicDir, 'downloads', filename)) || (executable && await inspect(join(publicDir, 'bin', filename)))) {
          throw new Error('download destination already exists')
        }
        const row = await stageItem(context, undefined, async (stage, artifact) => {
          const links = [{ name: filename, file: filename, folder: 'downloads' }]
          if (executable) links.push({ name: filename, file: filename, folder: 'bin' })
          await download(httpsUrl(url), socket, join(stage, filename), executable, limits.packageDownloadMiB * 1024 * 1024, signal)
          return installedRow(filename, '', 'download', artifact, links, { origin: httpsUrl(url).origin })
        })
        details = { path: 'packages/downloads/' + row.name, bytes: row.bytes }
      } else if (action === 'build') {
        if (state.installed.some(row => row.manager === 'build' && row.name === request.name)) throw new Error('build destination already exists')
        const row = await build(context, request)
        details = { path: 'packages/bin/' + row.name, bytes: row.bytes }
      } else details = await applyPackages(context, request)
      Object.assign(reply, details, { ok: true })
    } catch (error) { reply.error = signal.aborted ? 'package operation timed out' : shorten(error.message, 512) }
    if (action !== 'list') {
      state.history = [{ time: new Date().toISOString(), action, installedBy, manager: manager ?? null,
        packages: action === 'build' ? [request.name] : action === 'download' ? [request.filename] : packages, ok: reply.ok,
        ...(reply.error ? { error: reply.error } : {}), ...(logText ? { log: logText } : {}) },
      ...state.history].slice(0, limits.packageHistory)
      await save(stateFile, state)
      if (action === 'refresh' && reply.ok) reply.history = state.history
    }
  } catch (error) { Object.assign(reply, { ok: false, error: shorten(error.message, 512) }) }
  finally { if (release) await release().catch(error => log(error.message)) }
  if (logText) reply.log = logText
  return reply
}

function frame(reply, limit) {
  const serialize = () => JSON.stringify(reply)
  let data = serialize()
  if (Buffer.byteLength(data) <= limit) return data
  if (reply.log) reply.log = shorten(reply.log, Math.floor(limit / 8))
  if (reply.history) reply.history = reply.history.map(({ log, ...entry }) => entry)
  data = serialize()
  while (Buffer.byteLength(data) > limit && reply.packages?.length) {
    reply.packages.length = Math.floor(reply.packages.length * 0.8)
    data = serialize()
  }
  while (Buffer.byteLength(data) > limit && reply.history?.length) {
    reply.history.length = Math.floor(reply.history.length * 0.8)
    data = serialize()
  }
  return data
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const box = process.env.BOX || 'harness'
  let request
  let reply
  let frameKiB = defaults.frameKiB
  try {
    const limits = JSON.parse(process.env.BOX_LIMITS || '{}')
    frameKiB = limits.frameKiB ?? frameKiB
    const input = process.argv[2]
    if (!input || input.length > 32768 || !/^[a-zA-Z0-9_-]+$/.test(input)) throw new Error('invalid package request')
    request = JSON.parse(Buffer.from(input, 'base64url').toString('utf8'))
    if (request?.box !== box) throw new Error('invalid package target')
    reply = await runPackages(request, box === 'harness' ? '/home/node/workspace' : '/work', limits)
  } catch (error) {
    reply = { ok: false, box, action: actions.includes(request?.action) ? request.action : null, error: shorten(error.message, 512) }
  }
  process.stdout.write(frame(reply, frameKiB * 1024) + '\n')
  if (!reply.ok) process.exitCode = 1
}
