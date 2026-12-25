import http from 'node:http'
import { readFileSync } from 'node:fs'

const req = http.request({ socketPath:'/tmp/browser-admin.sock', method:'POST', path:'/' + process.argv[2] }, res => {
  if (res.statusCode !== 200) process.exitCode = 1
  res.pipe(process.stdout)
})
req.on('error', () => { console.error('Browser control unavailable'); process.exitCode = 1 })
req.end(readFileSync(0))
