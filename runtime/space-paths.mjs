import { lstatSync, realpathSync, mkdirSync, symlinkSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'

export const home = '/home/node/workspace'
export const area = home + '/spaces'
export const validKey = key => typeof key === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(key)
export const validSession = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
export function suffix(key){
  if (key === undefined || key === '') return ''
  if (!validKey(key)) throw Error('Invalid workspace key')
  return '/spaces/' + key
}

export function spaceOf(path) {
  if (!path?.startsWith(area+'/')) return ''
  const key=path.slice(area.length+1).split('/')[0]
  if (!validKey(key)) throw Error('Invalid workspace directory')
  return key
}

// All paths used as shared roots are actual directories. Only the small shortcuts
// under tools/ may be links, and they must point to the matching worker mount.
export function directory(path, create=false){
  if (create && !lstatSync(path,{throwIfNoEntry:false})) {
    try { mkdirSync(path,{mode:0o700}) } catch(e){if(e.code!=='EEXIST')throw e}
  }
  if (!lstatSync(path).isDirectory() || realpathSync(path)!==path) throw Error('Unsafe workspace directory')
  return path
}
export function workerPath(key, root='/work', create=false){
  if (!key) return root
  const path=root+suffix(key)
  directory(root+'/spaces',create)
  return directory(path,create)
}
// The workspace key has already been validated by workerPath on both ends.
export function previewName(root){
  if(root==='/work')return 'root.sock'
  const key=root.slice('/work/spaces/'.length)
  if(!validKey(key) || root!=='/work/spaces/'+key)throw Error('Invalid preview path')
  return 'ws-'+key+'.sock'
}

export function prepare(key, boxes, create=false) {
  if (!validKey(key))throw Error('Invalid workspace key')
  const root=workerPath(key,home,create)
  for(const name of ['inputs','work','results','tools'])directory(join(root,name),true)
  for(const box of boxes){
    const dest=workerPath(key,home+'/tools/'+box,true)
    const link=root+'/tools/'+box
    if(!lstatSync(link,{throwIfNoEntry:false})) {
      try {symlinkSync(dest,link)} catch(e){if(e.code!=='EEXIST')throw e}
    }
    if(readlinkSync(link)!==dest)throw Error('Invalid worker shortcut: '+box)
  }
  return root
}
