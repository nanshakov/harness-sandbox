// This function runs inside the local Node base image. Docker supplies just
// one named volume so Compose bind mounts and socket volumes are out of scope.
export function archiveVolume() {
  const { closeSync, constants, lstatSync, openSync, readFileSync, readdirSync } = require('node:fs')
  const { spawn } = require('node:child_process')
  const { finished } = require('node:stream/promises')
  const { once } = require('node:events')
  const [target, flags] = process.argv.slice(1)
  const { cache, chats, history, recordBytes } = JSON.parse(flags)
  const root = '/snapshot'
  const journal = 'workspace/.envtool'
  const credentialNames = new Set([
    '.aws', '.azure', '.credentials.yaml', '.credentials.yml', '.credentials.json', '.docker',
    '.git-credentials', '.gnupg', '.kube', '.netrc', '.npmrc', '.pypirc', '.ssh', 'auth.json',
    'browser-cookies.local.json', 'cookies.json', 'cookies.sqlite', 'credentials.json',
    'credentials.yaml', 'credentials.yml', 'harness-token', 'pip.conf', 'strata.key',
  ])
  const cacheNames = new Set(['.cache', '.npm', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache'])
  const privateConfig = new Set(['.config/gh', '.config/gcloud', '.config/pip', '.config/rclone'])
  const dshPaths = [
    ...(chats ? ['.dsh/sessions', '.dsh/storages/session_projcache'] : []),
    ...(cache ? ['.dsh/cache'] : []),
  ]
  const idShape = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
  const callFile = new RegExp('^\\d{13}-(' + idShape + ')\\.json$')
  const jobFile = new RegExp('^(' + idShape + ')\\.json$')
  const callStream = new RegExp('^(' + idShape + ')\\.(?:stdout|stderr)$')
  const terminalStates = new Set(['success', 'failed', 'cancelled', 'timeout', 'interrupted'])
  const completedCalls = new Set()
  const completedJobs = new Set()

  function record(path, shape) {
    const name = path.slice(path.lastIndexOf('/') + 1)
    const id = name.match(shape)?.[1]
    if (!id) return
    const full = root + '/' + path
    const info = lstatSync(full)
    if (!info.isFile() || info.size > recordBytes) return
    const fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const row = JSON.parse(readFileSync(fd, 'utf8'))
      return row?.id === id && Number.isInteger(row.exitCode) ? row : undefined
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    } finally { closeSync(fd) }
  }

  function readJournal() {
    const workspace = lstatSync(root + '/workspace', { throwIfNoEntry: false })
    if (!workspace?.isDirectory() || !lstatSync(root + '/' + journal, { throwIfNoEntry: false })?.isDirectory()) return
    const jobs = journal + '/jobs'
    if (lstatSync(root + '/' + jobs, { throwIfNoEntry: false })?.isDirectory()) {
      for (const name of readdirSync(root + '/' + jobs)) {
        const row = record(jobs + '/' + name, jobFile)
        if (row && terminalStates.has(row.state)) completedJobs.add(name)
      }
    }
    for (const name of readdirSync(root + '/' + journal)) {
      const row = record(journal + '/' + name, callFile)
      if (row && (!Object.hasOwn(row, 'workerId') || completedJobs.has(row.id + '.json'))) {
        completedCalls.add(row.id)
      }
    }
  }

  function wanted(path, name, info) {
    if (!info.isDirectory() && !info.isFile() && !info.isSymbolicLink()) return false
    const basename = name.toLowerCase()
    if (credentialNames.has(basename) || /^(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$|\.env(?:$|\.(?!example$|sample$|template$)))/.test(basename) ||
        /\.(?:key|p12|pfx)$/.test(basename) || privateConfig.has(path.replace(/^\.home\//, ''))) return false
    if (!cache && cacheNames.has(basename)) return false
    if (target !== 'harness') return path !== '.tmp'

    if (['workspace/host', 'workspace/tools'].includes(path)) return false
    if (path === '.dsh' || path.startsWith('.dsh/')) {
      // Traverse only allowed DSH trees. Profiles, settings, credentials,
      // authentication state and unrelated plugin stores stay outside.
      return !info.isSymbolicLink() && dshPaths.some(allowed =>
        path === allowed || path.startsWith(allowed + '/') || (info.isDirectory() && allowed.startsWith(path + '/')))
    }
    if (path === journal || path.startsWith(journal + '/')) {
      if (!history || info.isSymbolicLink()) return false
      if (path === journal || path === journal + '/jobs') return info.isDirectory()
      if (!info.isFile()) return false
      const suffix = path.slice(journal.length + 1)
      if (suffix.startsWith('jobs/')) return completedJobs.has(suffix.slice(5))
      if (suffix.includes('/')) return false
      return suffix === '.gitignore' || completedCalls.has(suffix.match(callFile)?.[1] ?? suffix.match(callStream)?.[1])
    }
    return true
  }

  async function main() {
    if (target === 'harness' && history) readJournal()
    const child = spawn('tar', [
      '--create', '--gzip', '--file=-', '--format=posix', '--numeric-owner',
      '--pax-option=delete=atime,delete=ctime', '--directory=' + root,
      '--no-recursion', '--null', '--verbatim-files-from', '--files-from=-',
    ], { stdio: ['pipe', 'inherit', 'inherit'] })
    // Buffer paths preserve arbitrary Linux filename bytes, including names
    // that are not valid UTF-8. Decode only for path selection.
    async function add(path) {
      if (!child.stdin.write(Buffer.concat([path, Buffer.from([0])]))) await once(child.stdin, 'drain')
    }
    async function collect(parent, decoded) {
      for (const name of readdirSync(Buffer.concat([Buffer.from(root + '/'), parent]), { encoding: 'buffer' })) {
        const path = Buffer.concat([parent, Buffer.from('/'), name])
        const full = Buffer.concat([Buffer.from(root + '/'), path])
        const basename = name.toString()
        const relative = decoded ? decoded + '/' + basename : basename
        const info = lstatSync(full)
        if (!wanted(relative, basename, info)) continue
        await add(path)
        if (info.isDirectory()) await collect(path, relative)
      }
    }

    const complete = once(child, 'close').then(([code]) => {
      if (code !== 0) throw new Error('tar завершился с кодом ' + code)
    })
    const drained = finished(child.stdin)
    const input = (async () => {
      const source = Buffer.from('.')
      await add(source)
      await collect(source, '')
      child.stdin.end()
    })()
    // Killing tar on a failed walk makes both promises settle.
    try { await Promise.all([input, complete, drained]) }
    catch (error) {
      child.stdin.destroy()
      child.kill()
      throw error
    }
  }

  main().catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
