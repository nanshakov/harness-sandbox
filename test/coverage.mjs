// Usage and scope: docs/Testing.md. No live model or existing project is required.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const root=resolve(import.meta.dirname,'..')
const require=createRequire(import.meta.url)
const c8=require.resolve('c8/bin/c8.js',{paths:[join(root,'.local/coverage-tools'),root]})
const mode=process.argv[2] ?? 'local'
if(!['base','local','browser','integration'].includes(mode))throw Error('Use base, local, browser or integration')
const tests=['config','cleanup','workspace','prompt','panel']
if(mode!=='base')tests.push('project-lifecycle','runtime-contracts')
if(['browser','integration'].includes(mode))tests.push('panel-browser')
if(mode==='integration')tests.push('environment-create','plugin')
const include=['*.mjs','builder/*.mjs','snapshots/*.mjs','runtime/*.mjs','panel/*.mjs','panel/*.js']
const run=spawnSync(process.execPath,[c8,'--all',...include.flatMap(path=>['--include',path]),
  '--reporter=json-summary','--reporter=text-summary','--reporter=html','--reports-dir=.local/coverage-'+mode,
  process.execPath,'--test','--test-concurrency=1',...tests.map(name=>'test/'+name+'.mjs')],
  {cwd:root,stdio:'inherit',windowsHide:true})
if(run.error)throw run.error
process.exitCode=run.status??1
