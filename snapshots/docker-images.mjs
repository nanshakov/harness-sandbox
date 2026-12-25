import { posix } from 'node:path'
import { readLimits } from '../runtime/limits.mjs'

const block = 512
const {snapshotImageEntries,snapshotImageJsonKiB} = readLimits()
const jsonLimit = snapshotImageJsonKiB * 1024
const digest = /^sha256:[a-f0-9]{64}$/
const configPath = /^(?:blobs\/sha256\/([a-f0-9]{64})|([a-f0-9]{64})\.json)$/
const dockerFields = new Set(['Config', 'RepoTags', 'Layers', 'Parent', 'LayerSources'])
const nameAnnotations = new Set(['io.containerd.image.name', 'org.opencontainers.image.ref.name'])

function requireArchive(condition) {
  if (!condition) throw new Error('images.tar должен содержать образы снимка без тегов в формате Docker')
}

function tarString(bytes) {
  const end = bytes.indexOf(0)
  return bytes.subarray(0, end === -1 ? bytes.length : end).toString('utf8')
}

function tarSize(bytes) {
  if (bytes[0] === 128) {
    let value = 0
    for (const byte of bytes.subarray(1)) value = value * 256 + byte
    return value
  }
  const octal = tarString(bytes).trim()
  requireArchive(/^[0-7]+$/.test(octal))
  return Number.parseInt(octal, 8)
}

async function readAt(file, size, offset) {
  const data = Buffer.alloc(size)
  let total = 0
  while (total < size) {
    const { bytesRead } = await file.read(data, total, size - total, offset + total)
    requireArchive(bytesRead !== 0)
    total += bytesRead
  }
  return data
}

async function tarEntries(file) {
  const { size } = await file.stat()
  const files = new Map()
  let offset = 0
  let count = 0
  while (offset + block <= size) {
    const header = await readAt(file, block, offset)
    if (header.every(byte => byte === 0)) {
      const end = await readAt(file, block, offset + block)
      requireArchive(end.every(byte => byte === 0))
      return files
    }
    // Docker emits ordinary ustar records. Reject extension/link records so
    // a loader cannot reinterpret them as an alternate manifest or tag file.
    const type = header[156]
    requireArchive([0, 48, 53].includes(type) && ++count <= snapshotImageEntries)
    const prefix = header.subarray(257, 263).equals(Buffer.from('ustar\0')) ? tarString(header.subarray(345, 500)) : ''
    const name = tarString(header.subarray(0, 100))
    const raw = prefix ? prefix + '/' + name : name
    const path = posix.normalize(raw).replace(/\/$/, '')
    requireArchive(path && !raw.startsWith('/') && !raw.includes('\\') &&
      !raw.split('/').includes('..') && !files.has(path))
    const length = tarSize(header.subarray(124, 136))
    offset += block
    requireArchive(Number.isSafeInteger(length) && length >= 0 && length <= size - offset && (type !== 53 || length === 0))
    files.set(path, { offset, length, directory: type === 53 })
    offset += Math.ceil(length / block) * block
  }
  requireArchive(false)
}

async function readJson(file, entries, path) {
  const entry = entries.get(path)
  requireArchive(entry && !entry.directory && entry.length <= jsonLimit)
  try {
    const text = (await readAt(file, entry.length, entry.offset)).toString('utf8')
    const parsed = JSON.parse(text)
    rejectDuplicateKeys(text)
    return parsed
  }
  catch { throw new Error('Некорректные метаданные ' + path + ' в images.tar') }
}

function rejectDuplicateKeys(text) {
  const containers = []
  // JSON.parse has checked the grammar. Tokenize strings as a whole so
  // colons and braces inside values cannot be mistaken for syntax.
  for (const match of text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\]]/g)) {
    const token = match[0]
    if (token === '{') containers.push(new Set())
    else if (token === '[') containers.push(null)
    else if (token === '}' || token === ']') containers.pop()
    else if (containers.at(-1)) {
      let end = match.index + token.length
      while (/\s/.test(text.charAt(end)) && end < text.length) end++
      if (text.charAt(end) !== ':') continue
      // Go's JSON decoder also accepts case-insensitive struct keys and
      // merges objects with duplicated keys. Reject the ambiguity here.
      const key = JSON.parse(token).toLowerCase()
      requireArchive(!containers.at(-1).has(key))
      containers.at(-1).add(key)
    }
  }
}

const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function checkAnnotations(object) {
  requireArchive(plainObject(object))
  for (const [name, value] of Object.entries(object)) {
    if (name.toLowerCase() !== 'annotations') continue
    requireArchive(name === 'annotations' && plainObject(value))
    requireArchive(!Object.keys(value).some(key => nameAnnotations.has(key)))
  }
}

export async function assertImageArchive(file, ids) {
  const entries = await tarEntries(file)
  const untagged = new Set()
  const manifest = await readJson(file, entries, 'manifest.json')
  requireArchive(Array.isArray(manifest) && manifest.length > 0)
  for (const item of manifest) {
    requireArchive(plainObject(item) && Object.keys(item).every(key => dockerFields.has(key)))
    requireArchive(item.RepoTags == null || (Array.isArray(item.RepoTags) && item.RepoTags.length === 0))
    const match = typeof item.Config === 'string' && item.Config.match(configPath)
    requireArchive(match && entries.get(item.Config)?.directory === false &&
      Array.isArray(item.Layers) && item.Layers.every(layer => typeof layer === 'string' && entries.get(layer)?.directory === false))
    untagged.add('sha256:' + (match[1] || match[2]))
  }
  if (entries.has('repositories')) {
    const repositories = await readJson(file, entries, 'repositories')
    requireArchive(plainObject(repositories) && Object.keys(repositories).length === 0)
  }
  if (entries.has('oci-layout') || entries.has('index.json')) {
    const layout = await readJson(file, entries, 'oci-layout')
    const index = await readJson(file, entries, 'index.json')
    requireArchive(layout?.imageLayoutVersion === '1.0.0' && plainObject(index) && index.schemaVersion === 2 &&
      Array.isArray(index.manifests) && Object.keys(index).every(key => key === 'manifests' || key.toLowerCase() !== 'manifests'))
    checkAnnotations(index)
    for (const item of index.manifests) {
      checkAnnotations(item)
      requireArchive(typeof item.digest === 'string' && digest.test(item.digest) &&
        entries.get('blobs/sha256/' + item.digest.slice(7))?.directory === false)
      untagged.add(item.digest)
    }
  }
  requireArchive(ids.every(id => untagged.has(id)))
}
