#!/usr/local/bin/node
import { cpSync, mkdirSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

const [folder,...rest]=process.argv.slice(2)
if(folder==='--help'){
  console.log('web-init NAME — new React + TypeScript + Vite + Vitest project, ready offline')
  console.log('npm --prefix NAME run check  ·  npm --prefix NAME run preview (background)')
  process.exit(0)
}
if(!folder || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(folder) || rest.length){
  console.error('Use web-init NAME with a new directory name (letters, digits, _ or -)')
  process.exit(2)
}
const dest=resolve(folder)
try{
  mkdirSync(dest,{mode:0o700})
  // Keep the relative .bin links local to this project's own dependencies.
  for (const entry of readdirSync('/opt/react')) {
    cpSync('/opt/react/'+entry,resolve(dest,entry),{recursive:true,verbatimSymlinks:true,force:false,errorOnExist:true})
  }
  console.log('Created '+dest+' · npm --prefix '+folder+' run check')
}catch(e){
  console.error(e.code==='EEXIST'?'Directory already exists. Choose a new name.':e.message)
  process.exitCode=1
}
