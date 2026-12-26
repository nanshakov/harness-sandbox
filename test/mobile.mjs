// Explicit NIC required. Two disposable containers without a network or a model.
// See the DSH Mobile section in the guide for optional test dependencies.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { localPeer, mobileAccess } from '../panel/mobile.mjs'
import { readLimits } from '../runtime/limits.mjs'
import { dispatch } from '../panel/actions.mjs'

const address = process.argv[2]
assert(address, 'Pass the private IPv4 to test as an explicit argument')
const require = createRequire(new URL('../.local/mobile/package.json', import.meta.url))
const { PNG } = require('pngjs')
const jsQR = require('jsqr')
const base = dirname(require.resolve('@dsh-mobile/mobile-remote/package.json'))
const lib = file => import(pathToFileURL(join(base, 'lib/relay', file + '.js')))
const { parsePairingUri } = await lib('pairing')
const { connectPhone } = await lib('phone')
const { x25519Generate } = await lib('crypto')

const subnet = { address: '192.168.10.11', prefix: 24 }
assert(localPeer(subnet, '192.168.10.21'))
for (const ip of ['192.168.11.21', '127.0.0.1', '8.8.8.8', '::1']) assert(!localPeer(subnet, ip))
const limits = readLimits()
const project = 'phone-' + randomUUID().slice(0, 8)
const name = 'harness-sandbox-' + project
const prefix = process.env.TEST_IMAGE_PREFIX || 'harness-sandbox-'
const access = mobileAccess()
const call = (op, extra = {}) => dispatch({ project, action: 'mobile', op, confirm: true, ...extra }, null, access)
const docker = (...args) => execFileSync('docker', args, { windowsHide: true, encoding: 'utf8' }).trim()
const ids = []
const volume = name + '-web'
let phone
try {
  docker('volume', 'create', volume)
  for (const service of ['harness', 'gateway']) {
    ids.push(docker('run', '-d', '--pull=never', '--network', 'none', '--name', name + '-' + service + '-1',
      '--init', '--read-only', '--tmpfs', '/tmp:rw,exec,nosuid,nodev,mode=1777',
      '-v', volume + ':/links/web' + (service === 'gateway' ? ':ro' : ''), '-v', '/home/node', '-v', '/links/model',
      '-e', 'BOX_MOBILE=1', '-e', 'MODEL_ID=offline', '-e', 'TOOL_BOXES=', '-e', 'DSH_TELEMETRY_DISABLED=1',
      '-e', 'BOX_LIMITS=' + JSON.stringify(limits), prefix + service))
  }
  const until = Date.now() + limits.loginSeconds * 1000
  let state
  do {
    await sleep(500)
    state = await call('status')
  } while (state.error && Date.now() < until)
  assert(!state.error, state.error)
  assert(!state.listener && !state.pending && !state.devices.length)
  await assert.rejects(call('enable', { address, confirm: false }))
  await assert.rejects(call('enable', { address: '0.0.0.0' }))
  await assert.rejects(call('pair'))
  await call('enable', { address })
  const dest = address + ':' + state.port
  for (const path of ['/', '/m/api/relay/status', '/api', '/v1/lan']) {
    const res = await fetch('http://' + dest + path)
    assert.equal(res.status, 404)
  }
  const { qr, expiresAt } = await call('pair')
  assert(expiresAt > Date.now())
  const image = PNG.sync.read(Buffer.from(qr.split(',')[1], 'base64'))
  const link = parsePairingUri(jsQR(image.data, image.width, image.height).data)
  assert.deepEqual(link.lan, ['ws://' + dest])
  assert(!link.relays.length && !link.tunnel.length)
  const options = { relayUrl: link.lan[0], room: link.room, pcPub: link.pk, device: x25519Generate(), lan: true, name: 'Test phone' }
  phone = await connectPhone({ ...options, otp: link.otp })
  const paired = await call('status')
  assert.equal(paired.devices.length, 1)
  assert.equal(paired.pending, 0)
  await call('disable')
  await Promise.race([phone.closed, sleep(5000, null, { ref: false }).then(() => assert.fail('Phone still connected'))])
  await assert.rejects(fetch('http://' + dest + '/'))
  await call('enable', { address })
  phone = await connectPhone(options)
  assert.equal(phone.state, 'open')
  await call('revoke')
  const after = await call('status')
  assert(!after.error && !after.listener && !after.devices.length && !after.pending)
  console.log('DSH Mobile OK · local QR · native LAN session · disconnect · reconnect · revoke all')
} finally {
  phone?.close()
  access.close()
  for (const id of ids.reverse()) docker('rm', '-fv', id)
  docker('volume', 'rm', volume)
}
