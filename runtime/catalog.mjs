import { L } from './limits.mjs'
import { accessSync, constants, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'

const client = fileURLToPath(new URL('./envtool.mjs', import.meta.url))
const read = path => {
  try { return readFileSync(path, 'utf8') } catch { return '' }
}

function packages() {
  // Read metadata only. Running every executable with --help at startup is unsafe.
  const owners = new Map()
  const requested = new Set(read('/opt/packages.txt').split(/\s+/))
  for (const paragraph of read('/var/lib/dpkg/status').split('\n\n')) {
    const field = key => paragraph.match(new RegExp('^' + key + ': (.+)$', 'm'))?.[1]
    if (field('Status') !== 'install ok installed') continue
    const name = field('Package')
    const prefix = '/var/lib/dpkg/info/' + name
    const files = read(prefix + '.list') || read(prefix + ':' + field('Architecture') + '.list')
    const meta = { package: name, version: field('Version'), description: field('Description') }
    for (const path of files.split('\n')) {
      if (/\/s?bin\/[^/]+$/.test(path)) owners.set(path, meta)
    }
  }
  return { owners, requested }
}

export function discover() {
  const { owners, requested } = packages()
  const tools = new Map()
  const featured = []
  const dirs = new Set()
  for (const entry of process.env.PATH.split(':')) {
    if (!isAbsolute(entry)) continue
    let dir
    try { dir = realpathSync(entry) } catch { continue }
    if (dirs.has(dir)) continue
    dirs.add(dir)
    let entries
    try { entries = readdirSync(dir) } catch { continue }
    for (const name of entries.sort()) {
      if (tools.has(name) || !/^[a-zA-Z0-9_+][a-zA-Z0-9_.+-]{0,254}$/.test(name)) continue
      const path = join(dir, name)
      let target
      try {
        target = realpathSync(path)
        if (target === client || !statSync(path).isFile()) continue
        accessSync(path, constants.X_OK)
      } catch { continue }
      const meta = owners.get(path) || owners.get(target) || owners.get(path.replace(/^\/usr\//, '/'))
      // Keep the link name for multicall binaries and alternatives.
      tools.set(name, { name, path, ...meta })
      if (requested.has(meta?.package) || dir.startsWith('/usr/local/')) featured.push(name)
    }
  }
  // The template is a library bundle, not a Debian package. Expose its
  // capabilities to agents searching for a framework instead of a binary.
  if (tools.get('web-init')?.path==='/usr/local/bin/web-init'){
    tools.get('web-init').description='web-init NAME · React, TypeScript, Vite, Fastify API, ESLint, Prettier, Vitest, jsdom and Testing Library. Offline starter in a new directory.'
    if (tools.has('web-preview')) tools.get('web-preview').description='web-preview DIST · Serve a built site on the workspace Unix socket for Chromium. Run in background.'
  }
  const names = [...tools.keys()].sort()
  return { tools, names, featured: featured.sort() }
}

export function search(tools, query) {
  const q = query.trim().toLowerCase()
  const matches = []
  for (const command of tools.values()) {
    const { name, package: pkg, description } = command
    const word = name.toLowerCase()
    const rank = word === q ? 0 : word.startsWith(q) ? 1 : word.includes(q) ? 2 :
      [pkg, description].some(s => s?.toLowerCase().includes(q)) ? 3 : -1
    if (rank !== -1) matches.push({ command, rank })
  }
  matches.sort((a, b) => a.rank - b.rank || a.command.name.localeCompare(b.command.name))
  return { total: matches.length, matches: matches.slice(0, L.searchRows).map(m => m.command) }
}

if (import.meta.main) {
  const { names, tools } = discover()
  const q = process.argv[2]?.trim()
  console.log(JSON.stringify(q ? search(tools, q) : { count: names.length, tools: names }))
}
