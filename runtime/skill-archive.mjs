import { inflateRawSync, crc32 } from 'node:zlib'
import { L } from './limits.mjs'

// Validate every path and decode all members before publishing anything.
export function inspectZip(bytes,limits=L) {
  const fail = message => { throw new Error(message) }
  const check = (ok, message = 'Повреждён каталог ZIP.') => { if (!ok) fail(message) }
  const MiB = 1024 * 1024
  check(bytes.length <= limits.skillZipMiB * MiB, 'Превышен лимит skillZipMiB.')
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const u16 = i => view.getUint16(i, true), u32 = i => view.getUint32(i, true)
  const decode = data => {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(data) }
    catch { fail('Используйте UTF-8 для имён файлов и текста SKILL.md.') }
  }
  const zip64 = 'ZIP64 не поддерживается.'
  const split = 'Многотомные ZIP не поддерживаются.'
  function extra(i, end) {
    while (i < end) {
      check(i + 4 <= end)
      check(u16(i) !== 1, zip64)
      check(u16(i) !== 0x9901, 'Зашифрованный ZIP не поддерживается.')
      check(u16(i) !== 0x7075, 'Используйте ZIP с именами в UTF-8 без альтернативных путей.')
      i += 4 + u16(i + 2)
      check(i <= end)
    }
  }
  let end = bytes.length - 22
  while (end >= Math.max(0, bytes.length - 65557) &&
    (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--
  check(end >= Math.max(0, bytes.length - 65557), 'Выберите корректный ZIP-архив.')
  const count = u16(end + 10), start = u32(end + 16)
  check(count !== 65535 && start !== 0xffffffff && u32(end + 12) !== 0xffffffff &&
    (end < 20 || u32(end - 20) !== 0x07064b50), zip64)
  check(!u16(end + 4) && !u16(end + 6) && u16(end + 8) === count, split)
  check(start + u32(end + 12) === end)
  check(count <= limits.skillFiles*4, 'Слишком много записей ZIP.')
  const records = [], files = [], paths = new Set(), dirs = new Set(), leaves = new Set()
  let total = 0, pos = start, skill
  for (let i = 0; i < count; i++) {
    check(pos + 46 <= end && u32(pos) === 0x02014b50)
    const flags = u16(pos + 8), method = u16(pos + 10)
    const packed = u32(pos + 20), size = u32(pos + 24), local = u32(pos + 42)
    const nameStart = pos + 46, ext = nameStart + u16(pos + 28), comment = ext + u16(pos + 30)
    const next = comment + u16(pos + 32)
    check(next <= end)
    check(!u16(pos + 34), split)
    check(![packed, size, local].includes(0xffffffff), zip64)
    check(!(flags & 0x2041), 'Зашифрованный ZIP не поддерживается.')
    check(method === 0 || method === 8, 'Поддерживаются только ZIP Store и Deflate.')
    check(method !== 0 || size === packed)
    check((total += size) <= limits.skillExtractMiB * MiB, 'Превышен лимит skillExtractMiB.')
    const mode = u32(pos + 38) >>> 28
    check([0, 4, 8].includes(mode), 'Ссылки и специальные файлы запрещены.')
    extra(ext, comment)
    check(ext - nameStart <= 1024, 'Путь в ZIP длиннее 1024 байт.')
    const name = decode(bytes.subarray(nameStart, ext))
    const dir = name.endsWith('/'), path = dir ? name.slice(0, -1) : name
    check(mode !== 4 || dir)
    check(!dir || !size)
    const parts = path.split('/')
    for (const part of parts) {
      check(part && !/[\\:\x00-\x1f<>"|?*]|[. ]$/.test(part) &&
        !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part),
        'В ZIP есть небезопасный путь или недопустимое имя для Windows.')
    }
    const key = path.normalize('NFC').toUpperCase()
    const conflict = 'В ZIP есть повторяющиеся или конфликтующие пути.'
    check(!paths.has(key) && (dir || !dirs.has(key)), conflict)
    paths.add(key)
    for (let j = key.indexOf('/'); j !== -1; j = key.indexOf('/', j + 1)) {
      const parent = key.slice(0, j)
      check(!leaves.has(parent), conflict)
      dirs.add(parent)
    }
    if (!dir) {
      leaves.add(key)
      check(files.push(path) <= limits.skillFiles, 'Превышен лимит skillFiles.')
    }
    check(local + 30 <= start && u32(local) === 0x04034b50)
    const localExt = local + 30 + u16(local + 26), data = localExt + u16(local + 28)
    check(data + packed <= start && u16(local + 6) === flags && u16(local + 8) === method)
    check(decode(bytes.subarray(local + 30, localExt)) === name, 'В ZIP расходятся пути записей.')
    check(u32(local + 18) !== 0xffffffff && u32(local + 22) !== 0xffffffff, zip64)
    if (!(flags & 8)) check(u32(local + 18) === packed && u32(local + 22) === size)
    extra(localExt, data)
    records.push({ name, local, data, size, packed, method, dir, crc:u32(pos+16), end: data + packed })
    if (!dir && parts.at(-1).toUpperCase() === 'SKILL.MD') {
      check(!skill, 'В архиве должен быть ровно один SKILL.md.')
      check(parts.at(-1) === 'SKILL.md' && parts.length <= 2, 'Поместите SKILL.md в корень ZIP или в одну общую папку.')
      check(size <= limits.skillTextKiB*1024, 'Превышен лимит skillTextKiB.')
      skill = { method, data, packed, size, prefix: name.slice(0, -8) }
    }
    pos = next
  }
  check(pos === end)
  check(skill, 'В архиве не найден SKILL.md.')
  records.sort((a, b) => a.local - b.local)
  for (const [i, record] of records.entries()) {
    check(!i || record.local >= records[i - 1].end)
    check(record.name.startsWith(skill.prefix), 'Все файлы должны находиться в общей папке со SKILL.md.')
  }
  const entries = new Map()
  for (const {name,data,packed,size,method,dir,crc} of records) {
    if (dir) continue
    const raw=bytes.subarray(data,data+packed)
    const value=method===8 ? inflateRawSync(raw,{maxOutputLength:Math.max(1,size)}) : raw
    check(value.length===size && crc32(value)===crc,'Повреждён файл ZIP.')
    entries.set(name.slice(skill.prefix.length),value)
  }
  const markdown=entries.get('SKILL.md')
  const lines = decode(markdown).replace(/\r\n/g, '\n').split('\n')
  const stop = lines.indexOf('---', 1)
  check(lines[0] === '---' && stop > 0, 'В SKILL.md нужен YAML-заголовок между строками ---.')
  const fields = new Map()
  let meta = false
  for (const line of lines.slice(1, stop)) {
    if (!line.trim() || /^\s*#/.test(line)) continue
    if (!/^\s/.test(line)) meta = /^metadata:\s*(?:#.*)?$/.test(line)
    const pair = /^(name|description):\s*(.*)$/.exec(line) || (meta && /^ +(version):\s*(.*)$/.exec(line))
    if (!pair) continue
    const key = pair[1]
    let value = pair[2].trim()
    check(!fields.has(key), 'Поле ' + key + ' повторяется.')
    if (value.startsWith('"')) {
      try { value = JSON.parse(value) } catch { fail('Проверьте кавычки поля ' + key + '.') }
    } else if (value.startsWith("'")) {
      check(/^'(?:[^']|'')*'$/.test(value), 'Проверьте кавычки поля ' + key + '.')
      value = value.slice(1, -1).replaceAll("''", "'")
    } else {
      check(!/^[>|#\[{&*!]/.test(value), 'Нужно однострочное значение поля ' + key + '.')
      const comment = value.indexOf(' #')
      if (comment >= 0) value = value.slice(0, comment).trimEnd()
    }
    check(value.trim() && !/[\r\n]/.test(value), 'Нужно однострочное значение поля ' + key + '.')
    fields.set(key, value)
  }
  const name = fields.get('name'), description = fields.get('description')
  check(name && name.length<=64 && !['sandbox','handoff','constructor'].includes(name) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name), 'Поле name должно содержать строчные латинские буквы, цифры и одиночные дефисы между словами.')
  check(description, 'В заголовке SKILL.md необходимо поле description.')
  const body = lines.slice(stop + 1).join('\n').trim()
  check(body, 'Добавьте инструкции после YAML-заголовка SKILL.md.')
  return { entries, name, description, version: fields.get('version') || '1.0.0', body, files: files.map(f => f.slice(skill.prefix.length)) }
}
