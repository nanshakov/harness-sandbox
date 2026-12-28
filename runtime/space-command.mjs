import http from 'node:http'
import { L } from './limits.mjs'

const req=http.request({socketPath:'/tmp/harness-spaces.sock',method:'POST',
  timeout:(process.argv.includes('--delete')?Math.max(300,L.composeSeconds):L.statusSeconds)*1000},res=>res.pipe(process.stdout))
req.on('timeout',()=>req.destroy())
req.on('error',()=>{console.log(JSON.stringify({error:'Модуль рабочих областей недоступен. Проверьте запуск Harness и версию образа.'}))})
process.stdin.pipe(req)
