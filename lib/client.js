// dsh-voice-companion — client half v0.2.0（小圓：主會話語音化身）
//
// 經典腳本工廠 bundle：window.__ModuleLoader__.load({id, factory(require)}) -> exports
// 形狀與官方插件一致：無 import/export 語句、無 JSX、全部代碼封裝在工廠體內。
//
// v0.2 架構變更：小圓不再自帶 OpenRouter 大腦，而是主會話的「聲音化身」——
//   * 撳圓球開麥（Web Speech API，連續聽寫）→ 轉文字經官方
//     inputActions.setDraft 路徑注入主聊天輸入框 → 你按 Enter 送出
//   * 主會話（帶完整上下文）回答後，MutationObserver 偵測畫面新出現的
//     回覆文本塊，用年輕女性粵語聲自動朗讀，朗讀時圓球綠光微亮
//   * 設置僅餘：朗讀模式（跟麥克風／全部新訊息／關）、辨識語言、聲線、速度
//
// 朗讀偵測為啟發式（排除插件自身節點與輸入控件、去重哈希、選最小文本塊），
// 極少數情況可能漏讀或誤讀非對話文本；README 有詳細說明。
;(function () {
  window.__ModuleLoader__.load({
    id: 'dsh-voice-companion',
    factory: (require) => {
      var module = { exports: {} }
      var exports = module.exports
      Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

      const React = require('react')
      const h = React.createElement

      const PLUGIN_ID = 'dsh-voice-companion'
      const ROOT_ID = 'vco-root'
      const LS_CONFIG = 'dsh_vc_config'
      const LS_HISTORY = 'dsh_vc_history' // 舊版獨立對話歷史，載入時清除
      const ORB_TITLE = '小圓 — 單擊開/收麥；右鍵＝設置'
      const SPEAK_WINDOW_MS = 90000 // 「跟麥克風」模式：講完後 90 秒朗讀窗口

      const REC_LANGS = [
        ['zh-HK', '粵語／香港繁中（默認）'],
        ['yue-Hant-HK', '廣東話（完整標記）'],
        ['zh-TW', '台灣國語'],
        ['zh-CN', '大陸普通話'],
        ['en-US', '英語']
      ]

      const SPEAK_MODES = [
        ['mic', '跟住我講嘢之後（推薦）'],
        ['always', '朗讀所有新訊息'],
        ['off', '關閉朗讀']
      ]

      const STATUS_TXT = {
        idle: '得閒中',
        listening: '聽緊你講嘢',
        speaking: '講緊嘢'
      }

      const MIC_ERR = {
        'not-allowed': '你冇俾麥克風權限，喺地址欄允許返先再嚟過～',
        'audio-capture': '搵唔到麥克風裝置喎。',
        'network': '語音服務網絡唔通，遲啲再試啦。',
        'no-speech': '聽極都冇聲喎，湊近啲再講一次？'
      }

      const CFG_DEF = { speakMode: 'mic', recLang: 'zh-HK', rate: 1, voiceURI: '' }

      let cfg = null // apply() 內立即初始化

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

      function el(tag, cls, text) {
        const n = document.createElement(tag)
        if (cls) n.className = cls
        if (text != null) n.textContent = text
        return n
      }

      /** 語音終稿接到草稿尾：CJK 直連、ASCII 補空格（照抄已驗證語義） */
      function joinDraft(draft, chunk) {
        const text = String(chunk || '').trim()
        if (!text) return draft
        if (!draft) return text
        const left = draft.slice(-1)
        const right = text.slice(0, 1)
        const sep = /[A-Za-z0-9]/.test(left) && /[A-Za-z0-9]/.test(right) ? ' ' : ''
        return draft + sep + text
      }

      /** 主輸入框橋：slot 組件把最新的 inputActions / draft 持續回填到模組級引用 */
      const bridge = { actions: null, draft: '' }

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
              inst.continuous = true // 連續聽寫：多句之間不斷線
              inst.interimResults = true
              H = h || {}
              inst.onresult = function (ev) {
                let interim = ''
                const finals = []
                for (let i = ev.resultIndex; i < ev.results.length; i++) {
                  const r = ev.results[i]
                  if (r.isFinal) finals.push(r[0].transcript)
                  else interim += r[0].transcript
                }
                if (interim && H.onInterim) H.onInterim(interim)
                for (const f of finals) {
                  if (f && H.onFinal) H.onFinal(f.trim())
                }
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
          }
        }
      }

      // ── 年輕女性粵語 TTS 引擎（帶播放隊列與代幣防串音）──
      const Speaker = {
        _voices: [],
        _busy: false,
        _stopping: false,
        _gen: 0,
        _q: [],
        _doneCb: null,
        _onStart: null,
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
          this._gen++
          this._q = []
          try {
            const s = this.synth()
            if (s) s.cancel()
          } catch (e) {}
          this._busy = false
          this._stopping = false
          if (this._doneCb) {
            const cb = this._doneCb
            this._doneCb = null
            cb()
          }
        },
        say(text, doneCb) {
          const t = String(text || '').trim()
          if (!t) return
          if (this._q.length > 8) return // 防洪：積壓時丟棄新訊息
          this._q.push(t)
          if (doneCb) this._doneCb = doneCb
          this._drain()
        },
        _drain() {
          if (this._busy) return
          const self = this
          const s = this.synth()
          if (!s) {
            this._q = []
            if (this._doneCb) {
              const cb = this._doneCb
              this._doneCb = null
              cb()
            }
            return
          }
          this._busy = true
          const gen = this._gen
          let started = false
          function step() {
            if (gen !== self._gen) return // 代幣失效：已停播
            if (!self._q.length) {
              self._busy = false
              if (self._doneCb) {
                const cb = self._doneCb
                self._doneCb = null
                cb()
              }
              return
            }
            const parts = self.segs(self._q.shift())
            if (!parts.length) {
              setTimeout(step, 0)
              return
            }
            let i = 0
            function next() {
              if (gen !== self._gen) return
              if (i >= parts.length) {
                setTimeout(step, 0)
                return
              }
              const u = new SpeechSynthesisUtterance(parts[i++])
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
              if (!started) {
                started = true
                if (self._onStart) self._onStart()
              }
              const fin = () => {
                u.onend = null
                u.onerror = null
                next()
              }
              u.onend = fin
              u.onerror = fin
              try {
                s.speak(u)
              } catch (e) {
                next()
              }
            }
            next()
          }
          step()
        }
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
        '.vco-orb.vco-speaking{background:radial-gradient(circle at 35% 30%,#b7ffd6,#3ce08a 55%,#1ea85e);animation:vco-pulse-green .9s ease-in-out infinite alternate}',
        '@keyframes vco-pulse-green{from{box-shadow:0 0 16px rgba(60,224,138,.65)}to{box-shadow:0 0 42px rgba(60,224,138,.98)}}',
        '.vco-chip{position:fixed;right:96px;bottom:140px;background:rgba(29,32,39,.92);border:1px solid rgba(143,123,255,.4);color:#e8e9ec;padding:5px 11px;border-radius:999px;font-size:12px;z-index:99990;opacity:0;transition:opacity .2s ease;pointer-events:none;max-width:220px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.vco-chip.show{opacity:1}',
        '.vco-drawer{position:fixed;right:24px;bottom:196px;width:min(300px,86vw);max-height:min(430px,62vh);overflow-y:auto;background:#1d2027;border:1px solid rgba(255,255,255,.12);border-radius:12px;z-index:99992;padding:12px 14px;font-family:inherit;display:none}',
        '.vco-drawer.open{display:block}',
        '.vco-dhead{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-weight:600;font-size:13.5px;color:#e8e9ec}',
        '.vco-iconbtn{background:transparent;border:none;color:#9aa0ad;font-size:15px;cursor:pointer;padding:2px 6px}',
        '.vco-iconbtn:hover{color:#e8e9ec}',
        '.vco-row{margin:10px 0}',
        '.vco-lab{display:block;font-size:11.5px;color:#9aa0ad;margin-bottom:4px}',
        '.vco-in{width:100%;box-sizing:border-box;background:#101218;border:1px solid rgba(255,255,255,.12);border-radius:7px;color:#e8e9ec;padding:6px 8px;font-size:12.5px;outline:none;font-family:inherit}',
        'select.vco-in{height:30px}',
        '.vco-rateval{font-size:11.5px;color:#9aa0ad;margin-left:6px}',
        '.vco-footnote{margin-top:10px;font-size:10.5px;color:#7d828e;line-height:1.5}',
        '.vco-toast{position:fixed;right:24px;bottom:150px;background:rgba(29,32,39,.96);border:1px solid rgba(143,123,255,.45);color:#e8e9ec;padding:8px 13px;border-radius:10px;font-size:12.5px;z-index:99995;opacity:0;transform:translateY(6px);transition:all .25s ease;pointer-events:none;max-width:300px;line-height:1.5}',
        '.vco-toast.show{opacity:1;transform:translateY(0)}'
      ].join('\n')

      exports.inject = ['slots']

      exports.apply = function apply(ctx) {
        if (typeof document === 'undefined') return
        cfg = loadCfg()
        try {
          localStorage.removeItem(LS_HISTORY) // 舊版獨立對話數據一次性清理
        } catch (e) {}

        // ── 樣式：官方 styles 服務優先，否則自行注入 ──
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

        // ── 掛載根 ──
        const root = document.createElement('div')
        root.id = ROOT_ID
        document.body.appendChild(root)

        const orb = document.createElement('button')
        orb.type = 'button'
        orb.className = 'vco-orb vco-idle'
        orb.title = ORB_TITLE
        orb.setAttribute('aria-label', '小圓語音化身：開關麥克風聽寫')
        const face = el('span', 'vco-face')
        face.appendChild(el('span', 'vco-eye'))
        face.appendChild(el('span', 'vco-eye'))
        orb.appendChild(face)
        root.appendChild(orb)

        const chip = el('span', 'vco-chip')
        chip.id = 'vco-chip'
        root.appendChild(chip)

        // ── 設置抽屜 ──
        const drawer = el('div', 'vco-drawer')
        drawer.id = 'vco-drawer'
        const dhead = el('div', 'vco-dhead')
        dhead.appendChild(el('span', null, '小圓設置'))
        const dclose = el('button', 'vco-iconbtn', '✕')
        dclose.type = 'button'
        dclose.title = '收起（Esc）'
        dhead.appendChild(dclose)
        drawer.appendChild(dhead)

        const rowMode = el('div', 'vco-row')
        rowMode.appendChild(el('label', 'vco-lab', '朗讀模式'))
        const modeSel = document.createElement('select')
        modeSel.className = 'vco-in'
        for (const m of SPEAK_MODES) modeSel.appendChild(new Option(m[1], m[0]))
        modeSel.value = cfg.speakMode
        rowMode.appendChild(modeSel)
        drawer.appendChild(rowMode)

        const rowLang = el('div', 'vco-row')
        rowLang.appendChild(el('label', 'vco-lab', '語音辨識語言'))
        const langSel = document.createElement('select')
        langSel.className = 'vco-in'
        for (const l of REC_LANGS) langSel.appendChild(new Option(l[1], l[0]))
        langSel.value = cfg.recLang
        rowLang.appendChild(langSel)
        drawer.appendChild(rowLang)

        const rowVoice = el('div', 'vco-row')
        rowVoice.appendChild(el('label', 'vco-lab', '聲線'))
        const voiceSel = document.createElement('select')
        voiceSel.className = 'vco-in'
        voiceSel.appendChild(new Option('自動挑選最佳女聲（AUTO）', ''))
        rowVoice.appendChild(voiceSel)
        drawer.appendChild(rowVoice)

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

        drawer.appendChild(el('p', 'vco-footnote', '講完嘢撳 Enter 送出；新回覆會自動朗讀（實驗性偵測）。設置保存在本機瀏覽器 localStorage。'))
        root.appendChild(drawer)

        // ── toast ──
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
            }, 300)
          }, 3200)
        }

        // ── 狀態機 ──
        const STATE_CLS = { idle: 'vco-idle', listening: 'vco-listening', speaking: 'vco-speaking' }
        function orbState(state) {
          const cls = STATE_CLS[state] || STATE_CLS.idle
          orb.className = 'vco-orb ' + cls
        }
        let chipTimer = null
        function setChip(txt, sticky) {
          chip.textContent = txt
          chip.classList.add('show')
          clearTimeout(chipTimer)
          if (!sticky) chipTimer = setTimeout(() => chip.classList.remove('show'), 2600)
        }
        function setStatus(state) {
          setChip(STATUS_TXT[state] || STATUS_TXT.idle, state !== 'idle')
        }

        // ── 抽屜開合 ──
        function toggleDrawer() {
          drawer.classList.toggle('open')
        }
        function closeDrawer() {
          drawer.classList.remove('open')
        }
        dclose.addEventListener('click', closeDrawer)
        // ── 朗讀窗口與去重 ──
        let armedUntil = 0
        const seenCache = []
        const seenSet = new Set()
        function remember(text) {
          if (seenSet.has(text)) return true
          seenSet.add(text)
          seenCache.push(text)
          if (seenCache.length > 300) {
            const old = seenCache.shift()
            seenSet.delete(old)
          }
          return false
        }
        function armed() {
          if (cfg.speakMode === 'always') return true
          if (cfg.speakMode !== 'mic') return false
          return Date.now() <= armedUntil
        }
        function armWindow() {
          if (cfg.speakMode === 'mic') armedUntil = Date.now() + SPEAK_WINDOW_MS
        }

        // ── 朗讀偵測（啟發式 MutationObserver）──
        const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'SVG', 'CANVAS', 'TEMPLATE', 'LINK', 'META'])
        function pickSpeakables(nodes) {
          const cands = []
          for (const n of nodes) {
            if (!n || n.nodeType !== 1) continue
            if (n.id === ROOT_ID) continue
            if (n.closest && n.closest('#' + ROOT_ID)) continue
            const tag = n.tagName
            if (SKIP_TAGS.has(tag)) continue
            let txt = ''
            try {
              txt = (n.innerText || n.textContent || '').trim()
            } catch (e) {
              txt = ''
            }
            if (txt.length < 2 || txt.length > 900) continue
            if (n.querySelector && n.querySelector('textarea,input,select')) continue
            cands.push({ node: n, txt: txt })
          }
          const picks = []
          for (let i = 0; i < cands.length; i++) {
            let nested = false
            for (let j = 0; j < cands.length; j++) {
              if (i === j) continue
              if (cands[i].node.contains(cands[j].node)) {
                nested = true
                break
              }
            }
            if (!nested) picks.push(cands[i])
          }
          return picks
        }
        const obs = new MutationObserver((muts) => {
          if (!armed()) return
          const added = []
          for (const m of muts) {
            for (const n of m.addedNodes) added.push(n)
          }
          if (!added.length) return
          const picks = pickSpeakables(added)
          for (const p of picks) {
            if (remember(p.txt)) continue
            Speaker.say(p.txt)
          }
        })
        obs.observe(document.body, { childList: true, subtree: true })
        Speaker._onStart = () => {
          orbState('speaking')
          setStatus('speaking')
        }

        // ── 麥克風主流程 ──
        const rec = createRecognizer()
        function micToggle() {
          if (!rec.supported) {
            hint('此瀏覽器唔支援語音辨識，改用打字啦～')
            return
          }
          if (!window.isSecureContext) {
            hint('要用 http://127.0.0.1:3080 或 HTTPS 先可以用到咪高峰')
            return
          }
          if (rec.active) {
            rec.stop()
            return
          }
          if (!bridge.actions || typeof bridge.actions.setDraft !== 'function') {
            hint('主輸入框橋未就緒，等一秒再撳過～')
            return
          }
          const ok = rec.start({
            onInterim: (d) => setChip('聽緊：' + String(d).slice(-24), true),
            onFinal: (t) => {
              if (!t) return
              const cur = typeof bridge.draft === 'string' ? bridge.draft : ''
              const next = joinDraft(cur, t)
              try {
                bridge.actions.setDraft(next)
                armWindow()
                setChip('已輸入，撳 Enter 送出～')
              } catch (e) {
                hint('注入輸入框失敗：' + String(e && e.message || e))
              }
            },
            onError: (c) => hint(MIC_ERR[c] || ('語音辨識出錯：' + c)),
            onEnd: () => {
              orbState('idle')
              setStatus('idle')
            }
          })
          if (!ok) {
            hint('麥克風啟動失敗，再試過一次啦～')
            return
          }
          orbState('listening')
          setStatus('listening')
        }
        orb.addEventListener('click', micToggle)
        orb.addEventListener('contextmenu', (ev) => {
          ev.preventDefault()
          toggleDrawer()
        })

        // ── 設置事件 ──
        modeSel.addEventListener('change', () => saveCfg({ speakMode: modeSel.value }))
        langSel.addEventListener('change', () => saveCfg({ recLang: langSel.value }))
        rateIn.addEventListener('input', () => {
          cfg.rate = Number(rateIn.value)
          updRateLabel()
        })
        rateIn.addEventListener('change', () => saveCfg({ rate: Number(rateIn.value) }))
        voiceSel.addEventListener('change', () => saveCfg({ voiceURI: voiceSel.value }))
        function onKey(ev) {
          if (ev.key !== 'Escape') return
          if (drawer.classList.contains('open')) closeDrawer()
        }
        document.addEventListener('keydown', onKey, true)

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
        updRateLabel()
        Speaker.ensureVoices().then(refreshVoices)

        // ── slot：隱形橋接組件，持續回填 inputActions／draft ──
        function BridgeComponent(props) {
          try {
            if (props && props.inputActions && typeof props.inputActions.setDraft === 'function') {
              bridge.actions = props.inputActions
            }
            if (props && props.input && typeof props.input.draft === 'string') {
              bridge.draft = props.input.draft
            }
          } catch (e) {}
          return h('span', { className: 'vco-bridge', style: { display: 'none' } })
        }

        const slots = ctx && ctx.get ? ctx.get('slots') : null
        if (slots && typeof slots.inject === 'function') {
          slots.inject('conversation.input.left', () =>
            slots.register({ name: 'conversation.input.left', id: PLUGIN_ID, order: 30 }, BridgeComponent),
          )
        } else {
          console.warn('[dsh-voice-companion] slots 服務不可用：聽寫無法注入主輸入框，只保留朗讀功能')
        }

        // ── 卸載清理 ──
        ctx.effect(
          () => () => {
            document.removeEventListener('keydown', onKey, true)
            clearTimeout(hintTimer)
            clearTimeout(chipTimer)
            try {
              obs.disconnect()
            } catch (e) {}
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
