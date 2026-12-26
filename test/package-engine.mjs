import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import tls from 'node:tls'
import { tool } from '../runtime/package-engine-io.mjs'
import { runPackages, validatePackageRequest } from '../runtime/packages.mjs'

const box = 'packages-test'
const request = (action, options = {}) => ({ action, box, ...options })
for (const [manager, name] of [
  ['apt', 'git'], ['pip', 'black==25.1.0'], ['npm', '@scope/tool@1.2.3'],
  ['cargo', 'example-tool@1.2.3'], ['go', 'example.com/cli/cmd/cli@v1.2.3'],
]) {
  assert.deepEqual(validatePackageRequest(request('install', { manager, packages: [name] })).packages, [name])
}
for (const [manager, spec] of [
  ['apt', '--reinstall'], ['apt', 'git=1.0'], ['pip', 'tool @ https://example.com/tool.whl'], ['npm', 'file:../../runtime'],
  ['cargo', 'https://example.com'], ['go', '-modfile=foreign.mod'],
]) {
  assert.throws(() => validatePackageRequest(request('install', { manager, packages: [spec] })))
}
assert.throws(() => validatePackageRequest(request('install', { manager: 'pip', packages: ['Foo.Bar', 'foo-bar'] })))
assert.throws(() => validatePackageRequest(request('install', { manager: 'npm', packages: ['one', 'two'] }), { packageBatch: 1 }))
assert.throws(() => validatePackageRequest(request('download', { url: 'http://example.com/file' })))
assert.throws(() => validatePackageRequest(request('download', { url: 'https://127.0.0.1/file' })))
assert.throws(() => validatePackageRequest(request('download', { url: 'https://example.com/file', filename: '../other' })))
assert.throws(() => validatePackageRequest(request('build', { source: 'src/../other', system: 'make', name: 'demo' })))
assert.equal(validatePackageRequest(request('download', { url: 'https://example.com/tool' })).filename, 'tool')
assert.equal(validatePackageRequest(request('rollback', { manager: 'apt' })).manager, 'apt')

async function checkDownload(root, run) {
  const key = join(root, 'test-key.pem')
  const cert = join(root, 'test-cert.pem')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=example.com', '-addext', 'subjectAltName=DNS:example.com', '-keyout', key, '-out', cert],
  { stdio: 'ignore' })
  const ca = tls.getCACertificates('default')
  const certificate = await readFile(cert, 'utf8')
  tls.setDefaultCACertificates([...ca, certificate])
  const origin = https.createServer({ key: await readFile(key), cert: certificate }, (req, res) => {
    if (req.url === '/redirect') res.writeHead(302, { location: '/file' }).end()
    else if (req.url === '/oversized') res.writeHead(200, { 'content-length': 2000000 }).end(Buffer.alloc(2000000))
    else res.end('#!/bin/sh\nprintf downloaded')
  })
  await new Promise(resolve => origin.listen(0, '127.0.0.1', resolve))
  const proxy = http.createServer()
  const sockets = new Set()
  proxy.on('connect', (req, socket, head) => {
    assert.equal(req.url, 'example.com:443')
    assert.equal(head.length, 0)
    const upstream = net.createConnection(origin.address().port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      socket.pipe(upstream).pipe(socket)
    })
    for (const stream of [socket, upstream]) {
      sockets.add(stream)
      stream.on('error', () => { socket.destroy(); upstream.destroy() })
    }
  })
  const path = '/links/egress/proxy.sock'
  await new Promise((resolve, reject) => {
    proxy.once('error', reject)
    proxy.listen(path, resolve)
  })
  process.env.BOX_PACKAGE_PROXY = path
  try {
    const options = { url: 'https://example.com/redirect', filename: 'from-gateway', executable: true }
    const result = await run('download', options)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.ok((await lstat(join(root, result.path))).isFile())
    assert.equal(execFileSync(join(root, 'packages', 'bin', 'from-gateway'), { encoding: 'utf8' }), 'downloaded')
    assert.equal((await run('download', options)).ok, false)
    const large = await run('download', { url: 'https://example.com/oversized' }, { packageDownloadMiB: 1 })
    assert.equal(large.ok, false)
    assert.match(large.error, /size limit/)
    assert.equal((await run('remove', { packages: ['from-gateway'] })).ok, true)
    await assert.rejects(lstat(join(root, result.path)), { code: 'ENOENT' })
  } finally {
    delete process.env.BOX_PACKAGE_PROXY
    tls.setDefaultCACertificates(ca)
    for (const socket of sockets) socket.destroy()
    await Promise.all([new Promise(resolve => proxy.close(resolve)), new Promise(resolve => origin.close(resolve))])
  }
}

if (process.platform === 'linux') {
  const root = await mkdtemp(join(tmpdir(), 'box-packages-test-'))
  const run = (action, options, limits) => runPackages(request(action, options), root, limits)
  try {
    const list = await run('list', { manager: 'apt', packages: ['coreutils'] })
    assert.equal(list.ok, true, JSON.stringify(list))
    if (list.managers.includes('apt')) assert.ok(list.packages.some(row => row.name === 'coreutils' && !row.managed))
    const rejected = await run('download', { url: 'https://example.com/demo' })
    assert.equal(rejected.ok, false)
    assert.match(rejected.error, /gateway/)
    const cache = join(root, '.package-engine', 'cache', 'npm')
    await mkdir(cache)
    await writeFile(join(cache, 'entry'), 'abc')
    assert.equal((await run('list')).cacheBytes, 3)
    assert.equal((await run('clean', { manager: 'npm' })).freedBytes, 3)
    assert.equal((await run('list')).cacheBytes, 0)

    if (await tool('make')) {
      await mkdir(join(root, 'src'))
      await writeFile(join(root, 'src', 'Makefile'), "all:\n\tprintf '#!/bin/sh\\nprintf package-engine' > demo\n\tchmod +x demo\n")
      const options = { system: 'make', source: 'src', name: 'demo' }
      const built = await run('build', options)
      assert.equal(built.ok, true, JSON.stringify(built))
      assert.equal(execFileSync(join(root, built.path), { encoding: 'utf8' }), 'package-engine')
      assert.equal((await run('build', options)).ok, false)
      assert.ok((await run('list')).packages.some(row => row.name === 'demo' && row.managed))
      assert.equal((await run('remove', { packages: ['demo'] })).ok, true)
      await assert.rejects(readFile(join(root, built.path)), { code: 'ENOENT' })
      assert.equal((await run('remove', { packages: ['demo'] })).ok, false)
      const sourceFile = join(root, 'src', 'Makefile')
      await symlink(sourceFile, join(root, built.path))
      assert.equal((await run('build', options)).ok, false)
      assert.match(await readFile(sourceFile, 'utf8'), /chmod/)
    }

    if (process.env.BOX_TEST_OFFLINE_PIP === '1') {
      const pip = { manager: 'pip', packages: ['ruff'] }
      const installed = await run('install', pip)
      assert.equal(installed.ok, true, JSON.stringify(installed))
      assert.ok((await run('list', pip)).packages.some(row => row.managed && row.name === 'ruff'))
      assert.match(execFileSync(join(root, 'packages', 'pip', 'bin', 'ruff'), ['--version'], { encoding: 'utf8' }), /^ruff /)
      assert.equal((await run('update', pip)).ok, true)
      assert.equal((await run('remove', pip)).ok, true)
      assert.equal((await run('list', pip)).packages.some(row => row.managed), false)
    }
    if (process.env.BOX_TEST_DOWNLOAD === '1') await checkDownload(root, run)
    const refreshed = await run('refresh')
    assert.equal(refreshed.history[0].action, 'refresh')
    assert.equal(refreshed.history[0].ok, true)
  } finally { await rm(root, { recursive: true, force: true }) }
}
console.log('package engine: ok')
