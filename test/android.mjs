import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
// Run inside the single Harness container. Synthetic code, temporary test key.
const root = fs.mkdtempSync('/home/node/workspace/tools/kali/android-check-')
const remote = '/work/' + root.split('/').pop()
try {
 function run(cmd,args,timeout=60000) {
   const r=spawnSync('envtool',['kali','sh','--','-c','cd "$1" && shift && exec "$@"','test',remote,cmd,...args],{timeout,encoding:'utf8'})
   const detail = r.stdout ? JSON.parse(r.stdout) : {stderr:r.stderr}
   r.stdout = detail.stdout
   r.stderr = detail.stderr || detail.error
   console.log(cmd,r.status,(r.stdout||r.stderr||'').trim().slice(-300))
   if (r.status!==0) throw new Error((r.stdout||r.stderr||r.error?.message||'failed').slice(-650))
 }
 run('java',['-version'])
 run('apktool',['--version'])
 run('jadx',['--version'])
 run('apksigner',['version'])
 run('aapt',['version'])
 fs.writeFileSync(join(root,'AndroidManifest.xml'),'<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="local.example.harnesstest"><application android:hasCode="true" android:label="Harness"/></manifest>')
 run('aapt',['package','-M','AndroidManifest.xml','-I','/usr/share/android-framework-res/framework-res.apk','-F','example.apk'])
 fs.mkdirSync(join(root,'code'))
 fs.writeFileSync(join(root,'code','Example.smali'),'.class public Llocal/example/harnesstest/Example;\n.super Ljava/lang/Object;\n.method public static value()I\n .registers 1\n const/4 v0, 0x2\n return v0\n.end method\n')
 run('smali',['assemble','code','-o','classes.dex'])
 run('aapt',['add','example.apk','classes.dex'])
 run('jadx',['-j','2','--no-res','-d','decompiled','example.apk'])
 run('apktool',['d','example.apk','-o','project','-p',remote+'/frameworks'])
 run('apktool',['b','project','-p',remote+'/frameworks','-o','built.apk'])
 run('zipalign',['4','built.apk','aligned.apk'])
 run('keytool',['-genkeypair','-keyalg','RSA','-validity','1','-dname','CN=Temp','-alias','test','-keystore','debug.p12','-storepass','temporary'])
 run('apksigner',['sign','--ks','debug.p12','--ks-pass','pass:temporary','--out','signed.apk','aligned.apk'])
 console.log('Android test build OK')
} finally {fs.rmSync(root,{recursive:true,force:true})}
