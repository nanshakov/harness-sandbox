import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readLimits } from '../runtime/limits.mjs'
import { localProjects, state } from './state.mjs'
import { due } from './manager.mjs'
import { operations } from '../panel/actions.mjs'
import { randomUUID } from 'node:crypto'

// Only an explicitly opted-in project enters the Docker path. The CLI
// rechecks eligibility under the same lock used by manual operations.
export function startSchedules(registered=localProjects) {
  let timer, closed = false
  async function poll() {
    try {
      for (const project of await registered()) {
        if (closed || !due(state(project))) continue
        const L = readLimits()
        const op = {id:randomUUID(), project, action:'snapshotCreate', started:Date.now(), code:null, output:''}
        const child = spawn(process.execPath,['manager.mjs','snapshot','scheduled'],{
          cwd:new URL('../',import.meta.url), env:{...process.env,BOX_PROJECT:project},
          stdio:['ignore','pipe','pipe'], windowsHide:true,
        })
        const log = chunk => {
          operations.set(op.id,op)
          op.output = Buffer.from(op.output+chunk).subarray(-L.panelLogKiB*1024).toString('utf8')
        }
        for (const stream of [child.stdout,child.stderr]) stream.setEncoding('utf8').on('data',log)
        try { op.code = (await once(child,'close'))[0] ?? 1 }
        catch (e) { op.code = 1; log(e.message) }
        op.finished = Date.now()
        const done = [...operations.values()].filter(r=>r.code!==null)
        while (done.length > L.panelHistory) operations.delete(done.shift().id)
      }
    } catch (e) { console.error('Расписание снапшотов ·',e.message) }
    finally { if (!closed) timer=setTimeout(poll,interval).unref() }
  }
  const interval = readLimits().snapshotPollSeconds * 1000
  timer=setTimeout(poll,interval).unref()
  return () => { closed=true; clearTimeout(timer) }
}
