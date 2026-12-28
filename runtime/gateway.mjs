import { customize } from './generation.mjs'
import { L } from './limits.mjs'
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { listen, relay } from './relay.mjs'
import { serveProxy } from './egress.mjs'

// Only this container has a network. Transport WebSocket traffic unchanged.
relay({ host: '0.0.0.0', port: 3082 }, '/links/web/harness.sock')
if (process.env.PYPI_RELAY === '1') {
  serveProxy('/links/pypi/proxy.sock', { mode: 'allowlist', domains: ['pypi.org', 'files.pythonhosted.org'] }, L.gatewayConnections)
}
if (process.env.NPM_RELAY === '1') {
  serveProxy('/links/npm/proxy.sock', { mode: 'allowlist', domains: ['registry.npmjs.org'] }, L.gatewayConnections)
}
if (process.env.HARNESS_NETWORK) {
  serveProxy('/links/egress/proxy.sock', JSON.parse(process.env.HARNESS_NETWORK), L.relayConnections)
}

const server = http.createServer(async (req, res) => {
  const route = req.method + ' ' + req.url
  if (route !== 'GET /v1/models' && route !== 'POST /v1/chat/completions') {
    res.writeHead(403).end()
    return
  }
  let key
  try {
    key = readFileSync('/tmp/strata.key', 'utf8').trim()
  } catch {
    res.writeHead(503).end('Connect Strata from the launcher')
    return
  }
  let body
  const profile=req.headers['x-sandbox-sampling']
  if (profile && req.method==='POST') {
    try { body=await customize(req,profile,L.profileBodyMiB*1024*1024) }
    catch { return res.writeHead(400).end('Invalid generation settings or request size') }
  }
  // Rebuild headers, never follow redirects or accept an upstream URL.
  const headers = { 'content-type': 'application/json' }
  if(process.env.BOX_MODEL_PORT&&req.headers['x-harness-scope'])headers['x-harness-scope']=req.headers['x-harness-scope']
  if (key) headers.authorization = 'Bearer ' + key
  const outbound = http.request({
    hostname: 'host.docker.internal', port: Number(process.env.BOX_MODEL_PORT||8091), method: req.method,
    path: req.url, headers, timeout: (process.env.BOX_MODEL_PORT?7300:L.upstreamSeconds) * 1000,
  }, response => {
    res.writeHead(response.statusCode, {
      'content-type': response.headers['content-type'] || 'application/json',
      'cache-control': 'no-store',
    })
    response.on('error', () => res.destroy())
    response.pipe(res)
  })
  outbound.on('timeout', () => outbound.destroy())
  outbound.on('error', () => {
    if (!res.headersSent) res.writeHead(502).end('Model gateway is unavailable')
    else res.destroy()
  })
  res.on('close', () => outbound.destroy())
  if(body) outbound.end(body)
  else req.pipe(outbound)
})
server.maxConnections = L.gatewayConnections
listen(server, '/links/model/strata.sock')
