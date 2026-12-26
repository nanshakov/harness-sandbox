import http from 'node:http'
import { BlockList, isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readLimits } from '../runtime/limits.mjs'

const exec = promisify(execFile)
const privateRanges = new BlockList()
privateRanges.addSubnet('10.0.0.0', 8)
privateRanges.addSubnet('172.16.0.0', 12)
privateRanges.addSubnet('192.168.0.0', 16)
const local = ip => isIPv4(ip) && privateRanges.check(ip)
function interfaces() {
  return Object.entries(networkInterfaces()).flatMap(([name, entries]) => entries
    .filter(x => !x.internal && local(x.address) && x.cidr)
    .map(x => ({ name, address: x.address, prefix: Number(x.cidr.split('/')[1]) }))
    .filter(x => x.prefix >= 1 && x.prefix <= 32))
}
export function localPeer({ address, prefix }, ip) {
  if (!local(address) || !local(ip)) return false
  const subnet = new BlockList()
  subnet.addSubnet(address, prefix)
  return subnet.check(ip)
}
async function plugin(name, op, ...args) {
  const limits = readLimits()
  try {
    const { stdout } = await exec('docker', ['exec', name + '-harness-1', 'node', '/opt/box/mobile-command.mjs', op, ...args],
      { timeout: limits.statusSeconds * 1000, windowsHide: true, maxBuffer: limits.frameKiB * 1024 })
    return JSON.parse(stdout)
  } catch {
    throw Error('DSH Mobile не ответил. Проверьте запуск проекта и обновите образы Harness и шлюза.')
  }
}

// A restart or snapshot restore must require an explicit new network grant.
async function runningInstance(name, L) {
  try {
    const { stdout } = await exec('docker', ['inspect', '--type', 'container',
      '--format', '{{.Id}} {{.State.Running}} {{.State.StartedAt}}', name + '-gateway-1', name + '-harness-1'],
      { timeout: L.statusSeconds * 1000, windowsHide: true })
    const rows = stdout.trim().split(/\r?\n/)
    if (rows.length === 2 && rows.every(row => /^[a-f0-9]{64} true /.test(row))) return stdout
  } catch {}
  throw Error('Запустите проект и проверьте состояние шлюза')
}

function listen(name, instance, nic, L, stop) {
  const sockets = new Set()
  let attempts = []
  const gateway = instance.split(' ')[0]
  const fresh = () => interfaces().some(x => x.name === nic.name && x.address === nic.address && x.prefix === nic.prefix)
  const timeout = L.mobileHandshakeSeconds * 1000
  const server = http.createServer((req, res) => res.writeHead(404, { Connection: 'close' }).end())
  server.maxConnections = L.mobileConnections
  server.headersTimeout = timeout
  server.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(timeout, () => socket.destroy())
    if (!localPeer(nic, socket.remoteAddress) || !fresh()) socket.destroy()
  })
  server.on('connect', (_, socket) => socket.destroy())
  server.on('upgrade', async (req, socket, head) => {
    const h = req.headers
    const key = h['sec-websocket-key']
    // No browser origins, cookies, forwarded headers, destination selection or raw HTTP.
    if (socket.destroyed || req.method !== 'GET' || req.url !== '/v1/lan' ||
        h.host !== nic.address + ':' + L.mobilePort || h.origin !== undefined ||
        h.upgrade?.toLowerCase() !== 'websocket' || h['sec-websocket-version'] !== '13' ||
        !/^[a-zA-Z0-9+/]{22}==$/.test(key)) return socket.destroy()
    const now = Date.now()
    attempts = attempts.filter(time => now - time < timeout)
    if (attempts.length >= L.mobileConnections) return socket.destroy()
    attempts.push(now)
    if (await runningInstance(name, L).catch(() => null) !== instance) return stop()
    if (socket.destroyed) return
    const child = spawn('docker', ['exec', '-i', gateway, 'node', '/opt/box/mobile-pipe.mjs', key],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    const timer = setTimeout(() => socket.destroy(), timeout)
    child.stdout.once('data', () => { clearTimeout(timer); socket.setTimeout(0) })
    child.on('error', () => socket.destroy())
    child.stdin.on('error', () => socket.destroy())
    child.stdout.on('error', () => socket.destroy())
    child.once('close', () => socket.destroy())
    socket.once('close', () => {
      clearTimeout(timer)
      child.stdin.end()
      if (child.exitCode === null) child.kill()
    })
    if (head.length) child.stdin.write(head)
    socket.pipe(child.stdin)
    child.stdout.pipe(socket)
  })
  return new Promise((resolve, reject) => {
    const failed = () => reject(Error('Не удалось открыть выбранный адрес. Проверьте интерфейс и mobilePort.'))
    server.once('error', failed)
    server.listen({ host: nic.address, port: L.mobilePort, exclusive: true }, () => {
      server.off('error', failed).on('error', stop)
      let checking = false
      const check = setInterval(async () => {
        if (checking) return
        checking = true
        if (!fresh() || await runningInstance(name, L).catch(() => null) !== instance) stop()
        checking = false
      }, L.panelRefreshSeconds * 1000)
      resolve(() => {
        clearInterval(check)
        server.close()
        for (const socket of sockets) socket.destroy()
      })
    })
  })
}

// Listener lifetime is scoped to the authenticated local panel. Never auto-select a NIC.
export function mobileAccess() {
  let active, busy = false, disposed = false
  function disable() {
    active?.close()
    active = undefined
  }
  async function handle(project, name, { op, address, confirm }) {
    if (disposed || busy) throw Error('Дождитесь завершения операции DSH Mobile')
    if (op !== 'status' && confirm !== true) throw Error('Подтвердите действие')
    busy = true
    try {
      if (op === 'status') {
        const state = await plugin(name, 'status').catch(e => ({ error: e.message, devices: [] }))
        return { ...state, interfaces: interfaces(), port: readLimits().mobilePort,
          listener: active && { project: active.project, address: active.address, port: active.port } }
      }
      if (active && active.project !== project) throw Error('Сначала выключите доступ в проекте ' + active.project)
      if (op === 'disable') {
        disable()
        return { disabled: true }
      }
      if (op === 'revoke') {
        disable()
        return await plugin(name, 'revoke')
      }
      if (op === 'enable' && !active) {
        const nic = interfaces().find(x => x.address === address)
        if (!nic) throw Error('Выберите частный IPv4 рабочего интерфейса')
        await plugin(name, 'status')
        const L = readLimits()
        const instance = await runningInstance(name, L)
        const close = await listen(name, instance, nic, L, () => {
          if (active?.close === close) disable()
        })
        active = { project, address, port: L.mobilePort, close }
        if (disposed) disable()
        return { enabled: !!active }
      }
      if (op === 'pair' && active) {
        const listener = active
        const result = await plugin(name, 'pair', listener.address, String(listener.port))
        if (listener !== active || !/^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(result.qr) ||
            !Number.isSafeInteger(result.expiresAt)) throw Error('Запросите новый QR-код')
        return { qr: result.qr, expiresAt: result.expiresAt }
      }
      throw Error('Проверьте состояние мобильного доступа')
    } finally { busy = false }
  }
  return { handle, close() { disposed = true; disable() } }
}
