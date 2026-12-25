import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanup, parseCleanupArgs } from '../runtime/cleanup.mjs'

const temp = await mkdtemp(join(tmpdir(),'envtool-cleanup-'))
const folder = join(temp,'.envtool')
const jobs = join(folder,'jobs')
const start = '2020-06-05T00:00:00.000Z'
const stop = '2020-06-05T01:00:00.000Z'
const before = '2020-06-06T00:00:00.000Z'
const recent = '2020-06-07T00:00:00.000Z'
const retries = new Map()
const pending = new Map()
const removing = new Set()
const state = {pending,retries,removing}
const statusPath = id => join(jobs,id + '.json')
const journalPath = id => join(folder,Date.parse(start) + '-' + id + '.json')
const outputPath = id => join(folder,id + '.stdout')
const json = (path, data) => writeFile(path, JSON.stringify(data))
const present = path => access(path)
const absent = path => assert.rejects(access(path), {code:'ENOENT'})

async function invocation({state, exitCode = 0, incomplete, finishedAt = stop, modified = stop, logs = true} = {}) {
  const id = randomUUID()
  if (state) await json(statusPath(id), {id,state,finishedAt})
  if (logs) {
    const journal = {id, box:'python', tool:'python', startedAt:start, exitCode, incomplete}
    if (state) journal.workerId = randomUUID()
    await json(journalPath(id), journal)
    await utimes(journalPath(id),new Date(start),new Date(modified))
    await writeFile(outputPath(id),'stdout')
    await writeFile(join(folder,id + '.stderr'),'stderr')
  }
  return id
}

function options(scope, ...args) {
  return parseCleanupArgs(scope,['--before',before,...args])
}

try {
  await mkdir(jobs,{recursive:true})
  assert.throws(() => parseCleanupArgs('unknown', []), /Expected cleanup/)
  assert.throws(() => options('all','--id','../other'), /Invalid job ID/)
  assert.throws(() => options('all','--days','1.5'), /whole/)
  assert.throws(() => options('all','--days','99999999999'), /out of range/)
  assert.throws(() => parseCleanupArgs('all',['--before','2020-02-31T00:00:00Z']), /ISO/)
  assert.equal(options('all','--days','0').before,before)
  assert.equal(options('all','--days','1').before,before)

  const background = await invocation({state:'success'})
  const interrupted = await invocation({state:'interrupted',exitCode:null})
  const cancelled = await invocation({state:'cancelled',logs:false})
  const foreground = await invocation()
  const incomplete = await invocation({exitCode:126,incomplete:true})
  const active = await invocation({state:'running',exitCode:null})
  const queued = await invocation({state:'queued',logs:false})
  const cancelling = await invocation({state:'cancelling',exitCode:null})
  const liveForeground = await invocation({exitCode:null})
  const liveInScheduler = await invocation({state:'success'})
  const newBackground = await invocation({state:'success',finishedAt:recent})
  const newForeground = await invocation({modified:recent})
  const orphan = randomUUID()
  await writeFile(outputPath(orphan),'unconfirmed')
  await writeFile(join(folder,'personal.txt'),'unknown file')
  const nonRegular = await invocation()
  await rm(outputPath(nonRegular))
  await mkdir(outputPath(nonRegular))
  retries.set(background,{tool:'python'})
  retries.set(cancelled,{tool:'python'})
  pending.set(liveInScheduler,{})

  const preview = await cleanup(folder,options('all'),state)
  assert.deepEqual(Object.keys(preview),['scope','apply','before','records','jobs','history','bytes','files','skipped','errors'])
  assert.equal(preview.records,4)
  assert.equal(preview.jobs,3)
  assert.equal(preview.history,3)
  assert.equal(preview.files,12)
  assert.equal(preview.errors.length,1)
  assert.ok(preview.bytes > 0)
  await present(statusPath(background))
  await present(outputPath(foreground))
  assert.ok(retries.has(background))

  const logs = await cleanup(folder,options('history','--apply','--id',background.toUpperCase()),state)
  assert.equal(logs.records,1)
  assert.equal(logs.jobs,0)
  assert.equal(logs.history,1)
  assert.equal(logs.files,3)
  await present(statusPath(background))
  await absent(journalPath(background))
  assert.ok(retries.has(background))

  const applied = await cleanup(folder,options('jobs','--apply'),state)
  assert.equal(applied.jobs,3)
  assert.equal(applied.history,1)
  assert.equal(applied.files,6)
  assert.equal(applied.records,3)
  assert.equal(retries.size,0)
  assert.equal(removing.size,0)
  await absent(statusPath(background))
  await absent(statusPath(interrupted))
  await absent(statusPath(cancelled))
  await absent(outputPath(interrupted))
  await present(journalPath(foreground))

  const rest = await cleanup(folder,options('all','--apply'),state)
  assert.equal(rest.records,1)
  assert.equal(rest.history,1)
  assert.equal(rest.files,3)
  assert.equal((await cleanup(folder,options('all','--apply'),state)).records,0)
  await absent(outputPath(foreground))
  for (const id of [incomplete,liveForeground,newForeground,active,cancelling,nonRegular]) await present(journalPath(id))
  for (const id of [active,queued,cancelling,liveInScheduler,newBackground]) await present(statusPath(id))
  await present(outputPath(orphan))
  await present(join(folder,'personal.txt'))

  const outside = join(temp,'outside')
  const linkedRoot = join(temp,'linked','.envtool')
  await mkdir(outside)
  await mkdir(join(temp,'linked'))
  await symlink(outside,linkedRoot,process.platform === 'win32' ? 'junction' : 'dir')
  const unsafe = await cleanup(linkedRoot,options('all','--apply'),state)
  assert.equal(unsafe.files,0)
  assert.equal(unsafe.errors.length,1)
  await rm(jobs,{recursive:true})
  await symlink(outside,jobs,process.platform === 'win32' ? 'junction' : 'dir')
  const unsafeJobs = await cleanup(folder,options('all','--apply'),state)
  assert.equal(unsafeJobs.files,0)
  assert.equal(unsafeJobs.errors.length,1)
} finally {
  await rm(temp,{recursive:true,force:true})
}
console.log('OK · cleanup preview, apply, scopes, cutoff, protected records, retries and directory links')
