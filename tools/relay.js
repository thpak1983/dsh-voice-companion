// Qwen realtime local relay — ws://127.0.0.1:3081 → wss://dashscope-intl.aliyuncs.com
// Browser WebSocket cannot set Authorization headers; this proxy adds it.
// Key handling: POST /key with the raw key body (kept in memory only).
const http = require('http')
const { WebSocket, WebSocketServer } = require('ws')

const PORT = 3081
let apiKey = ''

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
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
  if (!apiKey) {
    client.close(4401, 'no api key configured')
    return
  }
  const u = new URL(req.url, 'http://x')
  const model = u.searchParams.get('model') || 'qwen3.5-omni-flash-realtime'
  const region = u.searchParams.get('region') === 'cn' ? 'dashscope.aliyuncs.com' : 'dashscope-intl.aliyuncs.com'
  const upstream = 'wss://' + region + '/api-ws/v1/realtime?model=' + encodeURIComponent(model)
  console.log('[relay] client connected, dialing ' + upstream)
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

server.listen(PORT, '127.0.0.1', () => console.log('[relay] listening on ws://127.0.0.1:' + PORT))
