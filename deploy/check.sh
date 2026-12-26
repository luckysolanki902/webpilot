#!/usr/bin/env bash
set -euo pipefail
export HOSTS='["example.org"]'
# The mode 0700 directory protects the host secret. The read-only bind must
# also work when the CI host UID differs from the image's fixed UID.
umask 077
private="$(mktemp -d)"
export TENANT_FILE="$private/tenant.json"
stack() { docker compose -p "wp-test-$id" -f deploy/compose.yaml "$@"; }
id=$(openssl rand -hex 8)
cleanup() {
  local result=0
  stack down -v || result=$?
  rm -f "$TENANT_FILE"
  rmdir "$private"
  return "$result"
}
trap cleanup EXIT
printf '{"token":"%s","capacity":1,"hosts":%s}' "$(openssl rand -hex 32)" "$HOSTS" > "$TENANT_FILE"
chmod 0444 "$TENANT_FILE"
stack up -d --wait --wait-timeout 60 || { stack logs; exit 1; }
for service in gateway worker; do
  container=$(stack ps -q "$service")
  test "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' "$container")" = true
  test "$(docker inspect -f '{{.HostConfig.Privileged}}' "$container")" = false
  test "$(docker inspect -f '{{len .HostConfig.PortBindings}}' "$container")" = 0
  test "$(docker inspect -f '{{.HostConfig.Memory}}' "$container")" -gt 0
  test "$(docker inspect -f '{{.HostConfig.PidsLimit}}' "$container")" -gt 0
  if docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$container" | grep -q '^TENANT='; then
    echo "Tenant credentials present in container environment" >&2
    exit 1
  fi
done
stack exec -T gateway node --input-type=module <<'JS'
import assert from 'node:assert/strict'
assert.notEqual(process.getuid(),0)
assert.equal(process.env.TENANT,undefined)
assert.equal(process.env.TENANT_FILE,undefined)
assert.equal((await import('node:fs')).existsSync('/run/secrets/webpilot-tenant'),false)
JS
stack exec -T -e LIVE="${LIVE:-0}" worker node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import {networkInterfaces} from 'node:os'
import {connect} from 'node:net'
import {once} from 'node:events'
import {readFileSync,statSync,writeFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {chromium} from 'playwright'
import {Webpilot} from './dist/sdk.js'
assert.equal(process.env.TENANT,undefined)
assert.equal(process.env.TENANT_FILE,'/run/secrets/webpilot-tenant')
const {token}=JSON.parse(readFileSync(process.env.TENANT_FILE,'utf8'))
assert.ok(token.length===64)
assert.throws(()=>writeFileSync(process.env.TENANT_FILE,'',{flag:'a'}),e=>['EROFS','EACCES'].includes(e.code))
assert.notEqual(process.getuid(),0)
for(const [value,expected] of [
  ['{"token":"private-fixture"', 'Invalid TENANT JSON'],
  [JSON.stringify({token:'private-fixture',hosts:['example.net']}), 'Worker and gateway hosts must match']
]){
  const child=spawnSync(process.execPath,['deploy/isolated.mjs'],{
    env:{...process.env,TENANT_FILE:undefined,TENANT:value},encoding:'utf8',timeout:8000
  })
  assert.equal(child.status,1)
  assert.ok(child.stderr.includes(expected))
  assert.ok(!child.stderr.includes('private-fixture'))
}
for (const tool of ['npm','npx','corepack','yarn','pebble']) {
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
  for (const target of [path,{host:"127.0.0.1",port:8788}]) {
    const peer=connect(target)
    peer.setTimeout(5000,()=>peer.destroy(Error('Gateway denial timed out')))
    await once(peer,'connect')
    peer.write('CONNECT '+address+' HTTP/1.1\r\nHost: '+address+'\r\n\r\n')
    for await (const chunk of peer) assert.equal(chunk.length,0)
  }
}
if(process.env.LIVE==='1'){
 const reply=await run('example.org')
 assert.equal(reply.status,200)
 assert.match((await reply.json()).results[0].text,/Example Domain/)
}
JS
if [[ -n "${WP_NATIVE_ENGINE:-}" ]]; then
  test -x "$WP_NATIVE_ENGINE"
  docker run -i --init --rm --read-only --cap-drop=ALL --cap-add=SYS_CHROOT \
    --security-opt no-new-privileges:true --security-opt "seccomp=$SECCOMP" \
    --network "container:$(stack ps -q worker)" --memory=2g --pids-limit=256 --cpus=2 \
    --tmpfs /tmp:rw,nosuid,nodev,noexec,size=256m --shm-size=512m \
    --mount "type=bind,src=$WP_NATIVE_ENGINE,dst=/usr/local/bin/webpilot-engine,readonly" \
    -e HOME=/tmp -e LIVE="${LIVE:-0}" "$IMAGE" node --input-type=module < deploy/native-check.mjs
fi
# Losing the only approved gateway must fail closed without a direct retry.
stack stop -t 5 gateway
stack exec -T worker node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const {token}=JSON.parse(readFileSync(process.env.TENANT_FILE,'utf8'))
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
