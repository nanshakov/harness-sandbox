import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
const project = process.env.BOX_PROJECT || 'default'
const prefix = project === 'default' ? 'harness-sandbox' : 'harness-sandbox-' + project
function cmd(args,input,code=0) {
  const r = spawnSync('docker',['exec','-i',prefix+'-harness-1',...args],{input,encoding:'utf8',timeout:60000,windowsHide:true})
  assert.equal(r.status,code,r.stderr + r.stdout)
  return r.stdout
}
const browser = (tool,...args) => JSON.parse(cmd(['envtool','browser',tool,'--',...args])).stdout.trim()
const file = randomUUID()+'.html'
const files = ['tools/browser/'+file]
try {
  cmd(['node','-e',"require('fs').writeFileSync(process.argv[1],require('fs').readFileSync(0),{flag:'wx'})",files[0]],
    '<!doctype html><title>Test</title><input id="q"><button onclick="document.querySelector(\'p\').innerText=document.querySelector(\'input\').value">Apply</button><p></p><a download="file.txt" href="data:text/plain,sample">Save</a><script>console.warn("fixture");throw Error("test error")</script>')
  assert.match(browser('preview',file),/Test/)
  assert.match(browser('snapshot'),/button "Apply"/)
  browser('fill','#q','hello')
  browser('press','#q','End')
  browser('click','text=Apply')
  browser('wait','text=hello')
  assert.match(browser('text'),/hello/)
  assert.match(browser('console'),/test error/)
  assert.match(browser('network'),/preview.invalid/)
  for (const [tool,args] of [['screenshot',[]],['download',['text=Save']]]) {
    const path = browser(tool,...args)
    assert.match(path,/^tools\/browser\/[0-9a-f-]+\.(png|download)$/)
    files.push(path)
    cmd(['test','-s',path])
  }
  for (const url of ['file:///etc/passwd','http://localhost','https://example.org:8080']) {
    assert.equal(JSON.parse(cmd(['envtool','browser','open','--',url],undefined,1)).exitCode,1)
  }
  console.log('OK · offline HTML, snapshot, form, click, wait, text, JS errors, network, screenshot, download, URL restrictions')
} finally {
  browser('reset')
  cmd(['rm','-f','--',...files])
}
