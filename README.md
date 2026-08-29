# dsh-voice-companion

小圓——DSH Web GUI 的**主會話語音化身** v0.4.0：屏幕右邊一顆會眨眼的人面圓球。
撳它開麥講廣東話，轉出來的文字直接注入主聊天輸入框（跟手打一樣，帶完整會話
上下文）；你按 Enter 送出後，主會話的新回覆會由小圓自動朗會由小圓自動朗讀（瀏覽器內置聲），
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
  ＝開/收即時語音對話：麥克風 16kHz PCM 串流 → DashScope realtime
  WebSocket → `qwen3.5-omni-flash-realtime` → 24kHz 語音即時播出。
  - 原生粵語聲 **Kiki**（甜妹鄰家聲，默認）／**Rocky**（風趣幽默）
  - **語義打斷**（semantic VAD）：你中途插嘴，佢即刻停低聽你
  - 內置小圓 persona：答得短、口語、自然（唔照稿朗讀）
  - 答話時浮出字幕泡泡（8 秒後自動收起）
  - 對話全程**唔會入 DSH 主會話**——純傾偈通道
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
3. 起本地轉發（瀏覽器 WebSocket 唔可以自訂 Authorization header，所以要一個
   localhost 中繼幫 DashScope 加認證；key 由瀏覽器即時 POST 入去，唔落盤）：

```powershell
cd tools            # 本 repo 嘅 tools/
npm install ws      # 一次性
node relay.js       # 保持運行（聽 ws://127.0.0.1:3081）
```

4. 單擊圓球 → 講嘢就得（刷新頁面後 key 會自動 POST 返入 relay）

免費額度：國際區新帳戶送 100 萬輸入＋100 萬輸出 token（90 日內）。之後
`qwen3.5-omni-flash-realtime` 按量計費：輸入音頻 ¥33.72/百萬 token、輸出
語音 ¥132.65/百萬 token（新加坡區）——日常傾偈一分鐘約 HK$0.1。

熱迭代（開發機）：pnpm 對 `file:` 依賴生成真拷貝，改源碼想即時生效需刪拷貝
換目錄 Junction：

```powershell
Remove-Item -Recurse -Force "$env:USERPROFILE\.dsh\profiles\web\node_modules\dsh-voice-companion"
cmd /c mklink /J "$env:USERPROFILE\.dsh\profiles\web\node_modules\dsh-voice-companion" "C:\Users\<你>\dsh-voice-companion"
```

之後改源碼＝瀏覽器 Ctrl+Shift+R 即生效（web server 每請求重讀盤）。

## 【使用流程】

**即時語音對話（有 Qwen key）**：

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

## 【私隱與邊界】

- **金鑰與網絡**：Qwen 模式開啟時，音頻經 WebSocket 直連 DashScope realtime
  API（`dashscope-intl.aliyuncs.com`）；key 只存你本機瀏覽器 localStorage
  （`dsh_vc_config.qwenKey`），唔會入 repo。Qwen 模式關閉／無 key：插件唯一
  網絡請求係聽寫走瀏覽器內置 Web Speech API（Chrome 核心通常把音頻送往廠商
  語音服務），朗讀用瀏覽器內置合成；插件不收集、不存儲音頻。
- **會話邊界**：Qwen 即時對話完全獨立於 DSH 主會話——佢睇唔到主會話上下文，
  主會話亦收唔到呢啲對話。
- **朗讀偵測限制**：基於 DOM 啟發式＋會話快照，極少數情況可能漏讀；如被打擾
  可切換朗讀模式或關閉。
- **瀏覽器相容性**：Firefox/Safari 不支援 Web Speech 聽寫；Qwen 模式需要支援
  getUserMedia＋WebSocket 嘅現代瀏覽器；咪高峰需安全上下文
  （http://127.0.0.1:3080 或 HTTPS）。
- **與 dsh-voice-input 的關係**：功能重疊（同一輸入框 slot、同一 setDraft
  路徑），共存不衝突但按鈕會重複；擇一啟用即可。

License: MIT.
