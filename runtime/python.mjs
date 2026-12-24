import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { relay } from './relay.mjs'

const venv = process.env.VIRTUAL_ENV
if (!existsSync(venv + '/pyvenv.cfg')) {
  execFileSync('/usr/local/bin/python3.11', ['-I', '-m', 'venv', '--system-site-packages', venv], {
    stdio: 'inherit',
  })
}
if (process.env.PYPI_RELAY === '1') {
  const proxy = new URL(process.env.PIP_PROXY)
  relay({ host: '127.0.0.1', port: Number(proxy.port) }, '/links/pypi/proxy.sock')
}
await import('./worker.mjs')
