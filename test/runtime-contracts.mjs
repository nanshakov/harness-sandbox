import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { sampling, customize, presets } from '../runtime/generation.mjs'
import { parseBlocks } from '../runtime/browser-profiles.mjs'
import { destination } from '../runtime/network.mjs'
import { validatePackageRequest } from '../runtime/packages.mjs'
import { spaceOf, suffix } from '../runtime/space-paths.mjs'

// The container bootstraps runtime modules with the numerical limits in its environment.
const { readLimits }=await import('../runtime/limits.mjs?host')
const limits=readLimits()
process.env.BOX_LIMITS=JSON.stringify(limits)
const { inspectZip }=await import('../runtime/skill-archive.mjs')
const skill=readFileSync(new URL('../docs/examples/table-report.zip',import.meta.url))
const meta=inspectZip(skill,limits)
assert.equal(meta.name,'table-report')
assert(meta.body && meta.files.includes('SKILL.md'))
assert.throws(()=>inspectZip(skill.subarray(0,20),limits))
assert.throws(()=>inspectZip(skill,{...limits,skillFiles:0}))
assert.throws(()=>inspectZip(skill,{...limits,skillExtractMiB:0}))
assert.equal(spaceOf('/home/node/workspace/spaces/reports/results'),'reports')
assert.throws(()=>suffix('../work'))
assert.throws(()=>spaceOf('/home/node/workspace/spaces/../other'))

const custom={...presets.code,temperature:0,top_k:0}
assert.deepEqual(sampling(custom),custom)
for(const patch of [{top_p:1.1},{top_k:1.2},{temperature:NaN},{reasoning_effort:'invalid'}])
  assert.throws(()=>sampling({...custom,...patch}))
const encoded=Buffer.from(JSON.stringify('dialog')).toString('base64url')
const chunks=()=>Readable.from([Buffer.from('{"temperature":0,'),Buffer.from('"stream":true}')])
assert.deepEqual(JSON.parse(await customize(chunks(),encoded,1024)),{...presets.dialog,stream:true})
await assert.rejects(customize(chunks(),encoded,8))
await assert.rejects(customize(Readable.from([Buffer.from('[]')]),encoded,1024))

const sample={name:'example',value:'fixture'}
const cookies=(props,origin='https://www.example.org')=>parseBlocks({demo:{origin,cookies:[{...sample,...props}]}})
assert.equal(cookies({}).get('demo').entries[0].domain,'www.example.org')
for(const props of [{domain:'example.org'},{secure:false},{expires:1},{sameSite:'unknown'}])assert.throws(()=>cookies(props))
assert.throws(()=>cookies({},'http://www.example.org'))
const allowed={mode:'allowlist',domains:['www.example.org']}
const resolve=async()=>['93.184.216.34']
assert.equal(await destination(allowed,[],resolve)('www.example.org:443'),'93.184.216.34')
assert.equal(await destination(allowed,[],resolve)('other.example.org:443'),undefined)
assert.equal(await destination(allowed,['93.184.216.34'],resolve)('www.example.org:443'),undefined)
assert.equal(await destination(allowed,[],async()=>['93.184.216.34','127.0.0.1'])('www.example.org:443'),undefined)

const build={box:'node',action:'build',source:'src/ordercheck',system:'make',name:'ordercheck'}
assert.equal(validatePackageRequest(build).name,'ordercheck')
assert.throws(()=>validatePackageRequest({...build,source:'../src'}))
const file={box:'harness',action:'download',url:'https://example.org/orders.csv'}
assert.equal(validatePackageRequest(file).filename,'orders.csv')
assert.throws(()=>validatePackageRequest({...file,url:'http://example.org/orders.csv'}))
process.env.ROUTING_NODE_BOXES='ui'
const {buildRoutes,checkBash}=await import('../runtime/worker-routing.mjs')
const boxes=['excel','viz','ui']
const routes=buildRoutes([
  {box:'excel',profile:'excel-worker',venv:true,tools:['python','libreoffice']},
  {box:'viz',profile:'python-worker',venv:true,tools:['python','dot']},
  {box:'ui',profile:'node-worker',tools:['node','npm','ls']},
],name=>['ls','node','python'].includes(name))
assert.deepEqual(routes.python,['viz'])
assert.deepEqual(routes.node,['ui'])
assert(!routes.ls)
const check=cmd=>checkBash(cmd,routes,boxes,line=>line.split(' '))
assert.match(check('env python --version'),/viz/)
assert.match(check('npm --version'),/ui/)
assert.equal(check('envtool viz dot -- -V'),undefined)
console.log('OK · real skill, generation, cookie blocks, network, packages, routing')
