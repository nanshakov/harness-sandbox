import http from 'node:http'
import { existsSync } from 'node:fs'

const worker = process.argv[2] === 'worker'
if (!worker && (!existsSync('/tmp/harness-token') || !existsSync('/tmp/environment-plugin.json') || !existsSync('/tmp/harness-spaces.sock'))) process.exit(1)
http.get(worker
  ? { socketPath: '/links/tools/rpc.sock', path: '/tools' }
  : { host: '127.0.0.1', port: 3080, path: '/' },
res => process.exit(res.statusCode < 500 ? 0 : 1)).on('error', () => process.exit(1))
