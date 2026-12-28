import {requireThat} from './db.mjs'

const allowed=new Set([
  'llmCatalog','llmChoose',
  'overview','operation','start','stop','apply','open','tools','blocks','spaces',
  'jobs','history','run','status','search','packages','browserAction','cancel','retry',
  'logs','stdout','stderr','jobStatus','cleanup','settings','save',
  'packageInfo','packagePolicy','packageRun','packageDecide','packageProfile',
  'snapshotList','snapshotCreate','snapshotRestore','snapshotDelete','snapshotProtect',
  'snapshotPolicy','snapshotPrune','snapshotEstimate','snapshotPrunePreview','snapshotRollback'
])
export function owned(user,project){
  requireThat(user.project&&user.project===project,'Нет такого проекта',404)
  return user.project
}
export function authorize(user,data){
  const key=owned(user,data.project)
  const {action}=data
  requireThat(allowed.has(action))
  if(action==='settings'||action==='save')requireThat(data.key==='routing')
  if(action==='spaces')requireThat(data.input?.action!=='inbox')
  if(action==='packagePolicy')requireThat(!data.policy?.network,'Сетевые права задаёт администратор')
  if(action.startsWith('snapshot'))requireThat(!data.images,'В серверном режиме снимки содержат только данные')
  return key
}
