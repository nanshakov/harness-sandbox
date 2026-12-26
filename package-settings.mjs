import { resolve,join } from 'node:path'
import { projectPattern,read,write } from './snapshots/state.mjs'
import { packagePolicy } from './runtime/package-policy.mjs'

const settings=project=>{
  if(typeof project!=='string'||!projectPattern.test(project)) throw Error('Некорректный проект')
  return join(resolve(import.meta.dirname,process.env.BOX_PACKAGE_STATE||'.local/packages'),project,'policy.json')
}
export function policies(project,table){
  const values=read(settings(project),{})
  return Object.fromEntries(['harness',...Object.keys(table).filter(b=>table[b].target!=='browser-worker')].map(box=>
    [box,packagePolicy(Object.hasOwn(values,box)?values[box]:{})]))
}
export function savePolicy(project,table,box,policy){
  const current=policies(project,table)
  if(!Object.hasOwn(current,box)) throw Error('Нет такого окружения')
  const value=packagePolicy(policy)
  write(settings(project),{...read(settings(project),{}),[box]:value})
  return {policy:value}
}
