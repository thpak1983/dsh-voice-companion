# dsh-voice-companion

小圓——DSH Web GUI 的**主會話語音化身** v0.5.0：屏幕右邊一顆會眨眼的人面圓球。
撳它開麥講廣東話，轉出來的文字直接注入主聊天輸入框（跟手打一樣，帶完整會話
上下文）；你按 Enter 送出後，主會話的新回覆會由小圓自動朗讀（瀏覽器內置聲），
朗讀時圓球綠光微亮。

> v0.5.0：小圓進化成**語音 agent**——Qwen realtime function calling 接入
> `handoff_to_dsh` 工具：你叫佢「幫我開檔案／跑嘢／查嘢」，佢判斷要動手就
> 自動將任務**轉交主會話**（DSH 主 agent 實際執行），任務文字以
> 「【語音轉交・小圓】」開頭寫入主輸入框草稿，你按 Enter 確認先送出
> （永不代你發送）。轉交後小圓用把聲話你知。同時 Cherry 聲線確認唔獲
> realtime 模型支援，已從清單移除。
>
> v0.4.0：接入 **Qwen3.5-Omni 即時語音對話**——撳圓球即刻同 Qwen
> `qwen3.5-omni-flash-realtime` 全雙工傾偈：你講嘢佢聽，佢即刻用語音答你
> （原生粵語聲 **Kiki／Rocky**，另有 Tina／Ethan）。語義打斷
> （semantic VAD——你插嘴佢識停）、邊講邊聽、答話時顯示字幕泡泡。呢個模式
> 唔經 DSH 主會話，係真正的「同小圓傾偈」。同時移除 v0.3 嘅 Fish Audio 與
> MiniMax 直連朗讀引擎（TTS 照稿朗讀全面讓位俾原生語音對話；主會話回覆
> 朗讀改用瀏覽器內置聲）。
>
> v0.3.0：朗讀改讀**會話快照**（只讀 AI 回答正文——思考過程、統計列、界面
> 文字一概不讀；DOM 啟發式只做後備）；智能分段＋逐段看門狗防卡死。
>
> v0.2 架構變更：不再自帶大腦與獨立對話框——小圓就是主會話的嘴和耳，
> 上下文即當前會話本身。

## 【功能特徵】

- **懸浮圓球 · 三態視覺**：64px 圓形 fixed 右下（right:24px bottom:120px），
  白色膠囊雙眼每 4.5 秒眨眼；vco-idle 柔紫呼吸 / vco-listening 青色光暈
  （聽緊你講嘢）/ vco-speaking 翠綠光暈（講緊嘢）。旁邊有狀態膠囊。
- **Qwen 即時語音對話（v0.4.0 新增）**：有 DashScope key 時，**單擊圓球**
  ＝開/收即時語音對話：麥克風 16kHz PCM 串流 → 本機 relay → DashScope
  realtime WebSocket → `qwen3.5-omni-flash-realtime` → 24kHz 語音即時播出。
  - 原生粵語聲 **Kiki**（甜妹鄰家聲，默認）／**Rocky**（風趣幽默）
  - **語義打斷**（semantic VAD）：你中途插嘴，佢即刻停低聽你
  - 內置小圓 persona：答得短、口語、自然（唔照稿朗讀）
  - 答話時浮出字幕泡泡（8 秒後自動收起）
  - 對話全程**唔會入 DSH 主會話**——純傾偈通道（除非佢主動轉交，見下）
- **語音轉交主會話（v0.5.0 新增）**：Qwen realtime function calling →
  `handoff_to_dsh` 工具。你叫小圓做實事（開檔案、跑嘢、查本機），佢判斷要
  動手就自動將任務**轉交主會話**：任務以「【語音轉交・小圓】」寫入主輸入框
  草稿，**你按 Enter 確認先送出**（永不代你發送）——主 agent 實際執行後，
  回覆照現有機制朗讀。小圓冇手、主人有手，一開一合就是一對。
- **聽寫注入主輸入框**：冇 Qwen key 時，單擊圓球＝Web Speech API 連續聽寫
  （默認 zh-HK，設置可換），終稿經官方 `inputActions.setDraft` 路徑接到草稿
  尾；送出一律由你按 Enter 完成——插件永不代你發送。
- **回覆自動朗讀（內置聲）**：優先讀會話快照（只讀 AI 回答正文），DOM 啟發
  式僅作後備；三種朗讀模式（跟住我講嘢之後／所有新訊息／關閉）。
- **設置輕量**：Qwen 聲線（Kiki/Rocky/Tina/Ethan＋自訂）、DashScope
  API Key（password 欄，存本機）、朗讀模式／辨識語言／速度，全部存本機
  localStorage（鍵 dsh_vc_config）；右鍵圓球開抽屜，Esc 收起。

## 本機 DSH 0.1.6：relay 自動啟動

本機修訂的 host 插件會透過 DSH `subprocess` 服務，在載入時啟動 `tools/relay.js`（127.0.0.1:3081）。不再需要每次手動執行 relay。

- 3081 已被使用時保留現有程序，不啟動第二份，也不接管或停止它；端口被其他程式占用時仍需手動處理。
- 由插件啟動的子程序，在插件卸載／正常關閉 DSH 時終止並等待退出。
- 自動預連線關閉（`QWEN_RELAY_PREDIAL=0`）；不讀取金鑰檔，仍由瀏覽器在使用語音時提交已儲存的 key。
- 啟動失敗會寫入 DSH 日誌，不做無限重試；修正原因後重新載入插件或重新啟動 Web。
- 已在 DSH 0.1.6-alpha.1 的 Cordis／子程序服務上驗證生命週期邏輯；完整 Web 自啟動鏈仍需在下次正常啟動 `dsh web` 時驗收。不需要替換 CLI 或加入 Windows 登入啟動項。

離線生命週期測試（不碰 3081、不呼叫 Qwen）：設定 `DSH_TEST_PACKAGES` 指向官方安裝的 `@deepseek-ai` 目錄後執行 `node tools/test-relay-lifecycle.mjs`。涵蓋實際子程序啟停、本機 TCP echo、占用埠不重複啟動、立即取消及埠釋放；不代表語音端到端測試。

## 【安裝】

前置：全局可用 pnpm。

```powershell
# 方式一：從 GitHub 安裝（鎖 commit 最穩）
pnpm --dir "$env:USERPROFILE\.dsh\profiles\web" add --save-exact "github:thpak1983/dsh-voice-companion#<commit-hash>"

# 方式二：從本地目錄安裝
pnpm --dir "$env:USERPROFILE\.dsh\profiles\web" add --save-exact "file:C:/Users/<你>/dsh-voice-companion"
```

然後把 `"dsh-voice-companion"` 加進 profile 的 `dsh.profile.bundles` 陣列，
重啟 `dsh web`，瀏覽器 Ctrl+Shift+R 後右下即可見小圓。

**啟用 Qwen 即時語音對話**：

1. 到 [阿里雲 Model Studio](https://modelstudio.console.alibabacloud.com/)
   （國際區＝新加坡）開通並 **Create API Key**

2. 右鍵小圓 → 設置抽屜 → 「DashScope API Key」欄貼上（存本機 localStorage，
   唔會入 repo／唔會傳第三方）

3. 起本地轉發。瀏覽器 WebSocket 唔可以自訂 `Authorization` header，而
   DashScope realtime 淨係收 header 認證，所以要一個 localhost 中繼幫手加
   認證。relay 在 repo 的 `tools/`（用方式一安裝的話，喺
   `<profile>\node_modules\dsh-voice-companion\tools\`）：

   ```powershell
   cd tools        # 或者 node_modules\dsh-voice-companion\tools
   start-relay.cmd # 撳兩下都得——自動裝依賴＋冇行先起（冪等）
   ```

   手動等價：`npm install`（一次性）→ `node relay.js`（保持運行，聽
   ws://127.0.0.1:3081）。

4. **餵 key 俾 relay**：唔使手動——插件每次開語音線之前會自動將你個 key
   POST 入 relay（淨係 127.0.0.1 之間）。手動核對／後備：

   ```powershell
   curl.exe http://127.0.0.1:3081/status   # → {"hasKey":true,...}
   curl.exe -X POST --data "sk-你嘅key" http://127.0.0.1:3081/key
   ```

5. 單擊圓球 → 講嘢就得（Shift＋單擊＝強制聽寫模式）

### 喺另一部電腦用

自動啟動 relay 呢一步係跟住**呢部機嘅 DSH 啟動腳本**（`start-deepseek-harness-ox-alpha.ps1`），唔係插件本身——所以新機要自己搞一次：

1. 裝好 DSH＋插件（同呢部機一樣嘅方式）
2. relay 首次啟動：撳 `tools\start-relay.cmd`（自動裝依賴；之後每日都要行一次，或者照抄下面第 3 步變自動）
3. 想開 DSH 就自動起 relay：喺你嘅 DSH 啟動腳本加（冪等，行幾多次都唔會開雙份）：

   ```powershell
   # 放喺啟動 DSH 之前；$relayDir 換做實際 tools 目錄
   $relayScript = Join-Path $relayDir 'relay.js'
   $busy = $false
   try { $t = New-Object Net.Sockets.TcpClient; $t.Connect('127.0.0.1', 3081); $t.Close(); $busy = $true } catch { }
   if (-not $busy) { Start-Process node -ArgumentList "`"$relayScript`"" -WindowStyle Hidden }
   ```

4. 設置抽屜貼 API key（key 存 localStorage，唔跟 repo 走，新機要重貼一次）

計費（新加坡國際區，**USD 計價**，2026-08 查自[官方定價頁](https://www.alibabacloud.com/help/en/model-studio/qwen3-5-omni-flash-realtime)——會變，以官網為準）：輸入音頻 **$4.5**/百萬 token、輸出語音（輸出文字唔另收費）**$17.7**/百萬 token、文字輸入 $0.55/百萬 token。日常傾偈約 427 音頻 token 入／1500 語音 token 出每分鐘 ≈ **US$0.03（約 HK$0.22）一分鐘**。限速 RPM 60／TPM 100K。新帳戶免費額度以官網同帳單為準。

熱迭代（開發機）：pnpm 對 `file:` 依賴生成真拷貝，改源碼想即時生效需刪拷貝
換目錄 Junction：

```powershell
Remove-Item -Recurse -Force "$env:USERPROFILE\.dsh\profiles\web\node_modules\dsh-voice-companion"
cmd /c mklink /J "$env:USERPROFILE\.dsh\profiles\web\node_modules\dsh-voice-companion" "C:\Users\<你>\dsh-voice-companion"
```

之後改源碼＝瀏覽器 Ctrl+Shift+R 即生效（web server 每請求重讀盤）。

## 【使用流程】

**即時語音對話（有 Qwen key ＋ relay 已餵 key）**：

1. 單擊圓球 → 圓球青光「聽緊你講嘢」→ 直接講嘢
2. 佢答你嗰陣圓球綠光＋字幕泡泡；想插嘴就直接講（佢會停）
3. 要佢做實事就直接叫：「幫我開個檔案寫低…」——佢會轉交主會話，
   檢查主輸入框嘅「【語音轉交・小圓】」草稿後按 Enter，主 agent 就會做
4. 再單擊一下圓球＝收線

**聽寫＋朗讀（冇 Qwen key 照常用）**：

1. 單擊圓球 → 連續聽寫入輸入框 → 再撳一下收麥
2. 檢查草稿 → 按 Enter 送出
3. 主會話回答 → 小圓自動朗讀（內置聲）

**設置入口**：**右鍵**圓球開關設置抽屜。Esc 亦可收起抽屜。

## 【已知限制】

1. **relay 要手動餵 key**：插件目前唔會自動將 localStorage 入面嘅 key POST
   去 `http://127.0.0.1:3081/key`，所以每次重開 relay 都要行一次上面第 4 步
   嘅 `curl`。（未實作，非設計如此。）
2. **relay 冇來源認證**：`tools/relay.js` 對 `POST /key` 同 WebSocket 連線
   都冇 Origin／token 檢查，而瀏覽器嘅 WebSocket **唔受 CORS 保護**。即係
   話 relay 行緊嗰陣，你打開嘅任何網頁理論上都可以連上 `127.0.0.1:3081`
   借用你嘅 DashScope 額度。**建議淨係喺需要用嘅時候先開 relay，用完關咗。**
3. **串流朗讀分段偏碎**：主會話回覆嘅朗讀係按 snapshot delta 逐段送入合成
   隊列，唔係按句子邊界切；長回答有機會聽落斷續，隊列積壓時亦會丟句。
4. **有 key 就冇聽寫入口**：一旦填咗 DashScope key，單擊圓球固定係開 Qwen
   語音對話，冇辦法再用 Web Speech 聽寫注入輸入框（要用返聽寫就要暫時清走
   key）。
5. **`yue-Hant-HK` 同 `zh-HK` 效果一樣**：辨識語言選單兩個選項最終都會送
   `zh-HK` 俾瀏覽器。
6. **朗讀偵測限制**：基於會話快照＋DOM 啟發式，極少數情況可能漏讀；如被
   打擾可切換朗讀模式或關閉。

## 【私隱與邊界】

- **金鑰與網絡**：key 只存你本機瀏覽器 localStorage（`dsh_vc_config.qwenKey`），
  唔會入 repo。Qwen 模式開啟時，音頻走「瀏覽器 →（**本機明文 `ws://`、目前
  無認證**）→ `tools/relay.js` → `wss://dashscope-intl.aliyuncs.com`」；
  relay 只在記憶體持有 key，唔落盤，但亦冇任何存取控制（見〈已知限制〉2）。
- **Qwen 模式關閉／無 key**：插件唯一網絡行為係聽寫走瀏覽器內置 Web Speech
  API（Chrome 核心通常把音頻送往廠商語音服務），朗讀用瀏覽器內置合成；
  插件本身不收集、不存儲音頻。
- **會話邊界**：Qwen 即時對話完全獨立於 DSH 主會話——佢睇唔到主會話上下文，
  主會話亦收唔到呢啲對話。唯一跨界通道係 `handoff_to_dsh`，而且只寫草稿、
  **永不代你發送**。
- **瀏覽器相容性**：Firefox/Safari 不支援 Web Speech 聽寫；Qwen 模式需要支援
  getUserMedia＋WebSocket 嘅現代瀏覽器；咪高峰需安全上下文
  （http://127.0.0.1:3080 或 HTTPS）。
- **與 dsh-voice-input 的關係**：功能重疊（同一輸入框 slot、同一 setDraft
  路徑），共存不衝突但按鈕會重複；擇一啟用即可。

License: MIT（見 [LICENSE](./LICENSE)）。
