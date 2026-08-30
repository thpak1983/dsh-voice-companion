// Qwen realtime local relay — ws://127.0.0.1:3081 → wss://dashscope-intl.aliyuncs.com
// Browser WebSocket cannot set Authorization headers; this proxy adds it.
// Key handling: POST /key with the raw key body (kept in memory only).
//
// 來源白名單：瀏覽器嘅 WebSocket / 跨域 POST 唔受 CORS 保護（WS 根本冇 CORS），
// 所以 relay 必須自己查 Origin——唔查嘅話，用戶開住嘅任何網頁都可以
// new WebSocket('ws://127.0.0.1:3081') 借用 DashScope 額度。瀏覽器一定會送
// Origin header；curl 等本機工具唔送（本機已經有完全控制權，唔係威脅面）。
//
// ── 預撥上游（warm spare）─────────────────────────────────────────────
// 實測（__vcoQwenTiming）：撳圓球到本機 WS 開通只需 ~300ms，但到 DashScope
// 送返 session.created 要 ~2.6 秒——中間 2.3 秒全部係 relay 撥去新加坡嘅
// DNS + TCP + TLS + WS 握手，而且每撳一次圓球就重畀一次。
//
// 所以 relay 平時就預先撥定一條上游擺喺度（有 key 就撥）：客戶端一連上嚟即刻
// 交俾佢，2.3 秒直接由關鍵路徑消失。呢個係零 token 成本嘅暖機——只係一條
// socket，唔會發任何推理請求，亦唔使掂麥克風。
//
// 一個必須處理嘅細節：DashScope 一握完手就即刻送 session.created，嗰陣仲未有
// 客戶端。所以 spare 收到嘅嘢要 buffer 住，交接時原樣重播俾客戶端，次序不變。
const http = require('http')
const { WebSocket, WebSocketServer } = require('ws')

const PORT = 3081
// 預設白名單：DSH web GUI。可以用環境變數加：QWEN_RELAY_ORIGINS="http://a,http://b"
const ALLOWED_ORIGINS = new Set([
  'http://127.0.0.1:3080',
  'http://localhost:3080',
  ...(process.env.QWEN_RELAY_ORIGINS ? String(process.env.QWEN_RELAY_ORIGINS).split(',').map((s) => s.trim()).filter(Boolean) : []),
])
// 預撥可以熄：QWEN_RELAY_PREDIAL=0
const PREDIAL = process.env.QWEN_RELAY_PREDIAL !== '0'
const PING_MS = 20000        // keep-alive，唔好俾中間裝置收咗條線
const MAX_SPARE_AGE_MS = 600000 // 10 分鐘就換條新，免得上游靜靜咁過期
const REDIAL_DELAY_MS = 3000 // 撥失敗之後隔幾耐再試
const MAX_BUFFER = 100       // spare 交接前最多 buffer 幾多個訊息

let apiKey = ''

// QWEN_RELAY_UPSTREAM 可以覆寫上游（自動化測試用假 server；亦可指去其他區）
const UPSTREAM_OVERRIDE = process.env.QWEN_RELAY_UPSTREAM || ''
function upstreamUrl(model, region) {
  if (UPSTREAM_OVERRIDE) return UPSTREAM_OVERRIDE + '?model=' + encodeURIComponent(model)
  const host = region === 'cn' ? 'dashscope.aliyuncs.com' : 'dashscope-intl.aliyuncs.com'
  return 'wss://' + host + '/api-ws/v1/realtime?model=' + encodeURIComponent(model)
}

/** 瀏覽器請求一定帶 Origin：有帶就必須喺白名單；冇帶（curl/本機工具）放行。 */
function originAllowed(req) {
  const o = req.headers.origin
  if (!o) return true
  return ALLOWED_ORIGINS.has(o)
}

// ── warm spare 池（一條就夠）────────────────────────────────────────
// spare = { ws, url, key, buffered[], openedAt, ready, rotateTimer, pingTimer }
let spare = null
let spareDialing = false
let redialTimer = null
// 預撥用邊個 model／region：跟最近一次客戶端用嘅（第一次用預設）
let lastModel = 'qwen3.5-omni-flash-realtime'
let lastRegion = 'intl'

function destroySpare(why) {
  if (!spare) return
  console.log('[relay] spare dropped (' + why + ')')
  try { clearInterval(spare.pingTimer) } catch (e) {}
  try { clearTimeout(spare.rotateTimer) } catch (e) {}
  try { spare.ws.removeAllListeners() } catch (e) {}
  try { spare.ws.close() } catch (e) {}
  spare = null
}

function scheduleRedial(delay) {
  if (!PREDIAL) return
  clearTimeout(redialTimer)
  redialTimer = setTimeout(ensureSpare, delay === undefined ? REDIAL_DELAY_MS : delay)
}

function ensureSpare() {
  if (!PREDIAL || spare || spareDialing || !apiKey) return
  const url = upstreamUrl(lastModel, lastRegion)
  const key = apiKey
  spareDialing = true
  const t0 = Date.now()
  let ws
  try {
    ws = new WebSocket(url, { headers: { Authorization: 'Bearer ' + key } })
  } catch (e) {
    spareDialing = false
    console.log('[relay] spare dial threw: ' + e.message)
    scheduleRedial()
    return
  }
  const s = { ws: ws, url: url, key: key, buffered: [], openedAt: 0, ready: false, pingTimer: null, rotateTimer: null }
  ws.on('open', () => {
    spareDialing = false
    s.ready = true
    s.openedAt = Date.now()
    spare = s
    console.log('[relay] ✔ spare upstream ready in ' + (Date.now() - t0) + 'ms — 下次撳圓球唔使等握手')
    s.pingTimer = setInterval(() => { try { ws.ping() } catch (e) {} }, PING_MS)
    s.rotateTimer = setTimeout(() => {
      if (spare === s) { destroySpare('age'); ensureSpare() }
    }, MAX_SPARE_AGE_MS)
  })
  // 交接前上游已經送嘅嘢（最緊要係 session.created）——buffer 住原樣重播
  ws.on('message', (data) => {
    if (s.buffered.length < MAX_BUFFER) s.buffered.push(data)
  })
  ws.on('close', (code) => {
    spareDialing = false
    if (spare === s) { destroySpare('upstream closed ' + code); scheduleRedial() }
    else if (!s.ready) { console.log('[relay] spare closed before open (' + code + ')'); scheduleRedial() }
  })
  ws.on('error', (e) => {
    spareDialing = false
    console.log('[relay] spare error: ' + e.message)
    if (spare === s) destroySpare('error')
    scheduleRedial()
  })
}

/** 攞一條可以即刻用嘅上游：有合用嘅 spare 就交出去，否則現撥。
 *  回傳 { ws, buffered[], warm } —— warm=true 代表慳咗握手時間。 */
function takeUpstream(model, region) {
  const want = upstreamUrl(model, region)
  if (spare && spare.ready && spare.url === want && spare.key === apiKey && spare.ws.readyState === 1) {
    const s = spare
    spare = null
    try { clearInterval(s.pingTimer) } catch (e) {}
    try { clearTimeout(s.rotateTimer) } catch (e) {}
    s.ws.removeAllListeners()
    scheduleRedial(500) // 即刻預備下一條
    return { ws: s.ws, buffered: s.buffered, warm: true, age: Date.now() - s.openedAt }
  }
  if (spare) destroySpare('model/region/key mismatch')
  return { ws: new WebSocket(want, { headers: { Authorization: 'Bearer ' + apiKey } }), buffered: [], warm: false, age: 0 }
}

const server = http.createServer((req, res) => {
  const o = req.headers.origin
  if (o && ALLOWED_ORIGINS.has(o)) res.setHeader('Access-Control-Allow-Origin', o)
  res.setHeader('Vary', 'Origin')
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
  if (!originAllowed(req)) {
    console.log('[relay] rejected origin: ' + o)
    res.writeHead(403); res.end('forbidden origin')
    return
  }
  if (req.method === 'POST' && req.url === '/key') {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const next = String(body || '').trim()
      const changed = next !== apiKey
      apiKey = next
      console.log('[relay] key stored, length=' + apiKey.length)
      if (changed) destroySpare('key changed')
      ensureSpare() // 收到 key 即刻預撥，第一次撳圓球都係熱嘅
      res.writeHead(200); res.end('ok')
    })
    return
  }
  if (req.method === 'GET' && req.url === '/status') {
    res.writeHead(200)
    res.end(JSON.stringify({
      hasKey: !!apiKey,
      uptime: process.uptime(),
      predial: PREDIAL,
      spare: spare && spare.ready ? { ready: true, ageMs: Date.now() - spare.openedAt, buffered: spare.buffered.length } : { ready: false, dialing: spareDialing },
    }))
    return
  }
  res.writeHead(404); res.end()
})

const wss = new WebSocketServer({ server })
wss.on('connection', (client, req) => {
  if (!originAllowed(req)) {
    console.log('[relay] rejected ws origin: ' + (req.headers.origin || '(none)'))
    client.close(4003, 'forbidden origin')
    return
  }
  if (!apiKey) {
    client.close(4401, 'no api key configured')
    return
  }
  const u = new URL(req.url, 'http://x')
  const model = u.searchParams.get('model') || 'qwen3.5-omni-flash-realtime'
  const region = u.searchParams.get('region') === 'cn' ? 'cn' : 'intl'
  lastModel = model
  lastRegion = region

  const taken = takeUpstream(model, region)
  const upstreamWs = taken.ws
  console.log('[relay] client connected (' + (req.headers.origin || 'no-origin') + ') — upstream: ' +
    (taken.warm ? ('♨ 預撥好嘅（' + Math.round(taken.age / 1000) + 's 前撥好，慳返握手時間）') : '⏳ 現撥（冇 spare）'))

  const pending = []
  let upOpen = upstreamWs.readyState === 1

  const flushPending = () => {
    while (pending.length) {
      const d = pending.shift()
      try { upstreamWs.send(d.toString()) } catch (e) {}
    }
  }
  const onUpReady = () => {
    upOpen = true
    flushPending()
    try { client.send(JSON.stringify({ type: 'relay.ready' })) } catch (e) {}
  }

  upstreamWs.on('message', (data) => { try { client.send(data.toString()) } catch (e) {} })
  upstreamWs.on('close', (code, reason) => {
    console.log('[relay] upstream closed ' + code)
    try { client.close(code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 ? code : 1011, String(reason || '').slice(0, 100)) } catch (e) {
      try { client.close() } catch (e2) {}
    }
  })
  upstreamWs.on('error', (e) => {
    console.log('[relay] upstream error: ' + e.message)
    try { client.close(1011, 'upstream error') } catch (e2) {}
  })

  if (taken.warm) {
    // 交接：先把 spare 交接前收到嘅嘢（session.created 等）原樣重播，次序不變
    for (const d of taken.buffered) { try { client.send(d.toString()) } catch (e) {} }
    onUpReady()
  } else {
    upstreamWs.on('open', () => { console.log('[relay] upstream open'); onUpReady() })
  }

  client.on('message', (data) => {
    if (upOpen && upstreamWs.readyState === 1) {
      try { upstreamWs.send(data.toString()) } catch (e) {}
    } else if (pending.length < 2000) { // 上限：上游一直唔通嗰陣唔好無限漲
      pending.push(data)
    }
  })
  client.on('close', () => {
    try { upstreamWs.close() } catch (e) {}
    scheduleRedial(500) // 用完即刻預備下一條
  })
  client.on('error', () => {})
})

server.listen(PORT, '127.0.0.1', () => {
  console.log('[relay] listening on ws://127.0.0.1:' + PORT + ', origins: ' + [...ALLOWED_ORIGINS].join(' '))
  console.log('[relay] 預撥上游：' + (PREDIAL ? '開（收到 key 就撥定一條）' : '關（QWEN_RELAY_PREDIAL=0）'))
  ensureSpare()
})
