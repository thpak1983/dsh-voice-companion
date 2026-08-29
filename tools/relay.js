// Qwen realtime local relay — ws://127.0.0.1:3081 → wss://dashscope-intl.aliyuncs.com
// Browser WebSocket cannot set Authorization headers; this proxy adds it.
// Key handling: POST /key with the raw key body (kept in memory only).
//
// 來源白名單：瀏覽器嘅 WebSocket / 跨域 POST 唔受 CORS 保護（WS 根本冇 CORS），
// 所以 relay 必須自己查 Origin——唔查嘅話，用戶開住嘅任何網頁都可以
// new WebSocket('ws://127.0.0.1:3081') 借用 DashScope 額度。瀏覽器一定會送
// Origin header；curl 等本機工具唔送（本機已經有完全控制權，唔係威脅面）。
const http = require('http')
const { WebSocket, WebSocketServer } = require('ws')

const PORT = 3081
// 預設白名單：DSH web GUI。可以用環境變數加：QWEN_RELAY_ORIGINS="http://a,http://b"
const ALLOWED_ORIGINS = new Set([
  'http://127.0.0.1:3080',
  'http://localhost:3080',
  ...(process.env.QWEN_RELAY_ORIGINS ? String(process.env.QWEN_RELAY_ORIGINS).split(',').map((s) => s.trim()).filter(Boolean) : []),
])
let apiKey = ''

/** 瀏覽器請求一定帶 Origin：有帶就必須喺白名單；冇帶（curl/本機工具）放行。 */
function originAllowed(req) {
  const o = req.headers.origin
  if (!o) return true
  return ALLOWED_ORIGINS.has(o)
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
      apiKey = String(body || '').trim()
      console.log('[relay] key stored, length=' + apiKey.length)
      res.writeHead(200); res.end('ok')
    })
    return
  }
  if (req.method === 'GET' && req.url === '/status') {
    res.writeHead(200); res.end(JSON.stringify({ hasKey: !!apiKey, uptime: process.uptime() }))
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
  const region = u.searchParams.get('region') === 'cn' ? 'dashscope.aliyuncs.com' : 'dashscope-intl.aliyuncs.com'
  const upstream = 'wss://' + region + '/api-ws/v1/realtime?model=' + encodeURIComponent(model)
  console.log('[relay] client connected (' + (req.headers.origin || 'no-origin') + '), dialing ' + upstream)
  let upstreamWs
  const pending = []
  try {
    upstreamWs = new WebSocket(upstream, { headers: { Authorization: 'Bearer ' + apiKey } })
  } catch (e) {
    client.close(1011, 'dial failed')
    return
  }
  upstreamWs.on('open', () => {
    console.log('[relay] upstream open')
    while (pending.length) {
      const d = pending.shift()
      try { upstreamWs.send(d.toString()) } catch (e) {}
    }
    client.send(JSON.stringify({ type: 'relay.ready' }))
  })
  upstreamWs.on('message', (data) => {
    try { client.send(data.toString()) } catch (e) {}
  })
  upstreamWs.on('close', (code, reason) => {
    console.log('[relay] upstream closed ' + code)
    try { client.close(code, reason.toString().slice(0, 100)) } catch (e) {}
  })
  upstreamWs.on('error', (e) => {
    console.log('[relay] upstream error: ' + e.message)
    try { client.close(1011, 'upstream error') } catch (e2) {}
  })
  client.on('message', (data) => {
    if (upstreamWs && upstreamWs.readyState === 1) {
      try { upstreamWs.send(data.toString()) } catch (e) {}
    } else {
      pending.push(data)
    }
  })
  client.on('close', () => {
    try { upstreamWs.close() } catch (e) {}
  })
  client.on('error', () => {})
})

server.listen(PORT, '127.0.0.1', () => console.log('[relay] listening on ws://127.0.0.1:' + PORT + ', origins: ' + [...ALLOWED_ORIGINS].join(' ')))