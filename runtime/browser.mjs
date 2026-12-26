import http from 'node:http'
import net from 'node:net'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { application, sources } from './browser-app.mjs'
import { workerPath } from './space-paths.mjs'
import { mkdir, open, writeFile, rm } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { L } from './limits.mjs'
import { listen } from './relay.mjs'
import { search } from './catalog.mjs'
import { seconds, validArgs, limit } from './rpc.mjs'
import { parseBlocks } from './browser-profiles.mjs'

const box = process.env.BOX
const online = process.env.BROWSER_PROXY === '1'
const commands = new Map(Object.entries({
  open:'HTTPS_URL [BLOCK] · New page, fresh session. Only use an authorized cookie block with permission.',
  ...(sources.length?{app:'NODE_BOX [/path] · Open local app with JS, CSS and API. Start a Node preview job first. Sources: '+sources.join(', ')}:{}),
  preview:'FILE.html · Single self-contained HTML in /work, offline and anonymous.',
  snapshot:'[OFFSET] · Accessibility tree, roles and links.',
  text:'[OFFSET] · Visible page text.',
  click:'SELECTOR · Click one Playwright locator, e.g. text=Next.',
  fill:'SELECTOR TEXT · Fill a non-secret field.',
  press:'SELECTOR KEY · e.g. Enter.',
  wait:'SELECTOR · Wait for a visible element.',
  back:'Go back in this tab.',
  screenshot:'Save viewport PNG in tools/' + box + '.',
  download:'SELECTOR · Click and save a download in tools/' + box + '.',
  console:'Recent console messages and JavaScript errors.',
  network:'Recent requests by origin, type and status, without headers or query strings.',
  reset:'Close page and discard its session. Imported blocks stay available until cleared on host.',
}).map(([name,description]) => [name,{name,description}]))
const tools = [...commands.keys()]
const socket = '/links/tools/rpc.sock'
let blocks = new Map(), session, busy = false
await mkdir(process.env.HOME, {recursive:true, mode:0o700})

function check(ok,message = 'Invalid arguments. See envtool info ' + box + ' COMMAND') {
  if (!ok) throw Object.assign(new Error(message), {safe:true})
}
async function reset() {
  const prior = session
  session = null
  if (prior) {
    prior.app?.close()
    prior.proxy.close()
    await prior.browser?.close().catch(() => {})
  }
}

// A per-session proxy also checks CONNECT after redirects. No browser port is published.
async function proxyFor(scope, offline) {
  const server = http.createServer((req,res) => res.writeHead(403).end())
  server.maxConnections = L.relayConnections
  server.on('connect', (req,client,head) => {
    client.on('error', () => client.destroy())
    if (offline || !online || !/^[a-z0-9.-]+:443$/i.test(req.url) ||
        (scope && req.url.toLowerCase() !== scope + ':443')) return client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    const upstream = net.createConnection('/links/egress/proxy.sock')
    upstream.on('error', () => client.destroy())
    upstream.on('close', () => client.destroy())
    client.on('close', () => upstream.destroy())
    upstream.write('CONNECT ' + req.url + ' HTTP/1.1\r\nHost: ' + req.url + '\r\n\r\n')
    if (head.length) upstream.write(head)
    client.pipe(upstream).pipe(client)
  })
  await new Promise((ok,fail) => server.once('error',fail).listen(0,'127.0.0.1',ok))
  return server
}

async function start(url, profile, html, ms, root, app) {
  await reset()
  const offline = html !== undefined || !!app
  const proxy = await proxyFor(profile && url.hostname, offline)
  const s = session = {root,app,proxy,network:[],console:[],profile}
  const browser = s.browser = await chromium.launch({
    executablePath:'/usr/bin/chromium', timeout:ms, chromiumSandbox:false,
    proxy:{server:'http://127.0.0.1:' + proxy.address().port, bypass:'<-loopback>'},
    args:['--disable-quic','--disable-background-networking','--disable-breakpad'],
  })
  const ctx = await browser.newContext({serviceWorkers:'block',acceptDownloads:true})
  if (profile) await ctx.addCookies(profile.entries)
  await ctx.routeWebSocket('**/*', ws => ws.close())
  await ctx.route('**/*', async route => {
    if(app)return app.handle(route).catch(()=>route.abort().catch(()=>{}))
    const target = new URL(route.request().url())
    if (offline && target.href === url.href) return route.fulfill({contentType:'text/html; charset=utf-8',body:html})
    if (offline || target.protocol !== 'https:' || target.port || target.username || target.password ||
      (profile && target.origin !== profile.origin)) return route.abort()
    return route.continue()
  })
  const page = s.page = await ctx.newPage()
  ctx.on('page', popup => { if (popup !== page) popup.close().catch(() => {}) })
  function log(list,line) {
    list.push(line.slice(0,L.browserChars))
    if (list.length > L.browserEvents) list.shift()
  }
  page.on('console', m => log(s.console,m.type() + (profile ? '' : ' ' + m.text())))
  page.on('pageerror', e => log(s.console,'JS error ' + (profile ? e.name : e.message)))
  function note(req,status) {
    const u = new URL(req.url())
    log(s.network,[status,req.method(),req.resourceType(),u.origin].join(' '))
  }
  page.on('response', r => note(r.request(),r.status()))
  page.on('requestfailed', r => note(r,'failed'))
  const response = await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:ms})
  if(app && (!response || response.status()>=400)){
    const status=response?.status()||'failed'
    await reset()
    check(false,'App preview HTTP '+status+'. Check the Node preview job, path and workspace.')
  }
  return [response?.status(),new URL(page.url()).origin,await page.title()].join(' ')
}

async function act(tool,args,ms,root) {
  const [a,b] = args
  const n = args.length
  if (tool === 'reset') { await reset(); return 'Closed' }
  if (tool === 'open') {
    check(online,'HTTPS disabled by network.json')
    check(n === 1 || n === 2)
    const url = URL.parse(a)
    check(url?.protocol === 'https:' && !url.port && !url.username && !url.password,'Expected public HTTPS URL on port 443')
    const profile = blocks.get(b)
    if (n === 2) check(profile && url.origin === profile.origin,'Block unavailable or origin mismatch')
    return start(url,profile,undefined,ms,root)
  }
  if (tool === 'app') {
    check(n===1 || n===2)
    let app
    try {app=application(a,root,b)}catch{check(false,'Use app NODE_BOX [/path] with a connected Node worker')}
    if(!await app.ready(ms)){
      app.close()
      check(false,'Preview unavailable. Start a Node preview job in this workspace and check its logs.')
    }
    return start(app.url,null,undefined,ms,root,app)
  }
  if (tool === 'preview') {
    check(n === 1 && /^[\w.-]+\.html?$/i.test(a))
    const f = await open(root + '/' + a,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const st = await f.stat()
      check(st.isFile() && st.size <= limit,'Invalid HTML or upload limit exceeded')
      return start(new URL('https://preview.invalid/'),null,await f.readFile(),ms,root)
    } finally { await f.close() }
  }
  const page = session?.page
  check(page && !page.isClosed(),'Open a page first')
  page.setDefaultTimeout(ms)
  if (tool === 'console' || tool === 'network') return session[tool].join('\n')
  if (tool === 'snapshot' || tool === 'text') {
    check(!n || (n === 1 && /^\d+$/.test(a)))
    const offset = Number(a || 0)
    const body = page.locator('body')
    const data = tool === 'snapshot' ? await body.ariaSnapshot() : await body.innerText()
    return data.slice(offset,offset+L.browserChars)
  }
  if (tool === 'back') await page.goBack({waitUntil:'domcontentloaded'})
  else if (tool === 'screenshot' || tool === 'download') {
    const name = randomUUID() + (tool === 'screenshot' ? '.png' : '.download')
    const path = root + '/' + name
    if (tool === 'screenshot') await writeFile(path,await page.screenshot(),{flag:'wx',mode:0o600})
    else {
      check(n === 1)
      const [d] = await Promise.all([page.waitForEvent('download'),page.locator(a).click()])
      let file
      try {
        const stream = await d.createReadStream()
        file = await open(path,'wx',0o600)
        let size = 0
        for await (const chunk of stream) {
          size += chunk.length
          check(size <= L.browserDownloadMiB * 1048576,'Download exceeds browserDownloadMiB')
          await file.appendFile(chunk)
        }
      } catch (e) {
        if (file) await rm(path,{force:true})
        throw e
      } finally { await file?.close(); await d.delete().catch(() => {}) }
    }
    return 'tools/' + box + '/' + name
  } else {
    check(n === (['fill','press'].includes(tool) ? 2 : 1))
    const loc = page.locator(a)
    if (tool === 'wait') await loc.waitFor({state:'visible'})
    else if (tool === 'click') await loc.click()
    else if (tool === 'press') await loc.press(b)
    else if (tool === 'fill') await loc.fill(b)
  }
  return 'OK'
}

const admin = http.createServer(async (req,res) => {
  if (busy) return res.writeHead(409).end('Browser busy. Try again.\n')
  busy = true
  try {
    let buf = ''
    req.setEncoding('utf8')
    for await (const chunk of req) {
      buf += chunk
      check(Buffer.byteLength(buf) <= L.browserCookiesKiB * 1024)
    }
    check(req.method === 'POST' && ['/clear','/load'].includes(req.url))
    const next = req.url === '/clear' ? new Map() : parseBlocks(JSON.parse(buf))
    await reset()
    blocks = next
    res.end('Active cookie blocks: ' + blocks.size + '\n')
  } catch { res.writeHead(400).end('Invalid cookie blocks. No new blocks applied.\n') }
  finally { busy = false }
})
listen(admin,'/tmp/browser-admin.sock')

const server = http.createServer({maxHeaderSize:16384 + L.argKiB * 2048},async (req,res) => {
  const send = (code,data) => res.writeHead(code,{'content-type':'application/json'}).end(JSON.stringify({box,...data}))
  if (req.method === 'GET') {
    if (req.url === '/tools') return send(200,{browser:true,spaces:true,sources,online,count:tools.length,tools,featured:tools.slice(0,L.featuredRows),timeoutSeconds:L.browserSeconds})
    if (req.url.startsWith('/tools?q=')) {
      const q = new URLSearchParams(req.url.slice(7)).get('q')
      if (q && q.length <= L.searchChars) return send(200,search(commands,q))
    }
    const command = commands.get(req.url.match(/^\/tools\/([^/]+)$/)?.[1])
    if (command) return send(200,{command})
  }
  const tool = req.url.match(/^\/run\/([^/]+)$/)?.[1]
  if (req.method !== 'POST' || !commands.has(tool)) return send(404,{error:'unknown command'})
  if (busy) return send(429,{error:'browser busy'})
  let args,timeoutSeconds
  try {
    args = JSON.parse(Buffer.from(req.headers['x-envtool-argv'],'base64url').toString())
    check(validArgs(args) && req.headers['content-length'] === '0' && req.headers['x-envtool-file'] === '0')
    timeoutSeconds = Math.min(seconds(req.headers['x-envtool-timeout'] ?? 0) || L.browserSeconds,L.browserSeconds)
  } catch { return send(400,{error:'Invalid arguments. Use -- before arguments, no upload.'}) }
  busy = true
  const t = Date.now()
  res.writeHead(200,{'content-type':'application/x-ndjson'})
  const emit = obj => res.write(JSON.stringify(obj) + '\n')
  emit({start:{id:randomUUID(),box,startedAt:new Date(t).toISOString(),timeoutSeconds}})
  let timedOut = false
  const stop = () => { timedOut = true; session?.browser?.close().catch(() => {}) }
  const timer = setTimeout(stop,timeoutSeconds * 1000)
  res.once('close',stop)
  const end = {}
  try {
    const root=workerPath(req.headers['x-envtool-space'])
    check(!session || session.root===root || ['reset','open','preview','app'].includes(tool),'Open a page in the current workspace first')
    let result = await act(tool,args,timeoutSeconds * 1000,root)
    check(!timedOut)
    if (session?.profile) {
      for (const c of session.profile.entries) result = result.replaceAll(c.value,'[hidden]')
    }
    const bytes = Buffer.from(result + '\n')
    for (let i=0;i<bytes.length;i+=65536) emit({channel:'stdout',data:bytes.subarray(i,i+65536).toString('base64')})
    end.exitCode = 0
  } catch (e) {
    const timeout = timedOut || e.name === 'TimeoutError'
    const message = timeout ? 'Browser action timed out' : e.safe ? e.message : 'Browser action failed. Check URL, policy, selector or file.'
    if (timeout || (['open','preview','app'].includes(tool) && !e.safe)) await reset()
    emit({channel:'stderr',data:Buffer.from(message + '\n').toString('base64')})
    Object.assign(end,{exitCode:timeout ? 124 : 1,error:message,timeout})
  } finally {
    clearTimeout(timer)
    res.off('close',stop)
    busy = false
    res.end(JSON.stringify({end:{...end,durationMs:Date.now()-t}}) + '\n')
  }
})
server.maxConnections = L.workerConnections
listen(server,socket)
