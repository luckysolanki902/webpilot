#!/usr/bin/env bash
set -euo pipefail
export HOSTS='["example.org"]'
export TENANT="{\"token\":\"$(openssl rand -hex 32)\",\"capacity\":1,\"hosts\":$HOSTS}"
stack() { docker compose -p "wp-test-$id" -f deploy/compose.yaml "$@"; }
id=$(openssl rand -hex 8)
trap 'stack down -v' EXIT
stack up -d --wait --wait-timeout 60 || { stack logs; exit 1; }
for service in gateway worker; do
  container=$(stack ps -q "$service")
  test "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' "$container")" = true
  test "$(docker inspect -f '{{.HostConfig.Privileged}}' "$container")" = false
  test "$(docker inspect -f '{{len .HostConfig.PortBindings}}' "$container")" = 0
  test "$(docker inspect -f '{{.HostConfig.Memory}}' "$container")" -gt 0
  test "$(docker inspect -f '{{.HostConfig.PidsLimit}}' "$container")" -gt 0
done
stack exec -T gateway node --input-type=module <<'JS'
import assert from 'node:assert/strict'
assert.notEqual(process.getuid(),0)
assert.equal(process.env.TENANT,undefined)
JS
stack exec -T -e LIVE="${LIVE:-0}" worker node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import {networkInterfaces} from 'node:os'
import {connect} from 'node:net'
import {once} from 'node:events'
import {statSync,writeFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {chromium} from 'playwright'
import {Webpilot} from './dist/sdk.js'
const {token}=JSON.parse(process.env.TENANT)
delete process.env.TENANT
assert.notEqual(process.getuid(),0)
for(const [value,expected] of [
  ['{"token":"private-fixture"', 'Invalid TENANT JSON'],
  [JSON.stringify({token:'private-fixture',hosts:['example.net']}), 'Worker and gateway hosts must match']
]){
  const child=spawnSync(process.execPath,['deploy/isolated.mjs'],{
    env:{...process.env,TENANT:value},encoding:'utf8',timeout:8000
  })
  assert.equal(child.status,1)
  assert.ok(child.stderr.includes(expected))
  assert.ok(!child.stderr.includes('private-fixture'))
}
for (const tool of ['npm','npx','corepack','yarn']) {
  assert.equal(spawnSync(tool,['--version']).error?.code,'ENOENT')
}
const path='/run/webpilot/connect.sock'
const file=statSync(path)
assert.ok(file.isSocket())
assert.equal(file.mode & 0o077,0)
assert.throws(()=>writeFileSync('/run/webpilot/check','x',{flag:'wx'}),{code:'EROFS'})
assert.deepEqual(Object.keys(networkInterfaces()),['lo'])
const socket=connect(443,'192.0.2.1')
await assert.rejects(once(socket,'connect'),{code:'ENETUNREACH'})
const browser=await chromium.launch({chromiumSandbox:true})
try {
  const ctx=await browser.newContext()
  await ctx.route('**/*', r=>r.fulfill({contentType:'text/html',body:'<form><input name="contact"></form>'}))
  const app=Webpilot.attach(ctx,async()=>{})
  await app.open('https://fixture.test/',{snapshot:false})
  const result=await app.fillNamed({contact:'ready'},{stableMs:0})
  assert.equal(JSON.parse(result.text).path,'cdp')
  assert.equal(await ctx.pages()[0].inputValue('input'),'ready')
  await app.close()
} finally { await browser.close() }
const run=(host,t=token)=>fetch('http://127.0.0.1:8787/v1/run',{method:'POST',headers:{authorization:'Bearer '+t,'content-type':'application/json'},body:JSON.stringify({steps:[{op:'navigate',url:'https://'+host+'/'}]})})
assert.equal((await run('example.org','x'.repeat(32))).status,401)
assert.equal((await run('example.net')).status,400)
for (const address of ['example.net:443','example.org:80']){
 const peer=connect(path)
 peer.setTimeout(5000,()=>peer.destroy(Error('Gateway denial timed out')))
 await once(peer,'connect')
 peer.write('CONNECT '+address+' HTTP/1.1\r\nHost: '+address+'\r\n\r\n')
 for await (const chunk of peer) assert.equal(chunk.length,0)
}
if(process.env.LIVE==='1'){
 const reply=await run('example.org')
 assert.equal(reply.status,200)
 assert.match((await reply.json()).results[0].text,/Example Domain/)
}
JS
# Losing the only approved gateway must fail closed without a direct retry.
stack stop -t 5 gateway
stack exec -T worker node --input-type=module <<'JS'
import assert from 'node:assert/strict'
const {token}=JSON.parse(process.env.TENANT)
const reply=await fetch('http://127.0.0.1:8787/v1/run',{
  method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
  body:JSON.stringify({steps:[{op:'navigate',url:'https://example.org/'}]}),
  signal:AbortSignal.timeout(35000)
})
assert.ok([422,504].includes(reply.status))
const body=await reply.json()
assert.equal(body.completed,0)
assert.equal(body.results,undefined)
assert.ok(['FAILED','UNCONFIRMED'].includes(body.error))
JS
