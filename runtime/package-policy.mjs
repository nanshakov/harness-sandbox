import { readFileSync, openSync, closeSync, constants, fstatSync } from 'node:fs'

export const defaults = Object.freeze({install:'auto',download:'auto',build:'auto',remove:'ask',system:'ask',network:false})
export function packagePolicy(value) {
  if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(k=>!Object.hasOwn(defaults,k)))
    throw Error('Некорректная политика установки')
  const result={...defaults,...value}
  for(const [key,mode] of Object.entries(result)){
    const allowed=['system','remove'].includes(key)?['ask','deny']:['ask','deny','auto']
    if(key==='network'?typeof mode!=='boolean':!allowed.includes(mode))throw Error('Недопустимый режим · '+key)
  }
  return result
}
export function decision(request,policy) {
  const {action,manager}=request
  if(action==='create')return policy.system==='deny'?'deny':'ask'
  if(['list','refresh'].includes(action))return 'auto'
  if(['remove','clean'].includes(action)&&policy.remove==='deny')return 'deny'
  if(manager==='apt'||action==='rollback')return policy.system
  if(['remove','clean'].includes(action))return policy.remove
  if(action==='update')return policy.install
  return policy[action] || 'deny'
}

export function draining(path){
  let fd
  try {
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    const stat=fstatSync(fd)
    if(!stat.isFile()||stat.size>4096)return true
    const {until}=JSON.parse(readFileSync(fd,'utf8'))
    return !Number.isSafeInteger(until)||Date.now()<until
  } catch(e){return e.code!=='ENOENT'}
  finally{if(fd!==undefined)closeSync(fd)}
}
