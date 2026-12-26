// Called locally via docker exec. Never return the DSH login, raw URI or pairing secret.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isIPv4 } from 'node:net'
import { buildPairingUri, parsePairingUri } from '/opt/harness/mobile/node_modules/@dsh-mobile/mobile-remote/lib/relay/pairing.js'
const qr = createRequire('/opt/harness/mobile/package.json')('qrcode')
const origin = 'http://127.0.0.1:3080'
async function run([action, address, port]) {
  const token = readFileSync('/tmp/harness-token', 'utf8').trim()
  const login = await fetch(origin + '/?token=' + encodeURIComponent(token), { redirect: 'manual' })
  const cookie = login.headers.getSetCookie().map(s => s.split(';')[0]).join('; ')
  if (login.status !== 303 || !cookie) throw Error()
  async function call(route, payload) {
    const res = await fetch(origin + '/m/api/relay/' + route, {
      method: payload ? 'POST' : 'GET', redirect: 'error',
      headers: { cookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!res.ok) throw Error()
    const result = await res.json()
    if (!result.ok) throw Error()
    return result
  }
  const state = await call('status')
  if (action === 'revoke') {
    // In 3.8.0 revocation rotates the identity and invalidates ALL paired devices.
    if (!state.devices?.length) throw Error()
    const result = await call('revoke', { id: state.devices[0].id })
    if (!result.revoked || !result.relayKeyRotated || (await call('status')).devices.length) throw Error()
    return { revoked: true }
  }
  const routes = state.ownRoutes
  if (state.enabled !== false || !state.lanNoise || routes.p2p || routes.turn || routes.tunnel.length ||
      routes.lan.length !== 1 || routes.lan[0] !== 'ws://127.0.0.1:3081') throw Error()
  if (action === 'status') return {
    devices: state.devices.map(({ name, lastSeen }) => ({ name, lastSeen })), pending: state.pendingPairings,
  }
  if (action !== 'pair' || !isIPv4(address) || !/^\d+$/.test(port)) throw Error()
  const { uri, expiresAt } = await call('pairing', { mode: 'lan', kind: 'phone' })
  const { relays, tunnel, room, pk, otp, name } = parsePairingUri(uri)
  if (relays.length || tunnel.length) throw Error()
  const link = buildPairingUri({ relays, roomId: room, pcPub: pk, otp, name, lan: ['ws://' + address + ':' + port] })
  return { qr: await qr.toDataURL(link, { width: 512, margin: 4, errorCorrectionLevel: 'M' }), expiresAt }
}
try {
  console.log(JSON.stringify(await run(process.argv.slice(2))))
} catch {
  process.exitCode = 1
}
