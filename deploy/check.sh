#!/usr/bin/env bash
set -euo pipefail
export HOSTS='["example.org"]'
export TENANT="{\"token\":\"$(openssl rand -hex 32)\",\"capacity\":1,\"hosts\":$HOSTS}"
stack() { docker compose -p "wp-test-$id" -f deploy/compose.yaml "$@"; }
id=$(openssl rand -hex 8)
trap 'stack down -v' EXIT
stack up -d --wait --wait-timeout 60 || { stack logs; exit 1; }
stack exec -T -e LIVE="${LIVE:-0}" worker node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import {networkInterfaces} from 'node:os'
import {connect} from 'node:net'
import {once} from 'node:events'
import {chromium} from "playwright"
const browser=await chromium.launch({chromiumSandbox:true})
const page=await browser.newPage()
await page.setContent("<main>ready</main>")
assert.equal(await page.textContent("main"),"ready")
await browser.close()
assert.deepEqual(Object.keys(networkInterfaces()),['lo'])
const socket=connect(443,'192.0.2.1')
await assert.rejects(once(socket,'connect'),{code:'ENETUNREACH'})
const {token}=JSON.parse(process.env.TENANT)
const run=(host,t=token)=>fetch('http://127.0.0.1:8787/v1/run',{method:'POST',headers:{authorization:'Bearer '+t,'content-type':'application/json'},body:JSON.stringify({steps:[{op:'navigate',url:'https://'+host+'/'}]})})
assert.equal((await run('example.org','x'.repeat(32))).status,401)
assert.equal((await run('example.net')).status,400)
const peer=connect('/run/webpilot/connect.sock')
await once(peer,'connect')
peer.resume()
peer.write('CONNECT example.net:443 HTTP/1.1\r\nHost: example.net\r\n\r\n')
assert.deepEqual(await once(peer,'end'),[])
if(process.env.LIVE==='1'){
 const reply=await run('example.org')
 assert.equal(reply.status,200)
 assert.match((await reply.json()).results[0].text,/Example Domain/)
}
JS
