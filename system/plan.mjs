import {createHmac} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {managed,dir,shared,planFor,config} from './host.mjs'

export const composeFile=()=>managed()?'compose.managed.yaml':'compose.yaml'
export function queueKey(key){
  return createHmac('sha256',readFileSync(join(dir,'queue.secret'))).update(key).digest('base64url')
}
export function lookupImage(plan,box,settings){
  const name=plan.images[box]?box:settings?.target?.replace(/-worker$/,'')
  if(!Object.hasOwn(plan.images,name))throw Error('Основа не опубликована · '+box)
  const item=plan.images[name]
  if(settings&&item.config.target!==settings.target)throw Error('Основа не совпадает с шаблоном')
  return item
}
export function resolveImages(graph,project,table){
  const plan=planFor(project)
  const {harness,gateway}=graph.services
  harness.environment.BOX_MOBILE='0'
  harness.environment.BOX_SHARED_SKILLS='1'
  harness.volumes.push({type:'bind',source:shared,target:'/opt/shared-skills',read_only:true,bind:{create_host_path:false}})
  gateway.environment.BOX_MODEL_PORT=String(config().modelPort)
  for(const [service,spec] of Object.entries(graph.services)){
    const box=service.replace(/-tools$/,'')
    const base=lookupImage(plan,box,table[box])
    spec.image=base.image
    spec.pull_policy='never'
    delete spec.build
  }
  return graph
}
