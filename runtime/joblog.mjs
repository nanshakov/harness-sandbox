import { L } from './limits.mjs'
import { open, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { request } from './rpc.mjs'

const previewBytes = L.previewKiB * 1024
const channels = ['stdout', 'stderr']

// Keep raw bytes in the caller's persistent volume. Only the small JSON summary
// is sent to the model. Backpressure from writes also limits the RPC reader.
export async function runLogged(folder, peer, tool, job, file) {
  let metadata, journal, final
  const files = {}
  const previews = {}
  async function record(event) {
    if (event.start && !metadata) {
      const { id, box, startedAt, timeoutSeconds } = event.start
      if (box !== peer || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid response')
      metadata = { id, box, tool, file, startedAt, timeoutSeconds, exitCode: null }
      journal = folder + '/' + Date.now() + '-' + id + '.json'
      for (const name of channels) {
        const path = folder + '/' + id + '.' + name
        files[name] = await open(path, 'wx', 0o600)
        metadata[name + 'Path'] = path
        metadata[name + 'Bytes'] = 0
        previews[name] = Buffer.alloc(0)
      }
      await writeFile(journal, JSON.stringify(metadata), { mode: 0o600, flag: 'wx' })
    } else if (metadata && !final && channels.includes(event.channel)) {
      const name = event.channel
      const bytes = Buffer.from(event.data, 'base64')
      await files[name].appendFile(bytes)
      metadata[name + 'Bytes'] += bytes.length
      if (previews[name].length < previewBytes) {
        previews[name] = Buffer.concat([previews[name], bytes.subarray(0, previewBytes - previews[name].length)])
      }
    } else if (metadata && !final && Number.isInteger(event.end?.exitCode)) {
      final = event.end
    } else throw new Error('Invalid worker output record')
  }
  try {
    await request(peer, '/run/' + tool, job, record)
    if (!final) throw new Error('Incomplete output from worker')
  } catch (error) {
    if (!metadata || !journal || !files.stderr) throw error
    final = { exitCode: 126, error: 'Output interrupted: ' + error.message, incomplete: true }
  } finally {
    await Promise.all(Object.values(files).map(handle => handle.close()))
  }
  const result = { ...metadata, ...final }
  for (const name of channels) {
    result[name] = previews[name].toString('utf8')
    result[name + 'Preview'] = result[name + 'Bytes'] > previewBytes
  }
  await writeFile(journal, JSON.stringify(result), { flag: constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW })
  return result
}
