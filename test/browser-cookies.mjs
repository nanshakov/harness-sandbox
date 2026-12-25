import { execFileSync } from 'node:child_process'
import { readLimits } from '../runtime/limits.mjs'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

// Standalone browser container with no network or project volumes. Intercept
// a synthetic HTTPS site at page level, before Chromium can reach a proxy.
async function isolated() {
  const {default:assert} = await import('node:assert/strict')
  const {chromium} = await import('playwright-core')
  const {default:http} = await import('node:http')
  const {randomUUID} = await import('node:crypto')
  const marker = randomUUID()
  const original = chromium.launch.bind(chromium)
  chromium.launch = async opts => {
    const browser = await original(opts)
    const context = browser.newContext.bind(browser)
    browser.newContext = async options => {
      const ctx = await context(options)
      const create = ctx.newPage.bind(ctx)
      ctx.newPage = async () => {
        const page = await create()
        await page.route('https://portal.example.org/**',async route => {
          const authed = (await route.request().headerValue('cookie')) === 'session=' + marker
          await route.fulfill({contentType:'text/html',body:'<title>'+(authed?'signed-in':'guest')+'</title><body><script>document.body.innerText=document.cookie ? "visible":"hidden"</script></body>'})
        })
        return page
      }
      return ctx
    }
    return browser
  }
  await import('./browser.mjs')
  function post(path,payload,args) {
    return new Promise((ok,fail) => {
      const socketPath = args ? '/links/tools/rpc.sock' : '/tmp/browser-admin.sock'
      const req = http.request({socketPath,method:'POST',path,headers:{
        'content-length':Buffer.byteLength(payload),'x-envtool-file':'0',
        'x-envtool-argv':Buffer.from(JSON.stringify(args || [])).toString('base64url'),
      }},res => {
        let data = ''
        res.on('data',x => data += x).on('end',() => {
          assert.ok(!data.includes(marker))
          if (!args) return ok(res.statusCode)
          const records = data.trim().split('\n').map(l => JSON.parse(l))
          const text = records.filter(r=>r.channel).map(r=>Buffer.from(r.data,'base64').toString()).join('')
          assert.ok(!text.includes(marker))
          ok(text)
        })
      })
      req.on('error',fail).end(payload)
    })
  }
  const go = (...args) => post('/run/open','',args)
  const origin = 'https://portal.example.org'
  assert.equal(await post('/load',JSON.stringify({demo:{origin,cookies:[{name:'session',value:marker}]}})),200)
  assert.match(await go(origin,'demo'),/signed-in/)
  assert.match(await post('/run/text','',[]),/hidden/)
  assert.match(await go('https://other.example.org','demo'),/mismatch/)
  assert.match(await go(origin),/guest/)
  assert.equal(await post('/clear',''),200)
  assert.match(await go(origin,'demo'),/unavailable/)
  assert.equal(await post('/load','invalid'),400)
  console.log('OK · real Chromium, mock HTTPS site, signed-in, HttpOnly, wrong host, guest, clear, malformed input')
}

const project = process.env.BOX_PROJECT || 'default'
const prefix = project === 'default' ? 'harness-sandbox' : 'harness-sandbox-' + project
const docker = args => execFileSync('docker',args,{windowsHide:true,encoding:'utf8'}).trim()
const image = docker(['inspect','--format','{{.Image}}',prefix+'-browser-tools-1'])
execFileSync('docker',['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true',
  '--tmpfs','/tmp:rw,noexec,nosuid,nodev','--tmpfs','/links/tools:uid=1000,gid=1000','-e','BOX=browser',
  '-e','BROWSER_PROXY=1','-e','HOME=/tmp/home','-e','BOX_LIMITS='+JSON.stringify(readLimits()),'-w','/opt/box',image,
  'node','--input-type=module','-e','await ('+isolated.toString()+')();process.exit(0)'],{stdio:'inherit',windowsHide:true,timeout:120000})

// Only use a temporary project-specific file with a synthetic value.
if (!process.argv.includes('--manager')) process.exit(0)
const dir = mkdtempSync(join(tmpdir(),'browser-check-'))
const file = join(dir,'sample.json')
const marker = randomUUID()
const manage = (...args) => execFileSync(process.execPath,['manager.mjs','cookies',...args],{
  env:{...process.env,BOX_COOKIE_FILE:file},encoding:'utf8',windowsHide:true,
})
try {
  writeFileSync(file,JSON.stringify({[project]:{sample:{origin:'https://test.example.org',cookies:[{name:'session',value:marker}]},unused:{}}}))
  const result = manage('load','sample')
  assert.ok(result.includes('blocks: 1') && !result.includes(marker))
  console.log('OK · selected project block via manager and stdin')
} finally {
  rmSync(file,{force:true})
  rmSync(dir,{recursive:true})
  assert.match(manage('clear'),/blocks: 0/)
}
