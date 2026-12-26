// Gateway stdio bridge for one phone. No TCP listener and no arbitrary HTTP forwarding.
import http from 'node:http'
import { L } from './limits.mjs'

const key = process.argv[2]
if (!/^[\w+/]{22}==$/.test(key)) process.exit(1)
const fail = () => process.exit(1)
const req = http.request({
  socketPath: '/links/web/mobile.sock', path: '/v1/lan', method: 'GET', agent: false,
  headers: { Host: '127.0.0.1:3081', Connection: 'Upgrade', Upgrade: 'websocket',
    'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' },
})
req.once('error', fail).once('response', fail)
req.setTimeout(L.mobileHandshakeSeconds * 1000, fail)
req.once('upgrade', (res, socket, head) => {
  const accept = res.headers['sec-websocket-accept']
  if (res.statusCode !== 101 || !/^[a-zA-Z0-9+/]{27}=$/.test(accept)) fail()
  socket.setTimeout(0)
  process.stdout.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
  if (head.length) process.stdout.write(head)
  process.stdin.once('end', () => socket.destroy())
  socket.once('error', fail).once('close', () => process.stdin.destroy())
  process.stdin.pipe(socket).pipe(process.stdout)
})
req.end()
