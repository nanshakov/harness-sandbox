import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'harness-bind-'))
try {
  const config = join(tmp, 'workspace.local.json')
  process.env.BOX_WORKSPACE_CONFIG = config
  const { mountsFor } = await import('../workspace.mjs')
  const source = join(tmp, 'данные проекта.txt')
  writeFileSync(source, 'sample')
  const set = harness => writeFileSync(config, JSON.stringify({
    lab: { harness },
  }))
  set([{ source, as: 'notes.txt' }, { source: tmp, as: 'output', mode: 'rw' }])
  const actual = mountsFor('lab')
  assert.equal(actual.harness.volumes[0].target, '/home/node/workspace/host/notes.txt')
  assert.equal(actual.harness.volumes[0].read_only, true)
  assert.equal(actual.harness.volumes[0].bind.create_host_path, false)
  assert.equal(actual.harness.volumes[1].read_only, false)
  assert.deepEqual(Object.keys(mountsFor('lab')), ['harness'])
  assert.deepEqual(mountsFor('other'), {})
  for (const invalid of [
    [{ source, as: '../bad' }], [{ source, mode: 'write' }], [{ source, mode: '' }],
    [{ source }, { source }], [{ source: './somewhere' }], [{ source: join(tmp, 'missing') }],
  ]) {
    set(invalid)
    assert.throws(() => mountsFor('lab'))
  }
  console.log('OK · local mounts, project boundaries, modes and target validation')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
