// Exercise the installed Web preset with local images, isolated volumes, no
// model gateway, no workspace binds and no user configuration from DSH_HOME.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { toolServices } from '../environments.mjs'
import { readLimits } from '../runtime/limits.mjs'
import { enableRouting } from '../routing.mjs'

const project='harness-plugin-test-'+randomUUID()
const limits=readLimits()
const strict=process.argv.includes('--strict')
const table={
  node:{target:'node-worker'},kali:{target:'kali-worker'},
  python:{target:'python-worker'},excel:{target:'excel-worker'},browser:{target:'browser-worker'},
}
const graph=toolServices(table,limits,{mode:'off',domains:[]})
if(strict)enableRouting(graph,table)
for(const [service,config] of Object.entries(graph.services)){
  config.image=((process.env.TEST_IMAGE_PREFIX)||'harness-sandbox-')+service
  config.pull_policy='never'
}
graph.services.harness.environment.DSH_TELEMETRY_DISABLED='1'
if(process.env.TEST_HARNESS_IMAGE)graph.services.harness.image=process.env.TEST_HARNESS_IMAGE
const root=new URL('../',import.meta.url)
const docker=(args,input)=>execFileSync('docker',args,{
  input,cwd:root,windowsHide:true,stdio:['pipe','inherit','inherit'],
})
const compose=(...args)=>docker(['compose','-p',project,'-f','compose.yaml','-f','-',...args],JSON.stringify(graph))
const up=(...services)=>compose('up','--no-deps','--no-build','--wait','--wait-timeout',String(limits.composeSeconds),...services)
try {
  up(...Object.keys(graph.services).filter(service=>service.endsWith('-tools')))
  up('harness')
  await (await import('./spaces.mjs')).testSpaces(project+'-harness-1')
  docker(['exec','-i','-e','SANDBOX_PLUGIN_TEST=isolated',project+'-harness-1',
    ...(strict?['/opt/box/worker-guard','/usr/local/bin/node']:['node']),'--input-type=module','-'],
    readFileSync(new URL('./environment-plugin.mjs',import.meta.url)))
} finally { compose('down','--volumes') }
