# 給原本開發 dsh-voice-companion 的 agent 的問題清單

> 背景：另一位 reviewer 通讀咗成個 repo（README、`lib/client.js` 1300+ 行、
> `tools/relay.js`、`package.json`、`cordis.patch.yml`），已經修好一批「淨睇
> 代碼就知係錯」嘅問題。但仲有一批**要有 DSH 內部知識、或者要有真實 runtime
> log 先答得到**——呢啲就係下面呢份清單。
>
> 行號對應**修改後**嘅 `lib/client.js`（v0.5.0，已修 #3/#4/#5/#6/#7/#8/#10/#11）。
> 請逐條答；如果某條要跑嘢先答到，唔該直接跑（你有機器同瀏覽器）。

---

## A. DSH 平台 API 契約 —— 呢部分我完全靠睇代碼倒推，冇官方文檔

### A1. session snapshot 嘅正式形狀係咩？

`fullAnswer(snap)`（L1088–1105）假設咗：

```js
snap.nodes[].kind === 'assistant'
snap.nodes[].blocks[].kind === 'text'
snap.nodes[].blocks[].text            // string
snap.partial.blocks[]                 // 串流中嘅未完成訊息
snap.sessionId
```

**問題：**
1. 呢個結構係咪官方穩定 API？定係內部實作細節（隨時會變）？
2. `blocks[].kind` 除咗 `'text'` 仲有咩值（`'think'`? `'tool'`? `'error'`?）？有冇完整列表？
3. 串流中嘅訊息由 `snap.partial` 「畢業」變成 `snap.nodes` 嘅一員嗰一刻，
   `fullAnswer()` 拼出嚟嘅字串**係咪保證逐字相同**？
   （因為 `reader.feed()` L1110 用前綴比對判斷「有冇新內容」，一唔相同就會
   當係分支切換、靜靜重設基線唔朗讀——最後一段可能會漏讀。）

### A2. 有冇更輕嘅方法攞「最新一條 assistant 回覆」？

而家 `fullAnswer()` **每收到一個串流 delta 就重建成個會話嘅字串**，再做
`slice()` 前綴比較。幾百輪嘅長會話，每個 delta 都係 O(n) 字串操作。

**問題：** 有冇官方 API 直接攞「最後一個 assistant node」或者「本次回覆嘅
增量」？定係我哋要自己 cache 住 `nodes.length` 做增量？

### A3. slot 契約：`inputActions` / `input.draft` 有冇 race？

L1336 用 `slots.inject('conversation.input.left', ...)`，橋接組件
（L1300–1332）不斷回填 `bridge.actions` / `bridge.draft`。

**問題：**
1. `inputActions.setDraft(text)` 之後，`props.input.draft` **幾時**先會反映
   到新值？（`handoffToMain()` L607 讀 `bridge.draft` 再拼上去——如果連續
   兩次 handoff 之間 React 未 re-render，第二次會用舊 draft 蓋咗第一次。）
2. 有冇官方嘅 **append**（而唔係 set）draft API？
3. `conversation.input.left` 呢個 slot 名同 `order: 30` 係咪穩定？有冇官方
   slot 清單？
4. `props.session`（observable，有 `.subscribe`）同 `props.useSession`（hook）
   兩條路——實際上邊條係官方支援嘅？代碼兩條都寫咗做 fallback，想收窄。

### A4. 有冇「回覆已完成」事件？

而家判斷「回答完咗」係靠 delta 停咗 + 90 秒 timeout 窗口。如果平台有
`response finished` / `message complete` 之類嘅事件，朗讀邏輯可以簡潔好多，
亦解決到 A1.3 嗰個漏讀問題。

---

## B. DashScope realtime 實際事件 —— 要真 log 先答到

### B1. 請 dump 一次完整 session 嘅 event type 列表

代碼而家用**模糊字串比對**：

```js
L570:  if (t.indexOf('cancel') >= 0 || t.indexOf('truncat') >= 0) { ... }
L584:  if (t.indexOf('function_call') >= 0) { ... }
```

呢種寫法通常代表「當時唔知確切事件名」。佢又脆又危險——任何含 "cancel"
字樣嘅新事件都會誤中，順序上仲要行喺 `response.done` 前面。

**請做：** 開一次完整對話（包括一次插嘴打斷、一次 `handoff_to_dsh` 工具調用），
把收到嘅**所有** `ev.type` 順序 dump 出嚟。有咗真名就可以改成精確 `switch`。

（提示：`window.__vcoQwenState().events` 有最近 14 個事件名，可以由呢度入手。）

### B2. function call 事件嘅確切形狀

L584–597 而家係防禦式亂咁試：

```js
const callId = ev.call_id || (ev.item_id || '')
if (typeof ev.arguments === 'string' && ev.arguments) { ... }
```

**問題：**
1. 確切事件 type 係咪 `response.function_call_arguments.done`？
2. `call_id` 真係喺 `ev.call_id`，定係 `ev.item.call_id`？
3. 回覆個 loop——`conversation.item.create` 帶 `function_call_output`，
   跟住 `response.create`（L613–616）——係咪官方正確做法？

### B3. `response_id` 究竟喺邊？

L553 / L562 / L565 假設 `ev.response_id` 喺**事件頂層**。但 OpenAI realtime
規格通常係 `ev.response.id`。呢個直接影響「插嘴時清走舊回應音頻」嘅邏輯
（L562）——如果讀錯欄位，永遠係 `undefined`，個防重疊機制等於冇。

**請確認**，順便睇下實際有冇兩把聲重疊過。

### B4. `session.update` 嘅 `audio.format` 寫法啱唔啱？

L510–513：

```js
audio: { input:  { format: { type: 'pcm', sample_rate: 16000 } },
         output: { format: { type: 'pcm', sample_rate: 24000 } } }
```

規格上有啲版本係 `input_audio_format: 'pcm16'` 咁樣扁平寫。**請對住實際
`session.updated` 回包核對**——如果 server 靜靜咁 ignore 咗，採樣率就會唔啱，
聲音會變調或者變速。

---

## C. 聲線同計費 —— 要查官方

### C1. 邊幾個聲線 realtime 真係支援？

L933 個清單係 `Kiki / Rocky / Tina / Ethan`（Cherry 已經確認唔支援、移除咗）。

**問題：** 呢四個逐個試過未？有冇官方 API 或者文檔頁攞到 realtime 模型嘅
可用 voice 清單？（最好用代碼動態攞，唔好再 hardcode。）

### C2. 現行定價、幣種、免費額度

README 原本寫「¥33.72／百萬 token 輸入、¥132.65／百萬 token 輸出（新加坡區）」。
國際區通常以**美元**計價，所以呢個數同幣種有疑問，我已經喺 README 改成
「僅供參考、以官網為準」。

**請查實**：`qwen3.5-omni-flash-realtime` 喺國際區（新加坡）嘅實際單價、幣種、
同新帳戶免費額度，然後更新 README。

---

## D. 三個「我改得到，但要你先答一個前置問題」

### D1. 瀏覽器 fetch 去 `127.0.0.1:3081` 會唔會被 CSP 擋？

**現況：README 講「key 會自動 POST 入 relay」，但代碼根本冇實作**——全份
`client.js` 冇任何 `fetch`／`XMLHttpRequest`。所以 relay 永遠 `apiKey === ''`，
撳圓球即刻收到 `close(4401)`。用戶要手動 `curl` 餵 key。（我已經照實改咗
README，加咗〈已知限制〉。）

**要問你先答：** DSH web server 出嘅頁面有冇設 `Content-Security-Policy`？
`connect-src` 容唔容許 `http://127.0.0.1:3081`？

- 容許 → 我直接喺 `qwenKeyIn` 嘅 change handler ＋ `QwenVoice.start()` 加 `fetch` POST，問題解決
- 唔容許 → 要行第二條路（例如 relay 讀環境變數／本機檔案，或者改由 DSH node 側轉發）

### D2. DSH web 實際 origin 係咩？

`tools/relay.js` 對 `POST /key` 同 WebSocket 連線**完全冇 Origin／token 檢查**，
而且開咗 `Access-Control-Allow-Origin: *`。關鍵係：**瀏覽器嘅 WebSocket 唔受
CORS 保護**——relay 行緊嗰陣，用戶打開嘅任何網頁都可以 `new WebSocket(
'ws://127.0.0.1:3081')` 借用佢個 DashScope 額度，佢完全睇唔到。

**要問你先答：** DSH web 實際 serve 喺邊個 origin？`http://127.0.0.1:3080`？
`http://localhost:3080`？定係 port 可配置？（我要寫白名單，寫錯會直接連唔到。）

### D3. AudioWorklet 嘅檔案點 serve？

L635 用緊 `createScriptProcessor(4096, 1, 1)`——已經 deprecated，而且行喺主
線程，係音頻斷續（`_stats.gaps`）嘅其中一個成因。正路係換 `AudioWorklet`。

**但有個實際障礙：** `client.js` 係經典腳本工廠（冇 `import`／冇 bundler），
而 `AudioWorklet.addModule()` **要一個獨立檔案 URL**。

**要問你先答：** DSH 除咗 `/plugins/dsh-voice-companion/client.js` 之外，會唔會
serve 個 package 入面其他檔案（例如 `lib/worklet.js`）？如果唔會，我就用
`Blob` URL 內聯——但想知有冇官方做法／有冇其他插件做過。

### D4. `micGate` 點解有實作但冇接線？

L639 有 `if (self.micGate) return`（收咪），但**全份代碼只有 debug hook
`window.__vcoQwenMicGate` 會設佢**，正常流程從來唔會用。

而 L546 個註釋寫住「喇叭回聲都會觸發 speech_started，令每句開頭被自己插斷」
——即係話回聲**確實係一個實際遇過嘅問題**。

**問題：** `micGate` 係咪當初為咗解決回聲而寫、試過但影響咗插嘴功能，所以
擱置咗？定係純粹未接完？知道背景先決定係接返（半雙工）定係另想辦法
（能量門檻／AEC 調參）。

---

## E. 一個設計決策（唔係 bug，想知當初點諗）

L1201 附近：**一填咗 DashScope key，單擊圓球就固定係開 Qwen 語音對話**，
v0.2 嘅核心功能（Web Speech 聽寫注入主輸入框）等於冇咗入口，除非清走 key。

**問題：** 呢個係有意嘅取捨（「有 Qwen 就唔需要聽寫」）定係漏咗？
如果要兩者共存，你會傾向點做——Shift+撳？設置加個「圓球單擊行為」選項？
定係雙擊？

---

## 附：已經修好、唔使再問嘅嘢

以下 12 項已經改咗並寫返落 repo，**唔好重複修**：

- `createRecognizer` 閉包競態（舊 instance 遲到嘅 `onend` 會殺死新 instance）— 已加身分比對
- `QwenVoice.busy` → `.speaking`（打錯屬性名，條件永遠成立）
- `onEvent` 加 `typeof t !== 'string'` 守衛（原本會拋錯兼被靜默吞掉）
- 卸載時補 `QwenVoice.stop()` ＋ 清全域 `__vco*` hook ＋ `notifyUI = null`
- 開 Qwen 前 `Speaker.stop()`（免兩把聲重疊）
- 移除兩條必然失敗兼會將 API key 曝喺 network log 嘅 `?api-key=` / `?key=` 直連後備
- `playChunk` 加 16-bit carry buffer（chunk 邊界唔對齊會令 `createBuffer` 收到小數 frameCount 直接拋）＋ `DataView` 補返 `byteOffset`/`byteLength`
- `stopPlayback` 先摘 `onended` 再 `stop()`（免圓球喺新回應開頭閃）
- 斷線 code `4401` 加專門診斷訊息
- 死代碼清理：`ttsEngine`、`Speaker._stopping`、成段 Fish Audio 註釋
- 版本註釋 v0.2.0 → v0.5.0（`client.js` / `index.js`）
- `package.json` 嘅 `files` 加 `tools/**` 同 `LICENSE`；補 `LICENSE` 檔；README 全面校訂＋新增〈已知限制〉一節

**仲未做、等你答完先做嘅：** relay key 自動 POST（D1）、relay 來源認證（D2）、
朗讀按句子邊界分段（唔使問，純前端，但要實聽驗收）、AudioWorklet（D3）、
半雙工回聲處理（D4）。
