import assert from 'node:assert/strict'
import net from 'node:net'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { attachRelay, portOccupied } from '../lib/relay-lifecycle.js'

const root = process.env.DSH_TEST_PACKAGES
if (!root) throw new Error('Set DSH_TEST_PACKAGES to installed official @deepseek-ai directory')
const load = (pkg) => import(pathToFileURL(path.join(root, pkg, 'lib/index.js')))
const { Context } = await load('cordis')
const { LocalSubprocessRuntime } = await load('dsh-subprocess-local')
const dir = await mkdtemp(path.join(os.tmpdir(), 'qwen-lifecycle-test-'))
const ctx = new Context()
new LocalSubprocessRuntime(ctx)
const disposers = []
async function unusedPort() {
  const s = net.createServer()
  await new Promise(r => s.listen(0, '127.0.0.1', r))
  const p = s.address().port
  await new Promise(r => s.close(r))
  return p
}
async function until(fn, label) {
  for (let i = 0; i < 80; i++) { if (await fn()) return; await delay(100) }
  throw new Error('Timed out: '+label)
}
try {
  const port = await unusedPort()
  const script = path.join(dir, 'fixture.cjs')
  await writeFile(script, `const net=require('net'); net.createServer(s=>s.pipe(s)).listen(${port},'127.0.0.1');`)
  const stop = attachRelay(ctx, {port,script,cwd:dir}); disposers.push(stop)
  await until(()=>portOccupied(port),'child listener')
  const echoed = await new Promise((resolve,reject)=>{
    const s=net.createConnection({host:'127.0.0.1',port},()=>s.write('local-fixture-ping'))
    s.setTimeout(3000,()=>{s.destroy();reject(new Error('echo timeout'))})
    s.once('data',b=>{s.destroy();resolve(b.toString())});s.once('error',reject)
  })
  assert.equal(echoed,'local-fixture-ping')
  const stopSecond=attachRelay(ctx,{port,script,cwd:dir});disposers.push(stopSecond)
  await delay(200);await stopSecond()
  assert.equal(await portOccupied(port),true,'second owner must not kill first child')
  await stop()
  await until(async()=>!(await portOccupied(port)),'port release')
  console.log('PASS real DSH subprocess + Cordis: starts child, local TCP echo, duplicate avoided, owned child stopped and port released')
  const immediate=attachRelay(ctx,{port,script,cwd:dir});disposers.push(immediate)
  await immediate();assert.equal(await portOccupied(port),false)
  console.log('PASS immediate disposal cancels startup')
  const existing=net.createServer()
  await new Promise(r=>existing.listen(port,'127.0.0.1',r))
  try {
    const stopExisting=attachRelay(ctx,{port,script,cwd:dir});disposers.push(stopExisting)
    await delay(200);await stopExisting()
    assert.equal(existing.listening,true)
    console.log('PASS external occupied port preserved')
  } finally {await new Promise(r=>existing.close(r))}
} finally {
  for (const stop of disposers.reverse()) await stop()
  await ctx.fiber.dispose()
  await rm(dir,{recursive:true,force:true})
}
