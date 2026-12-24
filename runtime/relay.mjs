import { L } from './limits.mjs'
import net from 'node:net'
import { rmSync } from 'node:fs'

export function listen(server, address) {
  // A killed process may leave a stale socket in the named volume.
  if (typeof address === 'string') rmSync(address, { force: true })
  server.listen(address)
}

export function relay(address, destination) {
  const server = net.createServer(client => {
    const peer = net.createConnection(destination)
    client.on('error', () => peer.destroy())
    peer.on('error', () => client.destroy())
    client.on('close', () => peer.destroy())
    peer.on('close', () => client.destroy())
    client.pipe(peer).pipe(client)
  })
  server.maxConnections = L.relayConnections
  listen(server, address)
}
