// dsh-voice-companion — client half（小圓語音夥伴）
//
// 經典腳本工廠 bundle：window.__ModuleLoader__.load({id, factory(require)}) -> exports
// 形狀與官方插件一致：無 import/export 語句、無 JSX、factory 頂層零 DOM 副作用。
// 全部行為在 apply() 生效期內掛載，effect 清理時完整拆卸：
//   * 懸浮人面圓球（四態 idle/listening/thinking/speaking + 4.5s 眨眼）
//   * ChatGPT 式聊天面板（氣泡消息、草稿輸入、設置抽屜、無 key 引導卡）
//   * Web Speech API 廣東話 STT（interim 草稿 / isFinal 自動送出 / TTS 期間暫停）
//   * speechSynthesis 年輕女性粵語 TTS（getVoices 異步守衛 + scoreVoice 評分 + 分段連播）
//   * OpenRouter 直連大腦（Bearer key 存 localStorage；429 等 1500ms 重試一次）

;(function () {
  window.__ModuleLoader__.load({
    id: 'dsh-voice-companion',
    factory: (require) => {
      var module = { exports: {} }
      var exports = module.exports
      Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

      const PLUGIN_ID = 'dsh-voice-companion'
      const LS_CONFIG = 'dsh_vc_config'
      const LS_HISTORY = 'dsh_vc_history'
      const HISTORY_CAP = 60
      const CONTEXT_WINDOW = 12
      const OR_URL = 'https://openrouter.ai/api/v1/chat/completions'

      let cfg = null // apply() 內立即初始化；頂層函數在調用期才讀取

      const CFG_DEF = { apiKey: '', model: 'z-ai/glm-5.2:free', recLang: 'zh-HK', ttsOn: true, rate: 1, voiceURI: '' }

      const MODELS = [
        ['z-ai/glm-5.2:free', 'GLM-5.2（免費檔）'],
        ['z-ai/glm-5.3-flash', 'GLM-5.3 Flash'],
        ['z-ai/glm-5.3', 'GLM-5.3']
      ]

      const REC_LANGS = [
        ['zh-HK', '粵語／香港繁中（默認）'],
        ['yue-Hant-HK', '廣東話（完整標記）'],
        ['zh-TW', '台灣國語'],
        ['zh-CN', '大陸普通話'],
        ['en-US', '英語']
      ]

      const STATUS_TXT = {
        idle: '得閒中',
        listening: '聽緊你講嘢',
        thinking: '諗緊嘢…',
        speaking: '講緊嘢'
      }

      const SYSTEM_PROMPT = '你係小圓，一位活潑溫柔嘅年輕女性語音夥伴。一定用廣東話口語（粵文書面字）回應，每次只講一至兩句短句；先回應對方嘅情緒或重點，然後可以自然咁反問一句延續話題。你嘅答案會被朗讀出嚟：唔好用 markdown、列點或者 emoji 符號。'

      const MIC_ERR = {
        'not-allowed': '你冇俾麥克風權限，喺地址欄允許返先再嚟過～',
        'audio-capture': '搵唔到麥克風裝置喎。',
        'network': '語音服務網絡唔通，遲啲再試啦。',
        'no-speech': '聽極都冇聲喎，湊近啲再講一次？'
      }

      function el(tag, cls, text) {
        const n = document.createElement(tag)
        if (cls) n.className = cls
        if (text != null) n.textContent = text
        return n
      }

      function loadCfg() {
        const base = {}
        Object.assign(base, CFG_DEF)
        try {
          const raw = JSON.parse(localStorage.getItem(LS_CONFIG) || '{}')
          if (raw && typeof raw === 'object') {
            for (const k of Object.keys(CFG_DEF)) {
              if (typeof raw[k] === typeof base[k]) base[k] = raw[k]
            }
          }
        } catch (e) {}
        return base
      }

      function saveCfg(patch) {
        Object.assign(cfg, patch)
        try {
          localStorage.setItem(LS_CONFIG, JSON.stringify(cfg))
        } catch (e) {}
      }

      function loadHistory() {
        try {
          const raw = JSON.parse(localStorage.getItem(LS_HISTORY) || '[]')
          if (!Array.isArray(raw)) return []
          return raw.filter((x) => x && (x.role === 'user' || x.role === 'assistant') && typeof x.content === 'string' && x.content.length).slice(-HISTORY_CAP)
        } catch (e) {
          return []
        }
      }

      function saveHistory(h) {
        try {
          localStorage.setItem(LS_HISTORY, JSON.stringify(h.slice(-HISTORY_CAP)))
        } catch (e) {}
      }

      function errCode(c) {
        const e = new Error(c)
        e.code = c
        return e
      }

      function mapChatError(code) {
        if (code === 'NO_KEY') return '仲未設定 API key 呀，撳右下齒輪貼返個先～'
        if (code === 'KEY') return '呢條 key 似乎無效（401）。去 openrouter.ai/keys 檢查下，喺設置度換返條新嘅～'
        if (code === 'LIMIT') return '而家限流咗，遲啲再試啦～'
        if (code === 'NET') return '網絡唔通……檢查下上網再試過啦～'
        if (code === 'BADRESP') return '收到怪回覆，遲啲再試啦～'
        if (code === 'EMPTY') return '佢今次冇出聲喎，問多次好唔好？'
        if (String(code).indexOf('HTTP_') === 0) return 'OpenRouter 出咗錯（' + String(code).slice(5) + '），一陣再試下～'
        return '有啲唔對勁：' + code
      }

      function createRecognizer() {
        const Ctor = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition || null : null
        let inst = null
        let H = null
        function langTag(t) {
          return t === 'yue-Hant-HK' ? 'zh-HK' : t
        }
        return {
          supported: !!Ctor,
          get active() {
            return !!inst
          },
          start(h) {
            if (!Ctor) return false
            this.stop()
            try {
              inst = new Ctor()
              inst.lang = langTag(cfg.recLang)
              inst.continuous = false
              inst.interimResults = true
              H = h || {}
              inst.onresult = function (ev) {
                let interim = ''
                let fin = ''
                for (let i = ev.resultIndex; i < ev.results.length; i++) {
                  const r = ev.results[i]
                  if (r.isFinal) fin += r[0].transcript
                  else interim += r[0].transcript
                }
                if (interim && H.onInterim) H.onInterim(interim)
                if (fin && H.onFinal) H.onFinal(fin.trim())
              }
              inst.onerror = function (ev) {
                const c = ev && ev.error ? ev.error : 'unknown'
                if (c === 'aborted') return
                if (H.onError) H.onError(c)
              }
              inst.onend = function () {
                inst = null
                if (H.onEnd) H.onEnd()
              }
              inst.start()
              return true
            } catch (err) {
              inst = null
              return false
            }
          },
          stop() {
            if (inst) {
              try {
                inst.abort()
              } catch (e) {}
            }
          },
          pauseForSpeech() {
            this.stop()
          }
        }
      }

      async function chatRequest(userText) {
        const key = String(cfg.apiKey || '').trim()
        if (!key) throw errCode('NO_KEY')
        const messages = [{ role: 'system', content: SYSTEM_PROMPT }]
        const hist = loadHistory()
        for (let i = Math.max(0, hist.length - CONTEXT_WINDOW); i < hist.length; i++) {
          messages.push({ role: hist[i].role, content: hist[i].content })
        }
        messages.push({ role: 'user', content: userText })
        const body = { model: cfg.model, messages: messages, max_tokens: 600, temperature: 0.8 }
        const headers = {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + key,
          'X-Title': PLUGIN_ID
        }
        let res = null
        for (let attempt = 0; attempt < 2; attempt++) {
          if (attempt > 0) await new Promise((r) => setTimeout(r, 1500))
          try {
            res = await fetch(OR_URL, { method: 'POST', headers: headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) })
          } catch (err) {
            if (attempt === 0) continue
            throw errCode('NET')
          }
          if (res.status === 429) {
            if (attempt === 0) continue
            throw errCode('LIMIT')
          }
          break
        }
        if (!res) throw errCode('NET')
        if (res.status === 401 || res.status === 403) throw errCode('KEY')
        if (!res.ok) throw errCode('HTTP_' + res.status)
        let data = null
        try {
          data = await res.json()
        } catch (e) {
          throw errCode('BADRESP')
        }
        const out = data && data.choices && data.choices[0] && data.choices[0].message && typeof data.choices[0].message.content === 'string' ? data.choices[0].message.content : ''
        if (!out.trim()) throw errCode('EMPTY')
        return out.trim()
      }


      var CSS = [
        '.vco-orb{position:fixed;right:24px;bottom:120px;width:64px;height:64px;border:none;border-radius:50%;cursor:pointer;z-index:99991;padding:0;background:radial-gradient(circle at 35% 30%,#cbb6ff,#7a5cf0 55%,#5546c8);box-shadow:0 6px 18px rgba(85,70,200,.35);transition:transform .18s ease}',
        '.vco-orb:hover{transform:scale(1.05)}',
        '.vco-face{position:absolute;left:50%;top:50%;width:34px;height:16px;transform:translate(-50%,-50%)}',
        '.vco-eye{position:absolute;top:0;width:11px;height:14px;border-radius:8px;background:#fff;opacity:.96;animation:vco-blink 4.5s infinite}',
        '.vco-face .vco-eye:first-child{left:0}.vco-face .vco-eye:last-child{right:0}',
        '@keyframes vco-blink{0%,94%,100%{transform:scaleY(1)}96%{transform:scaleY(.08)}}',
        '.vco-orb.vco-idle{animation:vco-breathe 4s ease-in-out infinite}',
        '@keyframes vco-breathe{0%,100%{box-shadow:0 6px 16px rgba(85,70,200,.30)}50%{box-shadow:0 6px 26px rgba(122,92,240,.45)}}',
        '.vco-orb.vco-listening{background:radial-gradient(circle at 35% 30%,#a9f3ff,#38c8f0 55%,#1e88b8);animation:vco-pulse-cyan 1.6s ease-in-out infinite alternate}',
        '@keyframes vco-pulse-cyan{from{box-shadow:0 0 12px rgba(56,217,245,.55)}to{box-shadow:0 0 26px rgba(56,217,245,.95)}}',
        '.vco-orb.vco-thinking{background:radial-gradient(circle at 35% 30%,#ffe1ad,#ffb84d 55%,#d98f22);animation:vco-pulse-amber 2.4s ease-in-out infinite}',
        '@keyframes vco-pulse-amber{0%,100%{box-shadow:0 0 10px rgba(255,184,77,.45)}50%{box-shadow:0 0 24px rgba(255,184,77,.8)}}',
        '.vco-orb.vco-speaking{background:radial-gradient(circle at 35% 30%,#b7ffd6,#3ce08a 55%,#1ea85e);animation:vco-pulse-green .9s ease-in-out infinite alternate}',
        '@keyframes vco-pulse-green{from{box-shadow:0 0 16px rgba(60,224,138,.65)}to{box-shadow:0 0 42px rgba(60,224,138,.98)}}',
        '.vco-panel{position:fixed;right:96px;bottom:120px;width:min(400px,calc(100vw - 120px));height:min(600px,72vh);background:#17191f;color:#e8e9ec;z-index:99990;border-radius:14px;border:1px solid rgba(255,255,255,.09);display:flex;flex-direction:column;font-family:inherit;font-size:13.5px;box-shadow:-12px 20px 60px rgba(0,0,0,.5);overflow:hidden}',
        '.vco-hidden{display:none!important}',
        '.vco-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid rgba(255,255,255,.08)}',
        '.vco-dot{width:9px;height:9px;border-radius:50%;background:#8b93a3;flex:none}',
        '.vco-dot.d-idle{background:#8f7bff}.vco-dot.d-listening{background:#38d9f5}.vco-dot.d-thinking{background:#ffb84d}.vco-dot.d-speaking{background:#3ce08a}',
        '.vco-name{font-weight:600;font-size:14px}',
        '.vco-status{color:#8b93a3;font-size:11.5px;flex:1}',
        '.vco-iconbtn{background:transparent;border:none;color:#9aa0ad;font-size:15px;cursor:pointer;padding:2px 6px}',
        '.vco-iconbtn:hover{color:#e8e9ec}',
        '.vco-msgs{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px}',
        '.vco-msg{display:flex;align-items:flex-start;gap:6px}',
        '.vco-msg.user{justify-content:flex-end}',
        '.vco-bubble{max-width:78%;padding:8px 11px;border-radius:12px;line-height:1.55;word-break:break-word;white-space:pre-wrap}',
        '.vco-msg.user .vco-bubble{background:#35509a;border-bottom-right-radius:4px}',
        '.vco-msg.assistant .vco-bubble{background:#23262e;border-bottom-left-radius:4px}',
        '.vco-msg.err .vco-bubble{background:rgba(179,55,47,.18);border:1px solid rgba(179,55,47,.45);color:#ff9d94;border-bottom-left-radius:4px}',
        '.vco-spark{color:#8f7bff;font-size:11px;margin-top:8px}',
        '.vco-bubble.typing{display:flex;gap:4px;padding:11px 12px}',
        '.vco-tdot{width:6px;height:6px;border-radius:50%;background:#8b93a3;opacity:.4;animation:vco-tb 1.2s infinite}',
        '.vco-tdot:nth-child(2){animation-delay:.2s}.vco-tdot:nth-child(3){animation-delay:.4s}',
        '@keyframes vco-tb{0%,100%{opacity:.25;transform:translateY(0)}50%{opacity:.9;transform:translateY(-3px)}}',
        '.vco-guide{margin:auto;max-width:86%;border:1px dashed rgba(143,123,255,.5);border-radius:12px;padding:14px 16px;color:#b9bfcc;font-size:12.5px;line-height:1.7}',
        '.vco-guide ol{margin:8px 0 10px 18px;padding:0}',
        '.vco-guide a{color:#9db1ff}',
        '.vco-inputrow{display:flex;align-items:flex-end;gap:6px;padding:10px;border-top:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.02)}',
        '.vco-textarea{flex:1;background:#101218;border:1px solid rgba(255,255,255,.12);border-radius:9px;color:#e8e9ec;padding:7px 9px;font-size:13px;line-height:1.45;resize:none;outline:none;height:44px;font-family:inherit;box-sizing:border-box}',
        '.vco-textarea:focus{border-color:#8f7bff}',
        '.vco-mic,.vco-send{width:36px;height:36px;border-radius:9px;border:none;background:#23262e;color:#cfd2da;font-size:16px;cursor:pointer;flex:none}',
        '.vco-send{background:#8f7bff;color:#fff}',
        '.vco-mic.rec{background:#b3372f;color:#fff;animation:vco-ring 1.4s infinite}',
        '@keyframes vco-ring{0%,100%{box-shadow:0 0 0 0 rgba(179,55,47,.5)}50%{box-shadow:0 0 0 7px rgba(179,55,47,0)}}',
        '.vco-mic[disabled],.vco-send[disabled]{opacity:.4;cursor:default}',
        '.vco-drawer{position:absolute;top:0;right:0;bottom:0;width:min(290px,92%);background:#1d2027;border-left:1px solid rgba(255,255,255,.1);padding:12px 14px;overflow-y:auto;transform:translateX(102%);transition:transform .25s ease}',
        '.vco-drawer.open{transform:translateX(0)}',
        '.vco-dhead{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-weight:600;font-size:13.5px}',
        '.vco-row{margin:10px 0}',
        '.vco-lab{display:block;font-size:11.5px;color:#9aa0ad;margin-bottom:4px}',
        '.vco-in{width:100%;box-sizing:border-box;background:#101218;border:1px solid rgba(255,255,255,.12);border-radius:7px;color:#e8e9ec;padding:6px 8px;font-size:12.5px;outline:none;font-family:inherit}',
        'select.vco-in{height:30px}',
        '.vco-kwrap{display:flex;gap:6px}',
        '.vco-checkrow{display:flex;align-items:center;gap:6px;font-size:12.5px}',
        '.vco-btn{background:#8f7bff;color:#fff;border:none;border-radius:7px;padding:6px 12px;font-size:12.5px;cursor:pointer;font-family:inherit}',
        '.vco-btn.danger{background:#b3372f}',
        '.vco-footnote{margin-top:12px;font-size:10.5px;color:#7d828e;line-height:1.5}',
        '.vco-toast{position:fixed;right:24px;bottom:196px;background:rgba(29,32,39,.96);border:1px solid rgba(143,123,255,.45);color:#e8e9ec;padding:8px 13px;border-radius:10px;font-size:12.5px;z-index:99995;opacity:0;transform:translateY(6px);transition:all .25s ease;pointer-events:none;max-width:280px;line-height:1.5}',
        '.vco-toast.show{opacity:1;transform:translateY(0)}'
      ].join('\n')

      exports.inject = []

      exports.apply = function apply(ctx) {
        if (typeof document === 'undefined') return
        cfg = loadCfg()

        // ── styles：官方 styles 服務優先，否則自行注入 <style> ──
        let removeStyles = null
        const stylesSvc = ctx && ctx.get ? ctx.get('styles') : null
        if (stylesSvc && typeof stylesSvc.insert === 'function') {
          stylesSvc.insert(CSS)
        } else {
          const st = document.createElement('style')
          st.setAttribute('data-plugin', PLUGIN_ID)
          st.textContent = CSS
          document.head.appendChild(st)
          removeStyles = () => st.parentNode && st.parentNode.removeChild(st)
        }

        // ── Speaker：年輕女性粵語 TTS 引擎 ──
        const Speaker = {
          _voices: [],
          _stopping: false,
          _active: false,
          get isSpeaking() {
            return this._active
          },
          synth() {
            return typeof window !== 'undefined' ? window.speechSynthesis : null
          },
          supported() {
            const s = this.synth()
            return !!(s && typeof s.speak === 'function')
          },
          ensureVoices() {
            const self = this
            return new Promise((resolve) => {
              const s = self.synth()
              if (!s) return resolve([])
              let vs = s.getVoices()
              if (vs && vs.length) return resolve(vs)
              let done = false
              const fin = () => {
                if (done) return
                done = true
                try {
                  s.removeEventListener('voiceschanged', fin)
                } catch (e) {}
                resolve(s.getVoices() || [])
              }
              try {
                s.addEventListener('voiceschanged', fin, { once: true })
              } catch (e) {
                s.onvoiceschanged = fin
              }
              setTimeout(fin, 3000)
            })
          },
          scoreVoice(v) {
            if (!v || !v.lang) return -100
            const lang = String(v.lang || '').toLowerCase()
            const name = (String(v.name || '') + ' ' + String(v.voiceURI || '')).toLowerCase()
            let s = -10
            if (lang.indexOf('zh-hk') >= 0 || lang.indexOf('yue') === 0) s += 50
            else if (lang.indexOf('zh-tw') >= 0 || lang.indexOf('zh_tw') >= 0) s += 15
            else if (lang.indexOf('zh') === 0) s += 5
            if (/hiumaan|hiugaai|yuenhan|wanyu|female|女|海曼/.test(name)) s += 30
            if (name.indexOf('natural') >= 0 && name.indexOf('online') >= 0) s += 10
            return s
          },
          pickVoice() {
            const vs = this._voices
            if (!vs || !vs.length) return null
            if (cfg.voiceURI) {
              for (const v of vs) {
                if (v.voiceURI === cfg.voiceURI) return v
              }
              return null
            }
            let best = null
            let bs = -1e9
            for (const v of vs) {
              const s = this.scoreVoice(v)
              if (s > bs) {
                bs = s
                best = v
              }
            }
            return bs < 0 ? null : best
          },
          segs(text) {
            let t = String(text || '')
            t = t.replace(/```[\s\S]*?(```|$)/g, ' ')
              .replace(/`([^`]*)`/g, '$1')
              .replace(/\*\*([^*]*)\*\*/g, '$1')
              .replace(/\*([^*\n]*)\*/g, '$1')
              .replace(/^#{1,6}\s*/gm, '')
              .replace(/^[-*]\s+/gm, '')
              .replace(/^\d+\.\s+/gm, '')
              .replace(/\[(.*?)\]\((.*?)\)/g, '$1')
            t = t.replace(/[\u{1F000}-\u{1FAFF}]|[\u{2600}-\u{27BF}]|[\u{FE00}-\u{FE0F}]/gu, '')
            return t.split(/[。！？!?\n]+/).map((s) => s.trim()).filter(Boolean).slice(0, 40)
          },
          stop() {
            this._stopping = true
            this._active = false
            try {
              const s = this.synth()
              if (s) s.cancel()
            } catch (e) {}
          },
          speak(text, hooks) {
            hooks = hooks || {}
            const s = this.synth()
            const segs = this.segs(text)
            if (!s || !segs.length) {
              if (hooks.onDone) hooks.onDone()
              return
            }
            this.stop()
            this._stopping = false
            this._active = true
            const self = this
            let i = 0
            let started = false
            function next() {
              if (self._stopping || i >= segs.length) {
                self._active = false
                if (hooks.onDone) hooks.onDone()
                return
              }
              const u = new SpeechSynthesisUtterance(segs[i++])
              u.lang = 'zh-HK'
              u.rate = cfg.rate
              u.pitch = 1.08
              const v = self.pickVoice()
              if (v) {
                try {
                  u.voice = v
                  u.lang = v.lang
                } catch (e) {}
              }
              u.onstart = function () {
                if (!started) {
                  started = true
                  if (hooks.onStart) hooks.onStart()
                }
              }
              let uttDone = false
              const uttOnce = () => {
                if (uttDone) return
                uttDone = true
                next()
              }
              u.onend = uttOnce
              u.onerror = uttOnce
              try {
                s.speak(u)
              } catch (e) {
                next()
              }
            }
            next()
          }
        }

        // ── 掛載根節點與視圖骨架 ──
        const root = document.createElement('div')
        root.id = 'vco-root'
        document.body.appendChild(root)

        const orb = document.createElement('button')
        orb.type = 'button'
        orb.className = 'vco-orb vco-idle'
        orb.id = 'vco-orb'
        orb.title = '小圓 — 講嘢俾我聽'
        orb.setAttribute('aria-label', '開啟或關閉小圓語音夥伴面板')
        const face = el('span', 'vco-face')
        face.appendChild(el('span', 'vco-eye'))
        face.appendChild(el('span', 'vco-eye'))
        orb.appendChild(face)
        root.appendChild(orb)

        const panel = el('div', 'vco-panel vco-hidden')
        panel.id = 'vco-panel'
        const head = el('div', 'vco-head')
        const dot = el('span', 'vco-dot d-idle')
        head.appendChild(dot)
        head.appendChild(el('span', 'vco-name', '小圓'))
        const statusTxt = el('span', 'vco-status', STATUS_TXT.idle)
        statusTxt.id = 'vco-status'
        head.appendChild(statusTxt)
        const gearBtn = el('button', 'vco-iconbtn', '⚙')
        gearBtn.type = 'button'
        gearBtn.title = '設置'
        head.appendChild(gearBtn)
        const closeBtn = el('button', 'vco-iconbtn', '✕')
        closeBtn.type = 'button'
        closeBtn.title = '收起（Esc）'
        head.appendChild(closeBtn)
        panel.appendChild(head)

        const msgList = el('div', 'vco-msgs')
        msgList.id = 'vco-msgs'
        panel.appendChild(msgList)

        const guide = el('div', 'vco-guide vco-hidden')
        guide.id = 'vco-guide'
        const gt = el('strong', null, '想同我傾偈？三步就夠：')
        guide.appendChild(gt)
        const ol = document.createElement('ol')
        const li1 = document.createElement('li')
        li1.appendChild(document.createTextNode('去 '))
        const a1 = document.createElement('a')
        a1.href = 'https://openrouter.ai/keys'
        a1.target = '_blank'
        a1.rel = 'noopener noreferrer'
        a1.textContent = 'openrouter.ai/keys'
        li1.appendChild(a1)
        li1.appendChild(document.createTextNode(' 拎一條免費 API key'))
        ol.appendChild(li1)
        ol.appendChild(Object.assign(document.createElement('li'), { textContent: '撳右上 ⚙ 打開設置，貼入 key 之後保存' }))
        ol.appendChild(Object.assign(document.createElement('li'), { textContent: '返嚟撳支麥克風，直接講廣東話俾我聽就得喇！' }))
        guide.appendChild(ol)
        const gbtn = el('button', 'vco-btn', '而家打開設置')
        gbtn.type = 'button'
        gbtn.addEventListener('click', openDrawer)
        guide.appendChild(gbtn)
        panel.appendChild(guide)

        const inputRow = el('div', 'vco-inputrow')
        const input = document.createElement('textarea')
        input.className = 'vco-textarea'
        input.id = 'vco-input'
        input.rows = 2
        input.placeholder = '講嘢或者打字俾小圓……'
        inputRow.appendChild(input)
        const micBtn = el('button', 'vco-mic', '🎤')
        micBtn.type = 'button'
        micBtn.title = '撳一下開始講嘢'
        inputRow.appendChild(micBtn)
        const sendBtn = el('button', 'vco-send', '➤')
        sendBtn.type = 'button'
        sendBtn.title = '送出（Enter）'
        inputRow.appendChild(sendBtn)
        panel.appendChild(inputRow)

        // ── 設置抽屜 ──
        const drawer = el('div', 'vco-drawer')
        drawer.id = 'vco-drawer'
        const dhead = el('div', 'vco-dhead')
        dhead.appendChild(el('span', null, '設置'))
        const dclose = el('button', 'vco-iconbtn', '✕')
        dclose.type = 'button'
        dclose.title = '收起設置'
        dhead.appendChild(dclose)
        drawer.appendChild(dhead)

        const rowKey = el('div', 'vco-row')
        rowKey.appendChild(el('label', 'vco-lab', 'OpenRouter API key'))
        const kwrap = el('div', 'vco-kwrap')
        const keyIn = document.createElement('input')
        keyIn.className = 'vco-in'
        keyIn.type = 'password'
        keyIn.value = cfg.apiKey
        keyIn.placeholder = 'sk-or-v1-...'
        keyIn.setAttribute('autocomplete', 'off')
        kwrap.appendChild(keyIn)
        const ksave = el('button', 'vco-btn', '保存')
        ksave.type = 'button'
        kwrap.appendChild(ksave)
        rowKey.appendChild(kwrap)
        drawer.appendChild(rowKey)

        const rowModel = el('div', 'vco-row')
        rowModel.appendChild(el('label', 'vco-lab', '大腦模型（OpenRouter）'))
        const modelSel = document.createElement('select')
        modelSel.className = 'vco-in'
        for (const m of MODELS) modelSel.appendChild(new Option(m[1], m[0]))
        modelSel.value = cfg.model
        rowModel.appendChild(modelSel)
        drawer.appendChild(rowModel)

        const rowLang = el('div', 'vco-row')
        rowLang.appendChild(el('label', 'vco-lab', '語音辨識語言'))
        const langSel = document.createElement('select')
        langSel.className = 'vco-in'
        for (const l of REC_LANGS) langSel.appendChild(new Option(l[1], l[0]))
        langSel.value = cfg.recLang
        rowLang.appendChild(langSel)
        drawer.appendChild(rowLang)

        const rowTts = el('div', 'vco-row')
        rowTts.appendChild(el('span', 'vco-lab', '回答朗讀（TTS）'))
        const checkrow = el('label', 'vco-checkrow')
        const ttsChk = document.createElement('input')
        ttsChk.type = 'checkbox'
        ttsChk.checked = !!cfg.ttsOn
        checkrow.appendChild(ttsChk)
        checkrow.appendChild(document.createTextNode(' 用女聲朗讀我的回答'))
        rowTts.appendChild(checkrow)
        drawer.appendChild(rowTts)

        const rowRate = el('div', 'vco-row')
        const rateLab = el('label', 'vco-lab', '')
        function updRateLabel() {
          rateLab.textContent = '朗讀速度 ' + Number(cfg.rate).toFixed(2) + 'x'
        }
        rowRate.appendChild(rateLab)
        const rateIn = document.createElement('input')
        rateIn.type = 'range'
        rateIn.min = '0.7'
        rateIn.max = '1.3'
        rateIn.step = '0.05'
        rateIn.value = String(cfg.rate)
        rateIn.style.width = '100%'
        rowRate.appendChild(rateIn)
        drawer.appendChild(rowRate)

        const rowVoice = el('div', 'vco-row')
        rowVoice.appendChild(el('label', 'vco-lab', '聲線'))
        const voiceSel = document.createElement('select')
        voiceSel.className = 'vco-in'
        voiceSel.appendChild(new Option('自動挑選最佳女聲（AUTO）', ''))
        rowVoice.appendChild(voiceSel)
        drawer.appendChild(rowVoice)

        const clearBtn = el('button', 'vco-btn danger', '清除對話')
        clearBtn.type = 'button'
        drawer.appendChild(clearBtn)

        drawer.appendChild(el('p', 'vco-footnote', 'API key 以明文保存在本機瀏覽器 localStorage（鍵 ' + LS_CONFIG + '）；請求由你的瀏覽器直發 OpenRouter。請勿在共用電腦使用。'))
        panel.appendChild(drawer)
        root.appendChild(panel)

        // ── toast 提示 ──
        let hintTimer = null
        let toastEl = null
        function hint(msg) {
          if (!msg) return
          if (toastEl && toastEl.parentNode) toastEl.parentNode.removeChild(toastEl)
          toastEl = el('div', 'vco-toast', msg)
          root.appendChild(toastEl)
          requestAnimationFrame(() => toastEl.classList.add('show'))
          clearTimeout(hintTimer)
          hintTimer = setTimeout(() => {
            if (toastEl && toastEl.classList) toastEl.classList.remove('show')
            setTimeout(() => {
              if (toastEl && toastEl.parentNode) toastEl.parentNode.removeChild(toastEl)
              if (toastEl && toastEl.classList && !toastEl.classList.contains('show')) toastEl = null
            }, 300)
          }, 3200)
        }

        // ── 狀態機 ──
        const STATE_CLS = { idle: 'vco-idle', listening: 'vco-listening', thinking: 'vco-thinking', speaking: 'vco-speaking' }
        function orbState(state) {
          const cls = STATE_CLS[state] || STATE_CLS.idle
          orb.className = 'vco-orb ' + cls
          dot.className = 'vco-dot d-' + (STATE_CLS[state] ? state : 'idle')
        }
        function setStatus(state) {
          statusTxt.textContent = STATUS_TXT[state] || STATUS_TXT.idle
        }
        function setMicUI(on) {
          micBtn.classList.toggle('rec', !!on)
          micBtn.title = on ? '停止聆聽' : '撳一下開始講嘢'
        }

        // ── 面板開合 ──
        function openPanel() {
          panel.classList.remove('vco-hidden')
          setTimeout(() => input.focus(), 60)
        }
        function closePanel() {
          panel.classList.add('vco-hidden')
          closeDrawer()
        }
        function togglePanel() {
          if (panel.classList.contains('vco-hidden')) openPanel()
          else closePanel()
        }
        function openDrawer() {
          drawer.classList.add('open')
        }
        function closeDrawer() {
          drawer.classList.remove('open')
        }
        function toggleDrawer() {
          drawer.classList.toggle('open')
        }
        orb.addEventListener('click', togglePanel)
        closeBtn.addEventListener('click', closePanel)
        gearBtn.addEventListener('click', toggleDrawer)
        dclose.addEventListener('click', closeDrawer)

        // ── Esc：先關抽屜，再關面板 ──
        function onKey(ev) {
          if (ev.key !== 'Escape') return
          if (drawer.classList.contains('open')) closeDrawer()
          else if (!panel.classList.contains('vco-hidden')) closePanel()
        }
        document.addEventListener('keydown', onKey, true)

        // ── 歷史與渲染 ──
        let pending = false

        function addMsg(role, text) {
          const row = el('div', 'vco-msg ' + role)
          if (role === 'assistant') row.appendChild(el('span', 'vco-spark', '✦'))
          const b = el('div', 'vco-bubble')
          b.textContent = text
          row.appendChild(b)
          msgList.appendChild(row)
          msgList.scrollTop = msgList.scrollHeight
        }
        function showTyping() {
          const row = el('div', 'vco-msg assistant')
          const b = el('div', 'vco-bubble typing')
          for (let i = 0; i < 3; i++) b.appendChild(el('span', 'vco-tdot'))
          row.appendChild(b)
          msgList.appendChild(row)
          msgList.scrollTop = msgList.scrollHeight
          return row
        }
        function removeTyping(node) {
          if (node && node.parentNode) node.parentNode.removeChild(node)
        }
        function refreshGuide() {
          guide.classList.toggle('vco-hidden', !!(cfg.apiKey || (histArr && histArr.length)))
        }
        function pushHistory(role, text) {
          histArr.push({ role: role, content: String(text || '') })
          saveHistory(histArr)
        }

        const rec = createRecognizer()
        if (!rec.supported) {
          micBtn.disabled = true
          micBtn.title = '此瀏覽器唔支援語音辨識'
        }

        // ── 送出主流程 ──
        async function submitText(raw) {
          const text = String(raw || '').trim()
          if (!text) return
          if (pending) {
            hint('我仲諗緊嘢，等我一陣先～')
            input.value = text
            return
          }
          if (!String(cfg.apiKey || '').trim()) {
            hint(mapChatError('NO_KEY'))
            refreshGuide()
            openDrawer()
            return
          }
          Speaker.stop()
          if (rec.active) rec.pauseForSpeech()
          setMicUI(false)
          pending = true
          sendBtn.disabled = true
          closeDrawer()
          orbState('thinking')
          setStatus('thinking')
          addMsg('user', text)
          pushHistory('user', text)
          refreshGuide()
          const tp = showTyping()
          try {
            const reply = await chatRequest(text)
            removeTyping(tp)
            addMsg('assistant', reply)
            pushHistory('assistant', reply)
            if (cfg.ttsOn && Speaker.supported()) {
              Speaker.speak(reply, {
                onStart: () => {
                  orbState('speaking')
                  setStatus('speaking')
                },
                onDone: () => {
                  if (!pending) {
                    orbState('idle')
                    setStatus('idle')
                  }
                }
              })
            } else {
              orbState('idle')
              setStatus('idle')
            }
          } catch (e) {
            removeTyping(tp)
            const code = e && e.code ? e.code : 'UNKNOWN'
            addMsg('err', mapChatError(code))
            orbState('idle')
            setStatus('idle')
          } finally {
            pending = false
            sendBtn.disabled = false
          }
        }

        // ── 麥克風 ──
        function micToggle() {
          if (!rec.supported) {
            hint('此瀏覽器唔支援語音辨識，改用打字啦～')
            return
          }
          if (rec.active) {
            rec.stop()
            setMicUI(false)
            orbState('idle')
            setStatus('idle')
            return
          }
          if (pending) {
            hint('等我答先啦～')
            return
          }
          if (Speaker.isSpeaking) Speaker.stop()
          const ok = rec.start({
            onInterim: (draft) => {
              input.value = draft
            },
            onFinal: (t) => {
              setMicUI(false)
              submitText(t)
            },
            onError: (c) => {
              hint(MIC_ERR[c] || ('語音辨識出錯：' + c))
            },
            onEnd: () => {
              setMicUI(false)
              if (!pending && !Speaker.isSpeaking) {
                orbState('idle')
                setStatus('idle')
              }
            }
          })
          if (!ok) {
            setMicUI(false)
            hint('麥克風啟動失敗，再試過一次啦～')
            orbState('idle')
            setStatus('idle')
            return
          }
          setMicUI(true)
          orbState('listening')
          setStatus('listening')
        }
        micBtn.addEventListener('click', micToggle)

        // ── 文字輸入 ──
        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' && !ev.shiftKey) {
            ev.preventDefault()
            const t = input.value
            input.value = ''
            submitText(t)
          }
        })
        sendBtn.addEventListener('click', () => {
          const t = input.value
          input.value = ''
          submitText(t)
        })

        // ── 設置事件 ──
        ksave.addEventListener('click', () => {
          saveCfg({ apiKey: keyIn.value.trim() })
          refreshGuide()
          hint(keyIn.value.trim() ? 'key 存好喇！可以開口講嘢咯～' : '已清除 key。')
          closeDrawer()
        })
        keyIn.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') ksave.click()
        })
        modelSel.addEventListener('change', () => saveCfg({ model: modelSel.value }))
        langSel.addEventListener('change', () => saveCfg({ recLang: langSel.value }))
        ttsChk.addEventListener('change', () => saveCfg({ ttsOn: ttsChk.checked }))
        rateIn.addEventListener('input', () => {
          cfg.rate = Number(rateIn.value)
          updRateLabel()
        })
        rateIn.addEventListener('change', () => {
          saveCfg({ rate: Number(rateIn.value) })
        })
        voiceSel.addEventListener('change', () => saveCfg({ voiceURI: voiceSel.value }))
        clearBtn.addEventListener('click', () => {
          histArr = []
          try {
            localStorage.removeItem(LS_HISTORY)
          } catch (e) {}
          msgList.innerHTML = ''
          refreshGuide()
          hint('對話已清晒，重新開始～')
        })

        async function refreshVoices() {
          try {
            const vs = await Speaker.ensureVoices()
            Speaker._voices = vs || []
            voiceSel.innerHTML = ''
            if (!vs || !vs.length) {
              voiceSel.disabled = true
              voiceSel.appendChild(new Option('搵唔到可用聲線', ''))
              return
            }
            voiceSel.disabled = false
            voiceSel.appendChild(new Option('自動挑選最佳女聲（AUTO）', ''))
            const sorted = vs.slice().sort((a, b) => Speaker.scoreVoice(b) - Speaker.scoreVoice(a))
            for (const v of sorted) voiceSel.appendChild(new Option(v.name + ' [' + v.lang + ']', v.voiceURI))
            if (cfg.voiceURI) {
              let found = false
              for (const o of voiceSel.options) {
                if (o.value === cfg.voiceURI) found = true
              }
              voiceSel.value = found ? cfg.voiceURI : ''
            } else voiceSel.value = ''
          } catch (e) {}
        }

        // ── 歷史還原 ──
        let histArr = loadHistory()
        for (const m of histArr) addMsg(m.role, m.content)
        refreshGuide()
        updRateLabel()
        Speaker.ensureVoices().then(refreshVoices)

        // ── 卸載清理 ──
        ctx.effect(
          () => () => {
            document.removeEventListener('keydown', onKey, true)
            clearTimeout(hintTimer)
            try {
              rec.stop()
            } catch (e) {}
            Speaker.stop()
            if (root.parentNode) root.parentNode.removeChild(root)
            if (removeStyles) removeStyles()
          },
          'voice-companion: lifecycle'
        )
      }

      return module.exports
    },
  })
})()
