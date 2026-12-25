import { parseCleanupArgs } from '../runtime/cleanup.mjs'

// A panel operation lives only in this process. Disk cleanup belongs to the
// Harness scheduler, which can also protect live jobs and forget retry state.
const busy = new Set()

export function parseHostCleanup(scope, args) {
  const options = parseCleanupArgs(scope==='operations' ? 'all' : scope,args)
  return {...options,scope}
}

export async function cleanupProject(project, data, operations, run) {
  if (data.apply !== undefined && typeof data.apply !== 'boolean') throw new Error('Проверьте флаг удаления')
  if (data.days !== undefined && (!Number.isSafeInteger(data.days)||data.days<0)) throw new Error('Задайте целое число дней от нуля')
  const args=[]
  if (data.days!==undefined) args.push('--days',String(data.days))
  if (data.before!==undefined) args.push('--before',data.before)
  if (data.id!==undefined) args.push('--id',data.id)
  if (data.apply) args.push('--apply')
  const {scope,before,id,apply}=parseHostCleanup(data.scope,args)
  if (busy.has(project)) throw new Error('Дождитесь окончания предыдущей очистки')
  if (apply) busy.add(project)
  try {
    let report={scope,before,apply,records:0,jobs:0,history:0,bytes:0,files:0,skipped:0,errors:[]}
    if (scope!=='operations') {
      const flags=['cleanup',scope,'--before',before]
      if (id) flags.push('--id',id)
      if (apply) flags.push('--apply')
      report=JSON.parse(await run(...flags))
      if (report.scope!==scope || report.apply!==apply || !Number.isSafeInteger(report.records)) {
        throw new Error('Обновите образ Harness и запустите проект заново')
      }
    }
    report.operations=0
    report.project=project
    if (scope==='all'||scope==='operations') {
      const cutoff=Date.parse(before)
      for (const [key,op] of operations) {
        if (op.project!==project || (id&&key!==id)) continue
        if (op.code===null || !Number.isFinite(op.finished)) {report.skipped++;continue}
        if (op.finished>cutoff) continue
        if (apply) operations.delete(key)
        report.operations++
        report.records++
      }
    }
    return report
  } finally {if (apply) busy.delete(project)}
}
