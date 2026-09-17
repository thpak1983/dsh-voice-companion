// dsh-voice-companion — client half v0.5.0（小圓：主會話語音化身）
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
        connecting: '接緊線…',
        listening: '聽緊你講嘢',
        speaking: '講緊嘢'
      }

      const MIC_ERR = {
        'not-allowed': '你冇俾麥克風權限，喺地址欄允許返先再嚟過～',
        'audio-capture': '搵唔到麥克風裝置喎。',
        'network': '語音服務網絡唔通，遲啲再試啦。',
        'no-speech': '聽極都冇聲喎，湊近啲再講一次？'
      }

      // ── Qwen3.5-Omni 即時語音對話（DashScope realtime WebSocket）──
      // API key 唔會存入本 repo：安裝後喺瀏覽器 console／設置抽屜注入（用你嘅 DashScope key）。
      // 文檔：platform.qianwenai.com/docs/api-reference/real-time-multimodal/client-events
      const QWEN_MODEL_DEFAULT = 'qwen3.5-omni-flash-realtime'
      // 默認聲：Cantonese–Kiki（甜妹鄰家聲 · 原生粵語）；另一粵語聲 Rocky（風趣幽默）
      const QWEN_VOICE_DEFAULT = 'Kiki'
      const CFG_DEF = { speakMode: 'mic', recLang: 'zh-HK', rate: 1, voiceURI: '', qwenModel: QWEN_MODEL_DEFAULT, qwenVoice: QWEN_VOICE_DEFAULT, qwenKey: '', qwenRegion: 'intl' }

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
        // `inst` 永遠指向「當前生效」嗰個 SpeechRecognition。舊 instance 被 abort()
        // 之後，佢嘅 onend／onresult 係異步遲到嘅：如果唔用身分比對守住，遲到嘅
        // onend 會將啱啱開好嘅新 instance 一併 `inst = null` 殺埋，兼誤報 onEnd，
        // 令圓球狀態錯亂（快速連撳就重現）。每個 handler 都先驗 `inst !== me`。
        let inst = null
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
            const H = h || {} // 逐次 start 各自捉住自己嘅 handlers，唔會被下一次覆蓋
            let me = null
            try {
              me = new Ctor()
              inst = me
              me.lang = langTag(cfg.recLang)
              me.continuous = true // 連續聽寫：多句之間不斷線
              me.interimResults = true
              me.onresult = function (ev) {
                if (inst !== me) return // 舊 instance 遲到嘅結果：丟棄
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
              me.onerror = function (ev) {
                if (inst !== me) return
                const c = ev && ev.error ? ev.error : 'unknown'
                if (c === 'aborted') return
                if (H.onError) H.onError(c)
              }
              me.onend = function () {
                if (inst !== me) return // 已經被新一輪 start 取代：唔好殺新 instance
                inst = null
                if (H.onEnd) H.onEnd()
              }
              me.start()
              return true
            } catch (err) {
              if (inst === me) inst = null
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
        _gen: 0,
        _q: [],
        _doneCb: null,
        _onStart: null,
        _onIdle: null,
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
        stripMd(text) {
          let t = String(text || '')
          t = t.replace(/```[\s\S]*?(```|$)/g, ' ')
            .replace(/`([^`]*)`/g, '$1')
            .replace(/\*\*([^*]*)\*\*/g, '$1')
            .replace(/\*([^*\n]*)\*/g, '$1')
            .replace(/^#{1,6}\s*/gm, '')
            .replace(/^[-*]\s+/gm, '')
            // 序號「1.」唔要求後面有空格都剝：串流 delta 可能啱啱斷喺「1.」尾巴
            .replace(/^\d+[.、．]\s*/gm, '')
            .replace(/\[(.*?)\]\((.*?)\)/g, '$1')
          t = t.replace(/[\u{1F000}-\u{1FAFF}]|[\u{2600}-\u{27BF}]|[\u{FE00}-\u{FE0F}]/gu, '')
          // 箭嘴／點符／幾何符號／製表符：zh-HK 聲會讀得差甚至卡死
          t = t.replace(/[\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}\u{25A0}-\u{25FF}\u{2500}-\u{257F}\u{2022}\u{00B7}\u{2605}\u{2606}]/gu, ' ')
          return t
        },
        segs(text) {
          const t = this.stripMd(text)
          return t.split(/[。！？!?\n]+/).map((s) => s.trim()).filter(Boolean)
            .filter((s) => !/^[\d\s.。、·．]+$/.test(s)) // 淨數字／標點嘅段（「1.」→「一點」）唔讀
            .slice(0, 40)
        },
        stop() {
          this._gen++
          this._q = []
          try {
            const s = this.synth()
            if (s) s.cancel()
          } catch (e) {}
          this._busy = false
          if (this._doneCb) {
            const cb = this._doneCb
            this._doneCb = null
            cb()
          }
        },
        say(text, doneCb) {
          const t = String(text || '').trim()
          if (!t) return
          this.builtinSay(t, doneCb)
        },
        builtinSay(text, doneCb) {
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
              if (!QwenVoice.speaking && self._onIdle) {
                try { self._onIdle() } catch (err) {}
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
              const seg = parts[i++]
              const u = new SpeechSynthesisUtterance(seg)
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
              // 看門狗：Chrome 有時 onend/onerror 都唔觸發，隊列會永久卡死——
              // 按段長俾足夠時間，超時就強制行下一段。
              let finDone = false
              let watch = null
              const fin = () => {
                if (finDone) return
                finDone = true
                if (watch !== null) clearTimeout(watch)
                u.onend = null
                u.onerror = null
                next()
              }
              watch = setTimeout(fin, Math.max(4000, seg.length * 400))
              u.onend = fin
              u.onerror = fin
              try {
                s.speak(u)
              } catch (e) {
                fin()
              }
            }
            next()
          }
          step()
        }
      }

      // toast 出口：apply() 內指向 hint()，俾 QwenVoice／麥克風錯誤提示用。
      let notifyUI = null

      /** 將 key POST 入本機 relay（relay 重啟會清空 in-memory key，所以每次開線前都推）。
       *  DSH web 無 CSP header（實測 2026-08），text/plain POST 屬 CORS simple request 免 preflight；
       *  relay 冇行／拒絕時靜默失敗——4401 診斷訊息會話俾用戶聽。 */
      function postKeyToRelay(key) {
        const k = String(key || '').trim()
        if (!k || typeof fetch !== 'function') return
        try {
          return fetch('http://127.0.0.1:3081/key', { method: 'POST', body: k, mode: 'cors' }).catch(() => {})
        } catch (e) {}
      }

      // ── Qwen3.5-Omni 即時語音對話（DashScope realtime WebSocket）──
      // 流程：mic → 16kHz PCM → input_audio_buffer.append → 服務端 VAD →
      //       response.audio.delta（24kHz PCM base64）→ AudioContext 播放。
      // 瀏覽器 WS 唔可以自訂 Authorization header，所以認證用變體逐個試：
      //   query ?api-key= / query ?key= / Sec-WebSocket-Protocol 夾帶。
      const QwenVoice = {
        state: 'idle', // idle | connecting | open | error
        speaking: false,
        ws: null,
        authIdx: 0,
        ctxIn: null,
        ctxOut: null,
        micStream: null,
        processor: null,
        srcNode: null,
        nextPlayTime: 0,
        playSources: [],
        _carry: null, // 16-bit PCM chunk 邊界剩低嘅單數 byte
        transcript: null,

        ok() {
          const k = ((cfg && cfg.qwenKey) || '').trim()
          return !!(k && k.length > 20 && typeof WebSocket !== 'undefined')
        },
        key() { return ((cfg && cfg.qwenKey) || '').trim() },
        authVariants() {
          // 瀏覽器 WS 唔可以自訂 Authorization header，而 DashScope realtime 淨係
          // 收 header 認證——所以唯一行得通嘅路徑係本地轉發（tools/relay.js 幫手
          // 加 Bearer）。舊版仲有兩條「?api-key= / ?key= query 直連」後備：DashScope
          // 唔收，必然失敗，兼且會將 API key 曝喺瀏覽器 network log，已移除。
          return [
            { url: 'ws://127.0.0.1:3081/?model=' + encodeURIComponent((cfg && cfg.qwenModel) || QWEN_MODEL_DEFAULT) + '&region=' + ((cfg && cfg.qwenRegion) === 'cn' ? 'cn' : 'intl'), protocols: [] }
          ]
        },

        // ── 延遲量度 ──────────────────────────────────────────────
        // 目的：拆開「客戶端準備」同「伺服器思考」，先至講得出 11 秒係邊度用咗。
        // _t     ＝ 今次連線嘅階段標記（由撳圓球嗰刻 t0 起計，只記第一次）
        // _turns ＝ 每個講話回合一項；關鍵數字係 firstAudio − speechStopped
        //          ＝ 你收口之後，伺服器要幾耐先吐第一格聲。
        // 睇報告：console 打 __vcoQwenTiming()
        mark(name) {
          if (!this._t || this._t[name] !== undefined) return
          this._t[name] = Math.round(performance.now() - this._t.t0)
        },
        turnMark(name) {
          const T = this._turns && this._turns.length ? this._turns[this._turns.length - 1] : null
          if (!T || T[name] !== undefined) return
          T[name] = Math.round(performance.now() - T.t0)
        },
        turnBegin() {
          if (!this._turns) this._turns = []
          this._turns.push({ t0: performance.now(), at: this._t ? Math.round(performance.now() - this._t.t0) : 0 })
          if (this._turns.length > 20) this._turns.shift()
        },

        toggle() {
          if (this.ws) {
            // 暖機進行中用戶撳球：即刻收暖機、開真 session（唔好叫用戶撳兩下）
            const wasWarm = !!this._warmup
            this._warmup = false
            this.stop()
            if (wasWarm) this.start()
            return
          }
          this.start()
        },

        /** 靜默暖機：開頁後開一個 session、發一個極短 text turn 等伺服器將模型
         *  工作进程熱起（閒置後第一句實測要 ~11 秒先出字），收到回應即刻收線。
         *  全程冇聲、冇字幕、冇 toast；成本每次 < US$0.0001（文字 token）。
         *
         *  ⚠️ 未完成，未接線——接線之前一定要先修好以下三點，否則會出事：
         *   1) 冇發任何 text turn。全份代碼淨係 handoffToMain() 入面有一個
         *      response.create；呢度只係開 WS + session.update，零推理請求。
         *      如果冷啟動係「模型工作進程」要起，多數要第一個推理請求先觸發
         *      ——即係暖唔到。要補 conversation.item.create(input_text) +
         *      response.create，並且 modalities 只要 ['text'] 慳錢兼免出聲。
         *   2) onOpen() 冇 _warmup 守衛，會照跑 startMic()／setOrb('listening')
         *      ／notifyUI(...)。即係開頁就攞麥克風（分頁著錄音紅點）、圓球變青、
         *      彈 toast，仲會不停將環境聲 append 上 DashScope——同上面「冇聲冇
         *      字幕冇 toast」嘅承諾相反。
         *   3) 就算修好 1、2，綁「開頁」都幫唔到「隔幾個鐘返嚟撳一下」嘅場景：
         *      個分頁老早開咗，暖機老早跑完，帳戶一樣閒置返。要綁
         *      visibilitychange（返到個分頁）＋圓球 mouseenter 先啱。
         *
         *  ★ 而且做之前先用 __vcoQwenTiming() 量清楚 11 秒係咪真係喺伺服器度。 */
        warmup() {
          if (this.ws || this.state === 'connecting' || !this.ok()) return
          this._warmup = true
          this.start()
        },

        start() {
          if (this.state === 'connecting' || this.ws) return
          if (!this.ok()) {
            if (notifyUI && !this._warmup) { try { notifyUI('未設定 DashScope API Key——喺設置抽屜填先') } catch (e) {} }
            return
          }
          if (!this._warmup) Speaker.stop() // 主會話朗讀緊就先收咪聲，免得兩把聲重疊（暖機唔好打斷朗讀）
          // 時間軸由「撳圓球」嗰一刻開始計（用戶感知嘅等待就係由呢度計起）
          this._t = { t0: performance.now(), warm: !!this._warmup }
          this._turns = []
          this.ensureCtxOut() // 撳圓球即係手勢：即刻建＋resume 播放上下文
          this.state = 'connecting'
          const variants = this.authVariants()
          this.authIdx = 0
          const self = this
          const tryConnect = () => {
            if (self.authIdx >= variants.length) {
              self.state = 'error'
              if (self._warmup) { self._warmup = false; return } // 暖機失敗靜默算數
              if (notifyUI) { try { notifyUI('Qwen 連線失敗：請確認 relay 已啟動（repo 內 cd tools && node relay.js）') } catch (e) {} }
              return
            }
            const v = variants[self.authIdx++]
            let opened = false
            let ws
            try {
              ws = v.protocols.length ? new WebSocket(v.url, v.protocols) : new WebSocket(v.url)
            } catch (e) {
              tryConnect()
              return
            }
            ws.onopen = () => {
              opened = true
              self.mark('wsOpen')
              self.ws = ws
              self.state = 'open'
              self.onOpen()
            }
            ws.onerror = () => {
              if (!opened) {
                try { ws.close() } catch (e2) {}
                tryConnect()
              }
            }
            ws.onclose = (ev) => {
              if (!opened) { tryConnect(); return }
              if (self.ws === ws) {
                self.ws = null
                self.stopAudio()
                self.state = 'idle'
                if (self._warmup) {
                  // 暖機完結（成功或失敗）：靜默收場，唔通知唔郁圓球
                  self._warmup = false
                  return
                }
                if (ev && ev.code && ev.code !== 1000) {
                  // 4401＝relay 自己都未攞到 key（見 README「啟用 Qwen」第 3 步）
                  const why = ev.code === 4401
                    ? 'relay 未收到 API key——而家會自動重推，再唔得先要手動 curl'
                    : 'Qwen 連線結束（' + ev.code + '）'
                  if (notifyUI) { try { notifyUI(why) } catch (e2) {} }
                }
                self.setOrb('idle')
              }
            }
            ws.onmessage = (m) => { try { self.onEvent(JSON.parse(m.data)) } catch (e) {} }
          }
          // 開線前先將 key 推入 relay（relay 重啟會清空 in-memory key）；
          // POST 係本機 request，250ms 內一定到，之後先撥 WS 免 race
          const kp = postKeyToRelay(this.key())
          if (kp && kp.then) kp.then(() => self.mark('keyPosted'))
          else this.mark('keyPosted')
          setTimeout(tryConnect, 250)
        },

        send(obj) {
          if (this.ws && this.ws.readyState === 1) {
            obj.event_id = 'ev_' + Date.now() + Math.floor(Math.random() * 1000)
            this.ws.send(JSON.stringify(obj))
          }
        },

        onOpen() {
          // 關鍵：喺用戶撳圓球嘅手勢 call stack 內即刻建＋resume 播放上下文，
          // 過 autoplay policy（遲啲先建會被瀏覽器暫停冇聲）。
          this.ensureCtxOut()
          const voice = ((cfg && cfg.qwenVoice) || '').trim() || QWEN_VOICE_DEFAULT
          this.send({
            type: 'session.update',
            session: {
              modalities: ['text', 'audio'],
              voice: voice,
              smooth_output: true,
              instructions: '你係小圓，一個用香港粵語同用戶傾偈嘅語音伴侶。你係喺講嘢，唔係寫文：答得短而自然（頭一兩句講重點，用戶想知多啲自然會追問）、口語、語氣親切；冇表格、冇 Markdown 符號、冇數學符號，數字用講得出嘅講法（例如「升百分之四點三」）。技術性問題都可以答，但照樣用口語講重點。你冇手，唔能夠親手操作電腦；但你有 handoff_to_dsh 工具，可以轉交任務俾主人（DSH 主會話 agent）代做。當用戶要你實際做任何嘢（開檔案、寫嘢落檔案、跑程式、操作網頁、查本機資料、設定提醒），你必須即刻 call handoff_to_dsh，task 參數用廣東話完整寫低任務同所有細節（主人睇唔到我哋呢個對話）——千祈唔好話做唔到就算；轉交成功後用一句話話俾用戶知已經轉交咗俾主人。',
              tools: [{
                type: 'function',
                name: 'handoff_to_dsh',
                description: '將需要實際操作電腦嘅任務轉交俾主人（DSH 主會話 agent）執行。你自己冇手——開檔案、寫檔案、跑命令、操作本機程式、搜尋本機資料呢啲都做唔到，要動手就轉交。',
                parameters: {
                  type: 'object',
                  properties: {
                    task: { type: 'string', description: '用廣東話完整描述要做嘅任務，包含所有上下文同細節，因為主人睇唔到你同用戶嘅對話' }
                  },
                  required: ['task']
                }
              }],
              tool_choice: 'auto',
              // 官方係扁平欄位。舊版送嵌套 audio:{input:{format:{...}}}，實測
              // server 回包完全冇呢個欄位＝被靜靜丟咗，一路行緊預設值。
              // 預設就係入 16kHz、出 24kHz PCM，啱好同我哋一致，所以之前冇出事。
              input_audio_format: 'pcm',
              output_audio_format: 'pcm',
              // silence_duration_ms 預設 800——即係你收口之後仲要等足 0.8 秒
              // server 先當你講完，每一句都要俾一次。收到 500 明顯爽手啲；
              // 如果發現講講吓被切斷（諗嘢停頓被當收口），調返上去 650～800。
              turn_detection: {
                type: 'semantic_vad',
                interrupt_response: true,
                create_response: true,
                threshold: 0.5,
                prefix_padding_ms: 300,
                silence_duration_ms: 500
              },
              temperature: 0.7
            }
          })
          this._reqVoice = voice
          this._ready = false
          this.startMic()
          // 實測：本機 relay 開通只需 ~300ms，但 DashScope 送返 session 要 ~2.6 秒。
          // 舊版喺 300ms 就轉青光＋彈「直接講嘢就得」，即係早咗成兩秒呃你——
          // 真正接通（session.updated）先轉青。
          this.setOrb('connecting')
          if (notifyUI && !this._warmup) { try { notifyUI('接緊線…') } catch (e) {} }
          const self2 = this
          clearTimeout(this._readyTimer)
          this._readyTimer = setTimeout(() => { self2.markReady('timeout') }, 4000) // 保險：冇 session.updated 都唔好卡住
        },

        /** 真正接通：session 配置生效，而家先好叫用戶講嘢。 */
        markReady(why) {
          if (this._ready) return
          this._ready = true
          this.mark('sessionReady')
          clearTimeout(this._readyTimer)
          if (this._warmup) return
          this.setOrb('listening')
          if (notifyUI) { try { notifyUI('小圓聽緊——講嘢啦' + (why === 'timeout' ? '（未收到 session 確認，照試）' : '')) } catch (e) {} }
        },

        onEvent(ev) {
          const t = ev && ev.type
          if (typeof t !== 'string' || !t) return // 冇 type 嘅事件：下面全部係字串操作，唔好拋
          try {
            if (!this._evLog) this._evLog = []
            this._evLog.push(t)
            if (this._evLog.length > 14) this._evLog.shift()
            // 全量事件記錄（偵錯用：__vcoQwenState().evAll）——斷線事件、取消
            // 事件呢啲難得先見嘅 type 要留低先有得研究
            if (!this._evAll) this._evAll = []
            this._evAll.push(t)
            if (this._evAll.length > 400) this._evAll.shift()
            // 原始欄位抽樣：確認 response_id／call_id 嘅實際位置（server 規格
            // 同實作有出入嗰陣，靠呢個對線）
            if (t === 'response.audio.delta' || t.indexOf('function_call') >= 0 || t === 'response.created' || t === 'response.done') {
              const keys = Object.keys(ev).join(',')
              const rid = ev.response_id !== undefined ? ('top:' + ev.response_id) : (ev.response && ev.response.id !== undefined ? ('nested:' + ev.response.id) : 'none')
              const sample = t + ' keys[' + keys + '] rid=' + rid
              if (!this._evSamples) this._evSamples = []
              if (this._evSamples.filter((x) => x.split(' ')[0] === t).length < 3) this._evSamples.push(sample)
            }
          } catch (e) {}
          if (t === 'session.updated' || t === 'session.created') {
            this.mark(t === 'session.created' ? 'sessionCreated' : 'sessionUpdated')
            // 原始回包：直接睇 server 到底收咗邊個音頻欄位名
            // （官方文檔寫 input_audio_format／output_audio_format 扁平，
            //  代碼而家送緊嵌套 audio.input.format——邊個生效睇呢度）
            try { this._sessRaw = JSON.stringify(ev.session).slice(0, 1500) } catch (e3) {}
            if (t === 'session.updated') {
              // 聲線核對：server 唔認就會靜靜退返預設（Tina）——出聲提你知，
              // 唔係啞聲換咗把聲都唔知
              const got = ev.session && ev.session.voice
              this._effVoice = got || ''
              if (got && this._reqVoice && got !== this._reqVoice) {
                this._voiceWarn = this._reqVoice + ' → ' + got
                if (notifyUI && !this._warmup) { try { notifyUI('聲線 ' + this._reqVoice + ' 唔獲接受，server 用緊 ' + got) } catch (e4) {} }
              }
              this.markReady('session.updated')
            }
            try {
              this._sessTools = (ev.session && ev.session.tools) ? ev.session.tools.length : JSON.stringify(ev.session && ev.session.tools)
              if (ev.session && ev.session.audio) this._sessAudio = JSON.stringify(ev.session.audio)
            } catch (e) {}
            return
          }
          if (t === 'input_audio_buffer.speech_stopped') {
            this.turnMark('speechStopped') // 你收口——之後嘅時間全部係伺服器嘅
            return
          }
          if (t === 'response.created') {
            this.turnMark('responseCreated')
            return
          }
          if (t === 'input_audio_buffer.speech_started') {
            this.turnBegin()
            // 唔好見到聲就殺播放——喇叭回聲都會觸發，令每句開頭被自己插斷。
            // 真打斷由 semantic VAD 伺服器判斷：佢會送 cancellation/truncation 事件。
            this.setOrb('listening')
            return
          }
          if (t === 'response.audio_transcript.delta') {
            this.turnMark('firstTranscript')
            this._lastTranscript = (this._lastTranscript && this._transcriptResp === ev.response_id ? this._lastTranscript : '') + (ev.delta || '')
            this._transcriptResp = ev.response_id || this._transcriptResp || null
            this.showTranscript(ev.delta || '')
            return
          }
          if (t === 'response.audio.delta' && ev.delta) {
            this.turnMark('firstAudio') // ★ 關鍵：firstAudio − speechStopped ＝ 伺服器思考
            // 官方規格：音頻片段喺 delta 欄位（base64 PCM）。
            // 插嘴時伺服器會 cancel 舊回應開新回應——新 response_id 嘅第一個
            // chunk 到達即清舊回應排隊中的音頻，免得兩把聲重疊。
            if (ev.response_id && this._playResp && ev.response_id !== this._playResp) {
              this.stopPlayback()
            }
            this._playResp = ev.response_id || this._playResp || null
            if (!this.speaking || !this._stats) this._stats = { n: 0, bytes: 0, t0: performance.now(), gaps: 0, last: performance.now() }
            this.playChunk(ev.delta)
            return
          }
          if (t.indexOf('cancel') >= 0 || t.indexOf('truncat') >= 0) {
            // 伺服器真打斷：cancel 該回應／truncate 用戶項目——停播放
            this.stopPlayback()
            this.speaking = false
            this.setOrb('listening')
            return
          }
          if (t === 'response.done') {
            const st = ev.response && ev.response.status
            if (st && String(st).indexOf('cancel') >= 0) this.stopPlayback()
            this.speaking = false
            this.setOrb('listening')
            return
          }
          if (t.indexOf('function_call') >= 0) {
            // 防禦式：Qwen realtime 嘅 function call 事件（response.function_call_arguments.done
            // 等）——記低原始事件方便偵錯，攞到 arguments 就轉交
            this._lastFn = t + '|' + String(ev.name || (ev.item && ev.item.name) || '') + '|' + String(ev.arguments || '').slice(0, 200)
            if (typeof ev.arguments === 'string' && ev.arguments) {
              let args = null
              try { args = JSON.parse(ev.arguments) } catch (e) {}
              const task = args && args.task
              const callId = ev.call_id || (ev.item_id || '')
              if (task) this.handoffToMain(task, callId)
            }
            return
          }
          if (t === 'error') {
            const msg = (ev.error && (ev.error.message || ev.error.code)) || '未知錯誤'
            this._lastErr = msg
            if (notifyUI) { try { notifyUI('Qwen：' + msg) } catch (e) {} }
          }
        },

        handoffToMain(task, callId) {
          // 轉交主會話：任務注入主輸入框草稿（永不代送——用戶按 Enter 先出）
          let outcome = 'OK: 任務已寫入主會話輸入框，等用戶檢查後按 Enter 送出'
          try {
            if (!bridge.actions || typeof bridge.actions.setDraft !== 'function') throw new Error('主輸入框橋未就緒')
            const cur = typeof bridge.draft === 'string' ? bridge.draft : ''
            const text = '【語音轉交・小圓】' + task
            const next = cur ? cur + '\n' + text : text
            bridge.actions.setDraft(next)
            // 樂觀回填：props 反映 setDraft 係 render 滯後嘅，連續兩次 handoff
            // 唔樂觀更新就會用舊 draft 蓋走第一次（DSH InputActions 無 append API，
            // setDraft 係「single public draft write path」——用戶改稿嗰陣 props
            // backfill 會用真值蓋返呢個 cache，兩邊都啱）
            bridge.draft = next
            this.showTranscript('已轉交主會話——檢查輸入框，撳 Enter 送出')
            if (notifyUI) { try { notifyUI('小圓轉交咗任務俾主會話——撳 Enter 送出') } catch (e) {} }
          } catch (e) {
            outcome = 'FAIL: ' + String((e && e.message) || e)
            if (notifyUI) { try { notifyUI('轉交失敗：' + outcome) } catch (e2) {} }
          }
          if (callId) {
            try {
              this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: outcome } })
              this.send({ type: 'response.create' })
            } catch (e) {}
          }
        },

        async startMic() {
          try {
            const stream = await navigator.mediaDevices.getUserMedia({
              audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
            })
            this.micStream = stream
            const AC = window.AudioContext || window.webkitAudioContext
            this.ctxIn = new AC({ sampleRate: 16000 })
            this.srcNode = this.ctxIn.createMediaStreamSource(stream)
            this.processor = this.ctxIn.createScriptProcessor(4096, 1, 1)
            const self = this
            this.processor.onaudioprocess = (e) => {
              if (!self.ws || self.ws.readyState !== 1) return
              if (self.micGate) return
              const f32 = e.inputBuffer.getChannelData(0)
              const i16 = new Int16Array(f32.length)
              for (let i = 0; i < f32.length; i++) {
                const v = Math.max(-1, Math.min(1, f32[i]))
                i16[i] = v < 0 ? v * 0x8000 : v * 0x7fff
              }
              self.mark('firstAppend')
              self.send({ type: 'input_audio_buffer.append', audio: self.b64(new Uint8Array(i16.buffer)) })
            }
            this.mark('micLive') // getUserMedia 解決＋音頻圖建好
            this.srcNode.connect(this.processor)
            this.processor.connect(this.ctxIn.destination)
          } catch (e) {
            if (notifyUI) { try { notifyUI('麥克風啟動失敗：' + String((e && e.message) || e)) } catch (e2) {} }
            this.stop()
          }
        },

        ensureCtxOut() {
          if (!this.ctxOut) {
            const AC = window.AudioContext || window.webkitAudioContext
            this.ctxOut = new AC({ sampleRate: 24000 })
          }
          const st = this.ctxOut.state
          if (st !== 'running') {
            // 喺用戶手勢（撳圓球）之後盡快 resume；否則 autoplay policy 會靜音
            const p = this.ctxOut.resume()
            if (p && p.catch) p.catch(() => {})
          }
          return this.ctxOut
        },
        playChunk(b64) {
          let bytes = this.unb64(b64)
          if (!bytes || !bytes.length) return
          // 16-bit PCM：一個 sample 佔 2 bytes，但 chunk 邊界唔保證對齊。
          // 單數尾 byte 留低同下一 chunk 併返，否則 createBuffer 收到小數
          // frameCount 會直接拋（成句聲就此中斷）。
          if (this._carry && this._carry.length) {
            const merged = new Uint8Array(this._carry.length + bytes.length)
            merged.set(this._carry, 0)
            merged.set(bytes, this._carry.length)
            bytes = merged
            this._carry = null
          }
          if (bytes.length % 2) {
            this._carry = bytes.slice(bytes.length - 1)
            bytes = bytes.subarray(0, bytes.length - 1)
          }
          if (!bytes.length) return
          const ctx = this.ensureCtxOut()
          const buf = ctx.createBuffer(1, bytes.length / 2, 24000)
          const ch = buf.getChannelData(0)
          // subarray 之後 byteOffset 未必係 0，一定要連 offset／length 一齊傳
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
          for (let i = 0; i < ch.length; i++) {
            ch[i] = view.getInt16(i * 2, true) / 32768
          }
          const src = ctx.createBufferSource()
          src.buffer = buf
          src.connect(ctx.destination)
          const now = ctx.currentTime
          if (!this.speaking) {
            // 句頭起播：預留 jitter buffer，等頭幾個 chunk 齊料先播，
            // 免得網絡抖動令開頭斷斷續續
            this.nextPlayTime = now + (this.jitterLead === undefined ? 0.12 : this.jitterLead)
            this.speaking = true
            this.setOrb('speaking')
          }
          // 串流中途 server 以 ~1x 速度產生音頻，buffer 會慢慢清空；
          // 維持 150ms 底線吸收到達抖動，免開頭斷續（underrun 會令 speaking 閃 false）
          if (this.nextPlayTime < now + 0.15) this.nextPlayTime = now + 0.15
          src.start(this.nextPlayTime)
          this.nextPlayTime += buf.duration
          this.playSources.push(src)
          if (this._stats) {
            const st = this._stats
            st.n++
            st.bytes += bytes.length
            const nw = performance.now()
            if (nw - st.last > 120) st.gaps++
            st.last = nw
          }
          src.onended = () => {
            const i = this.playSources.indexOf(src)
            if (i >= 0) this.playSources.splice(i, 1)
            if (!this.playSources.length) {
              this.speaking = false
              this.setOrb('listening')
            }
          }
        },
        stopPlayback() {
          for (const s of this.playSources) {
            // 先摘走 onended：否則 stop() 觸發嘅回調見到 playSources 已清空，
            // 會即刻 speaking=false + setOrb('listening')，令新回應開頭閃一下
            try { s.onended = null } catch (e) {}
            try { s.stop() } catch (e) {}
          }
          this.playSources = []
          this.nextPlayTime = 0
          this._playResp = null
          this._carry = null
        },
        stopAudio() {
          this.stopPlayback()
          try { if (this.processor) this.processor.disconnect() } catch (e) {}
          try { if (this.srcNode) this.srcNode.disconnect() } catch (e) {}
          try { if (this.ctxIn) this.ctxIn.close() } catch (e) {}
          try { if (this.ctxOut) this.ctxOut.close() } catch (e) {}
          try { if (this.micStream) this.micStream.getTracks().forEach((t) => t.stop()) } catch (e) {}
          this.processor = null
          this.srcNode = null
          this.ctxIn = null
          this.ctxOut = null
          this.micStream = null
        },

        stop() {
          clearTimeout(this._readyTimer)
          this._ready = false
          try { if (this.ws) this.ws.close() } catch (e) {}
          this.ws = null
          this.stopAudio()
          this.state = 'idle'
          this.hideTranscript()
          this.setOrb('idle')
        },

        b64(u8) {
          let s = ''
          for (let i = 0; i < u8.length; i += 0x8000) {
            s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000))
          }
          return btoa(s)
        },
        unb64(b) {
          const s = atob(b)
          const u = new Uint8Array(s.length)
          for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i)
          return u
        },
        setOrb(s) {
          try { if (window.__vcoOrbState) window.__vcoOrbState(s) } catch (e) {}
        },
        showTranscript(delta) {
          try {
            if (!this.transcript || !this.transcript.parentNode) {
              this.transcript = document.createElement('div')
              this.transcript.style.cssText = 'position:fixed;right:24px;bottom:200px;max-width:320px;background:rgba(30,30,46,.92);color:#fff;padding:10px 14px;border-radius:14px;font-size:14px;line-height:1.5;z-index:99992;box-shadow:0 6px 18px rgba(0,0,0,.3)'
              ;(document.body || document.documentElement).appendChild(this.transcript)
              this._trText = ''
            }
            this._trText += delta
            this.transcript.textContent = this._trText
            clearTimeout(this._trTimer)
            this._trTimer = setTimeout(() => this.hideTranscript(), 8000)
          } catch (e) {}
        },
        hideTranscript() {
          try {
            if (this.transcript && this.transcript.parentNode) this.transcript.parentNode.removeChild(this.transcript)
            this.transcript = null
            this._trText = ''
          } catch (e) {}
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
        '.vco-orb.vco-connecting{background:radial-gradient(circle at 35% 30%,#ffe0a3,#f0a838 55%,#c07d18);animation:vco-pulse-amber 1.1s ease-in-out infinite alternate}',
        '@keyframes vco-pulse-amber{from{box-shadow:0 0 10px rgba(240,168,56,.5)}to{box-shadow:0 0 22px rgba(240,168,56,.85)}}',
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
        // 開頁即刻將 key 推入 relay：relay 一收到 key 就會預撥定一條上游連線，
        // 等你第一次撳圓球都唔使等 ~2.3 秒握手。純粹一個 POST ＋ 一條 socket——
        // 零 token、唔會開麥克風、唔會發任何推理請求。
        if (cfg.qwenKey) postKeyToRelay(cfg.qwenKey)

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
        rowVoice.appendChild(el('label', 'vco-lab', '聲線（僅內置聲引擎用：Google／Microsoft 聲）'))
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

        // ── Qwen 即時語音對話設定 ──
        const rowQwenVoice = el('div', 'vco-row')
        rowQwenVoice.appendChild(el('label', 'vco-lab', 'Qwen 聲線'))
        const qwenVoiceSel = document.createElement('select')
        qwenVoiceSel.className = 'vco-in'
        const QWEN_VOICE_OPTIONS = [
          ['Kiki', 'Kiki — 甜妹鄰家聲 · 原生粵語'],
          ['Rocky', 'Rocky — 風趣幽默 · 原生粵語'],
          ['Tina', 'Tina — 溫柔女聲'],
          ['Ethan', 'Ethan — 普通話男聲']
        ]
        // 注意：Cherry 只喺 TTS 模型支援，realtime 模型會 server error 斷線——唔入清單
        for (const o of QWEN_VOICE_OPTIONS) qwenVoiceSel.appendChild(new Option(o[1], o[0]))
        qwenVoiceSel.appendChild(new Option('自訂 voice name…', '__custom__'))
        const knownQwenVoice = QWEN_VOICE_OPTIONS.some((o) => o[0] === (cfg.qwenVoice || ''))
        qwenVoiceSel.value = knownQwenVoice ? cfg.qwenVoice : '__custom__'
        rowQwenVoice.appendChild(qwenVoiceSel)
        drawer.appendChild(rowQwenVoice)

        const rowQwenCustom = el('div', 'vco-row')
        rowQwenCustom.appendChild(el('label', 'vco-lab', '自訂 Qwen voice name'))
        const qwenVoiceIn = document.createElement('input')
        qwenVoiceIn.type = 'text'
        qwenVoiceIn.className = 'vco-in'
        qwenVoiceIn.placeholder = '例如 Kiki'
        qwenVoiceIn.value = cfg.qwenVoice || ''
        rowQwenCustom.appendChild(qwenVoiceIn)
        drawer.appendChild(rowQwenCustom)

        function applyQwenVis() {
          rowQwenCustom.style.display = qwenVoiceSel.value === '__custom__' ? '' : 'none'
        }
        applyQwenVis()

        const rowQwenKey = el('div', 'vco-row')
        rowQwenKey.appendChild(el('label', 'vco-lab', 'DashScope API Key'))
        const qwenKeyIn = document.createElement('input')
        qwenKeyIn.type = 'password'
        qwenKeyIn.className = 'vco-in'
        qwenKeyIn.placeholder = 'sk-…（淨係存本機 localStorage）'
        qwenKeyIn.value = cfg.qwenKey || ''
        rowQwenKey.appendChild(qwenKeyIn)
        drawer.appendChild(rowQwenKey)

        drawer.appendChild(el('p', 'vco-footnote', '講完嘢撳 Enter 送出；新回覆會用內置聲朗讀。右下角撳圓球開始 Qwen 即時語音對話。設置保存在本機瀏覽器 localStorage。'))
        root.appendChild(drawer)

        // ── toast ──
        let hintTimer = null
        let toastEl = null
        notifyUI = hint // QwenVoice 連線／合成失敗時嘅 toast 出口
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
        const STATE_CLS = { idle: 'vco-idle', connecting: 'vco-connecting', listening: 'vco-listening', speaking: 'vco-speaking' }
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
            // DSH 思考塊（Think 折疊行）：串流中的 reasoning 一律不朗讀。
            try {
              if (n.closest && n.closest('[data-variant="think"]')) continue
            } catch (e2) { /* selector 錯誤當作無思考塊 */ }
            const tag = n.tagName
            if (SKIP_TAGS.has(tag)) continue
            let txt = ''
            try {
              // 剝走思考塊先計文字：外層容器同時包住 Think 行同答案時，唔好讀埋思考。
              const probe = n.cloneNode(true)
              if (probe.querySelectorAll) {
                probe.querySelectorAll('[data-variant="think"]').forEach(el => el.remove())
              }
              txt = (probe.innerText || probe.textContent || '').trim()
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
        // ── 讀答案（首選：session snapshot 數據源）──
        // 只讀 assistant 正文（kind==='text' 的 block）：思考、工具卡、統計行
        // （「N 轮 · M 步」）、錯誤條等一律唔會讀。DOM observer 只係後備。
        function fullAnswer(snap) {
          const parts = []
          const nodes = Array.isArray(snap && snap.nodes) ? snap.nodes : []
          for (const n of nodes) {
            if (!n || n.kind !== 'assistant') continue
            const blocks = Array.isArray(n.blocks) ? n.blocks : []
            for (const b of blocks) {
              if (b && b.kind === 'text' && typeof b.text === 'string' && b.text.trim()) parts.push(b.text)
            }
          }
          const p = snap && snap.partial
          if (p && Array.isArray(p.blocks)) {
            for (const b of p.blocks) {
              if (b && b.kind === 'text' && typeof b.text === 'string' && b.text.trim()) parts.push(b.text)
            }
          }
          return parts.join('\n\n')
        }
        const reader = {
          sessionId: null,
          spoken: '',
          live: false, // snapshot 通道一接通就停用 DOM observer
          feed(full, sessionId) {
            if (typeof full !== 'string') return
            if (this.sessionId !== sessionId) {
              this.sessionId = sessionId
              this.spoken = full // 換 session／首次接通：現有內容當已讀，唔重讀歷史
              this.live = true
              try { obs.disconnect() } catch (e) {}
              return
            }
            if (full.length < this.spoken.length || full.slice(0, this.spoken.length) !== this.spoken) {
              // 分支切換／改寫：重設基線，唔朗讀，避免重複或亂讀
              this.spoken = full
              return
            }
            const delta = full.slice(this.spoken.length)
            this.spoken = full
            if (!delta.trim()) return
            if (!armed()) return
            armWindow() // 滾動窗口：回答仲喺度陸續出字就一路續期，長回答唔會中途斷
            Speaker.say(delta)
          },
          // A4「回覆已完成」官方信號：ConversationSnapshot.running true→false
          // （partial 畢業變 node、turnEnds 增長同一刻）。running 期間前綴比對
          // 已讀晒可讀嘅嘢；呢個 flush 只係最後保險——如果 partial 同畢業後嘅
          // node 有任何字面出入，尾段都唔會漏。
          flush(full, running) {
            if (running || typeof full !== 'string' || this.sessionId === null) return
            if (full.length > this.spoken.length && full.slice(0, this.spoken.length) === this.spoken && full.slice(this.spoken.length).trim() && this.live && armed()) {
              const delta = full.slice(this.spoken.length)
              this.spoken = full
              armWindow()
              Speaker.say(delta)
            }
          }
        }
        // 接線模式：BridgeComponent 首個 render 偵測可用嘅 snapshot 來源
        // （'obs' = props.session observable；'hook' = props.useSession hook）。
        // 空字串代表兩樣都冇 → 繼續用 DOM observer 後備。
        let snapMode = ''
        try {
          window.__vcoDebug = reader // 偵錯：console 睇 __vcoDebug.live / .spoken
          window.__vcoOrbState = orbState // QwenVoice 用：speaking/listening/idle
          // 測試鈎：__vcoQwenState()＝狀態；__vcoQwenToggle()＝開/收語音對話
          window.__vcoQwenState = () => { const s = QwenVoice._stats; return { state: QwenVoice.state, speaking: QwenVoice.speaking, hasKey: QwenVoice.ok(), voice: (cfg && cfg.qwenVoice) || '', model: (cfg && cfg.qwenModel) || '', events: (QwenVoice._evLog || []).join(','), lastErr: QwenVoice._lastErr || '', sessTools: QwenVoice._sessTools, sessAudio: QwenVoice._sessAudio || '', voiceEffective: QwenVoice._effVoice || '', voiceWarn: QwenVoice._voiceWarn || '(冇問題)', evAll: (QwenVoice._evAll || []).join(','), evSamples: (QwenVoice._evSamples || []).join(' ;; '), transcript: (QwenVoice._lastTranscript || '').slice(-160), fnLog: QwenVoice._lastFn || '', ctxOut: QwenVoice.ctxOut ? QwenVoice.ctxOut.state : 'none', mic: QwenVoice.micStream ? 'on' : 'off', stats: s ? ('n=' + s.n + ' bytes=' + s.bytes + ' dur=' + Math.round(performance.now() - s.t0) + 'ms gaps=' + s.gaps) : 'none' } }
          window.__vcoQwenToggle = () => { QwenVoice.toggle(); return window.__vcoQwenState() }
          window.__vcoQwenStop = () => { QwenVoice.stop(); return window.__vcoQwenState() }
          window.__vcoQwenRaw = (obj) => { try { QwenVoice.send(typeof obj === 'string' ? JSON.parse(obj) : obj); return 'sent' } catch (e) { return 'err ' + e } }
          window.__vcoQwenMicGate = (v) => { QwenVoice.micGate = !!v; return 'gate=' + !!v }
          window.__vcoQwenJitter = (sec) => { QwenVoice.jitterLead = Number(sec) || 0.12; return 'lead=' + QwenVoice.jitterLead + 's' }
          // ★ 延遲報告：撳圓球講一句，然後 console 打 __vcoQwenTiming()
          window.__vcoQwenTiming = () => {
            const T = QwenVoice._t
            if (!T) { console.log('未有數據——撳圓球講一句先'); return }
            const pad = (x, n) => { let r = String(x); while (r.length < n) r += ' '; return r }
            const ms = (v) => (v === undefined ? '—' : v + ' ms')
            const L = []
            L.push('【連線階段】由撳圓球嗰刻計' + (T.warm ? '（暖機 session）' : ''))
            const PHASES = [['keyPosted', 'key POST 完成'], ['wsOpen', 'WebSocket 開通'], ['sessionCreated', 'session.created'], ['sessionUpdated', 'session.updated'], ['micLive', '麥克風就緒'], ['firstAppend', '第一格音頻上傳'], ['sessionReady', '★ 真正接通（圓球轉青）']]
            for (const row of PHASES) L.push('  ' + pad(row[1], 20) + ms(T[row[0]]))
            L.push('')
            L.push('【講話回合】★ 伺服器思考 ＝ 你收口 → 第一格聲出返嚟')
            const turns = QwenVoice._turns || []
            if (!turns.length) L.push('  （未錄到回合——server 未送過 speech_started/stopped）')
            for (let i = 0; i < turns.length; i++) {
              const t = turns[i]
              const spoke = t.speechStopped
              const toResp = (t.responseCreated !== undefined && spoke !== undefined) ? (t.responseCreated - spoke) : undefined
              const think = (t.firstAudio !== undefined && spoke !== undefined) ? (t.firstAudio - spoke) : undefined
              L.push('  #' + (i + 1) + '  開始講 @' + t.at + 'ms   講咗 ' + ms(spoke) +
                '   → response.created +' + ms(toResp) + '   → 第一格聲 +' + ms(think) +
                (think !== undefined ? ('   ★ 伺服器思考 ' + (think / 1000).toFixed(1) + ' 秒') : ''))
            }
            L.push('')
            L.push('【點睇】')
            L.push('  伺服器思考 > 5 秒  → 真係 server 慢，冷啟動講法成立，值得做暖機')
            L.push('  伺服器思考 < 2 秒  → server 唔慢，慢喺上面連線階段（睇邊項數字大）')
            L.push('')
            L.push('【session 原始回包】驗音頻欄位名（官方文檔話應該係 input_audio_format）：')
            L.push('  ' + (QwenVoice._sessRaw || '（未收到 session.created/updated）'))
            const txt = L.join('\n')
            console.log(txt)
            return txt
          }
          window.__vcoQwenResetLog = () => { QwenVoice._evLog = []; QwenVoice._evAll = []; QwenVoice._lastTranscript = ''; return 'cleared' }
        } catch (e) {}

        const obs = new MutationObserver((muts) => {
          if (reader.live) { try { obs.disconnect() } catch (e) {} ; return }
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
        let micOn = false // 聽寫進行中：朗讀收工唔好搶走圓球狀態
        Speaker._onStart = () => {
          orbState('speaking')
          setStatus('speaking')
        }
        Speaker._onIdle = () => {
          if (micOn) return
          orbState('idle')
          setStatus('idle')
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
              micOn = false
              orbState('idle')
              setStatus('idle')
            }
          })
          if (!ok) {
            hint('麥克風啟動失敗，再試過一次啦～')
            return
          }
          micOn = true
          orbState('listening')
          setStatus('listening')
        }
        orb.addEventListener('click', (ev) => {
          // 有 Qwen key → 圓球即係開/收即時語音對話；冇 key → 舊有語音輸入文字。
          // Shift+撳＝強制聽寫（Qwen key 存在都照用——寫入主會話嘅入口唔會被語音對話食咗）
          if (ev.shiftKey) {
            micToggle()
            return
          }
          if ((cfg && cfg.qwenKey) || (QwenVoice.state !== 'idle' && QwenVoice.state !== 'error')) {
            QwenVoice.toggle()
            return
          }
          micToggle()
        })
        orb.addEventListener('contextmenu', (ev) => {
          ev.preventDefault()
          toggleDrawer()
        })

        // ── 設置事件 ──
        modeSel.addEventListener('change', () => saveCfg({ speakMode: modeSel.value }))
        qwenVoiceSel.addEventListener('change', () => {
          if (qwenVoiceSel.value === '__custom__') {
            rowQwenCustom.style.display = ''
            qwenVoiceIn.focus()
            return
          }
          rowQwenCustom.style.display = 'none'
          qwenVoiceIn.value = qwenVoiceSel.value
          saveCfg({ qwenVoice: qwenVoiceSel.value })
        })
        qwenVoiceIn.addEventListener('change', () => {
          const v = qwenVoiceIn.value.trim()
          saveCfg({ qwenVoice: v })
          if (QWEN_VOICE_OPTIONS.some((o) => o[0] === v)) {
            qwenVoiceSel.value = v
            rowQwenCustom.style.display = 'none'
          }
        })
        qwenKeyIn.addEventListener('change', () => {
          const v = qwenKeyIn.value.trim()
          saveCfg({ qwenKey: v })
          if (v) {
            notifyUI('Qwen key 已存本機（唔會上傳）')
            postKeyToRelay(v)
          }
        })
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

        // ── slot：隱形橋接組件，持續回填 inputActions／draft，並接通 snapshot 朗讀數據源 ──
        function BridgeComponent(props) {
          const currentDraft = typeof props.useInput === 'function'
            ? props.useInput((input) => input.draft)
            : props.input?.draft
          if (typeof currentDraft === 'string') bridge.draft = currentDraft
          // DSH 0.1.6: text belongs to the Chat view, not Session control state.
          const hasConversation = typeof props.useConversation === 'function'
          const chatSlice = hasConversation
            ? props.useConversation((s) => s.views.get('chat')?.legacy)
            : null
          const running = typeof props.useSession === 'function'
            ? props.useSession((s) => s.running)
            : false
          const answer = chatSlice ? fullAnswer(chatSlice) : null
          React.useEffect(() => {
            if (answer === null) return // Do not disconnect fallback before Chat is ready.
            reader.feed(answer, props.sessionId)
            reader.flush(answer, running)
          }, [answer, props.sessionId, running])
          try {
            if (props && props.inputActions && typeof props.inputActions.setDraft === 'function') {
              bridge.actions = props.inputActions
            }
          } catch (e) {}
          if (hasConversation) return h('span', { className: 'vco-bridge', style: { display: 'none' } })
          // snapshot 數據源接線（hook 只可以喺 render 期間叫，且每次 render 次數要一致）
          try {
            // input.left 嘅 owner share 直接俾 point-in-time snapshot（DSH slots
            // 契約：skeleton 會喺 session/input 任一 store 變更時 re-render 呢區，
            // 所以 render 入面直接讀 props.session 就係最新——唔使 subscribe）
            if (props && props.session && !snapMode && Array.isArray(props.session.nodes)) {
              const s = props.session
              reader.feed(fullAnswer(s), s && s.sessionId)
              reader.flush(fullAnswer(s), s && s.running)
              return h('span', { className: 'vco-bridge', style: { display: 'none' } })
            }
            if (props && !snapMode) {
              if (props.session && typeof props.session.subscribe === 'function') snapMode = 'obs'
              else if (typeof props.useSession === 'function') snapMode = 'hook'
            }
            if (snapMode === 'obs' && props && props.session && !BridgeComponent._subscribed) {
              BridgeComponent._subscribed = true
              const src = props.session
              let prevRunning = null
              const pump = () => {
                let s = src
                try { s = src.getSnapshot ? src.getSnapshot() : src } catch (e2) {}
                reader.feed(fullAnswer(s), s && s.sessionId)
                const running = !!(s && s.running)
                reader.flush(fullAnswer(s), running)
                prevRunning = running
              }
              src.subscribe(pump)
              pump()
            } else if (snapMode === 'hook' && props && typeof props.useSession === 'function') {
              const full = props.useSession(fullAnswer)
              const sid = props.useSession((s) => (s && s.sessionId) || null)
              reader.feed(full, sid)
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
            // Qwen 通道要明確收線：唔收會遺留 WebSocket、麥克風 track
            // 同兩個 AudioContext（瀏覽器對同時開嘅 AudioContext 有上限）
            try {
              QwenVoice.stop()
            } catch (e) {}
            Speaker.stop()
            Speaker._onStart = null
            Speaker._onIdle = null
            notifyUI = null // 唔好再向已經拆走嘅 root 掛 toast
            // 拆走測試／偵錯用嘅全域鈎，免得指住已卸載嘅實例
            try {
              const hooks = ['__vcoDebug', '__vcoOrbState', '__vcoQwenState', '__vcoQwenToggle', '__vcoQwenStop', '__vcoQwenRaw', '__vcoQwenMicGate', '__vcoQwenJitter']
              for (const k of hooks) {
                try { delete window[k] } catch (e2) { window[k] = undefined }
              }
            } catch (e) {}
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
