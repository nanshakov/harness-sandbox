import { execFile } from 'node:child_process'
import { L } from './limits.mjs'

export const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
export const decode = value => JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))

export function runLocal(request, actor = 'user') {
  if (request.manager === 'apt' && !['list','refresh'].includes(request.action) || request.action === 'rollback')
    throw Error('System changes require host approval')
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ['/opt/box/packages.mjs', encode(request)], {
      cwd: request.box === 'harness' ? '/home/node/workspace' : '/work',
      maxBuffer: L.frameKiB * 1024 + 1,
      timeout: (L.packageSeconds + L.catalogSeconds) * 1000,
      env: {BOX_PACKAGE_ACTOR: actor, ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
        /^(BOX|BOX_LIMITS|BOX_PACKAGE_PROXY|BOX_PYPI_PROXY|PATH|HOME|LANG|VIRTUAL_ENV|PYPI_RELAY|PIP_[A-Z_]+)$/.test(key))) },
    }, (error, stdout) => {
      try { resolve(JSON.parse(stdout)) }
      catch { reject(Error('Package engine unavailable: ' + (error?.code || 'invalid response'))) }
    })
  })
}
