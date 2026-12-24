import http from 'node:http'
import net from 'node:net'
import { listen } from './relay.mjs'
import { L } from './limits.mjs'
import { destination } from './network.mjs'

export function serveProxy(socket, policy, limit) {
  const select = destination(policy, JSON.parse(process.env.HOST_IPV4 || '[]'))
  const server = http.createServer((req, res) => res.writeHead(403, { connection: 'close' }).end())
  server.maxConnections = limit
  server.setTimeout(L.upstreamSeconds * 1000)
  server.on('connect', async (req, client, head) => {
    let upstream
    let connected = false
    const reject = status => client.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\n\r\n')
    client.on('error', () => client.destroy())
    client.once('close', () => upstream?.destroy())
    client.setTimeout(L.upstreamSeconds * 1000, () => client.destroy())
    try {
      const address = await select(req.url)
      if (client.destroyed) return
      if (!address) return reject('403 Forbidden')
      upstream = net.createConnection({ host: address, family: 4, port: 443 })
      upstream.setTimeout(L.upstreamSeconds * 1000, () => upstream.destroy(new Error('idle')))
      upstream.on('error', () => {
        if (connected) client.destroy()
        else if (!client.destroyed) reject('502 Bad Gateway')
      })
      upstream.once('connect', () => {
        connected = true
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) upstream.write(head)
        client.pipe(upstream).pipe(client)
      })
    } catch {
      if (!client.destroyed) reject('502 Bad Gateway')
    }
  })
  listen(server, socket)
}
