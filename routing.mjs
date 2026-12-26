import { resolve } from 'node:path'
import { projectPattern, read, write } from './snapshots/state.mjs'

export function routingPath(project){
  if(!projectPattern.test(project))throw Error('Проверьте имя проекта')
  return resolve(import.meta.dirname,process.env.BOX_ROUTING_DIR||'.local/worker-routing','project-'+project+'.json')
}
export function routingEnabled(project){
  const value=read(routingPath(project),false)
  if(typeof value!=='boolean')throw Error('Режим маршрутизации должен быть true или false')
  return value
}
export function setRouting(project,enabled){
  if(typeof enabled!=='boolean')throw Error('Укажите режим маршрутизации')
  write(routingPath(project),enabled)
}

export function enableRouting(graph,table){
  const service=graph.services.harness
  // An old image must fail explicitly instead of silently ignoring the switch.
  service.command=['/opt/box/worker-guard','/usr/local/bin/node','/opt/box/agent.mjs']
  service.labels={...service.labels,'io.harness.worker-routing':'strict'}
  service.environment.ROUTING_NODE_BOXES=Object.keys(table).filter(b=>table[b].target==='node-worker').join(',')
}
