# dsh-voice-companion

小圓——DSH Web GUI 的**主會話語音化身** v0.3.0：屏幕右邊一顆會眨眼的人面圓球。
撳它開麥講廣東話，轉出來的文字直接注入主聊天輸入框（跟手打一樣，帶完整會話
上下文）；你按 Enter 送出後，主會話的新回覆會由小圓自動朗讀（默認 Fish Audio
神經聲線，失敗自動跌返內置聲），朗讀時圓球綠光微亮。

> v0.3.0：接入 **Fish Audio TTS**（經 OpenRouter `fish-audio/s2.1-pro-free:free`
> 免費檔）——神經聲線精選下拉（普通話女聲／央視男聲／TVB 女聲），Fish 失敗
> 自動跌返瀏覽器內置聲；朗讀改讀**會話快照**（只讀 AI 回答正文——思考過程、
> 統計列、界面文字一概不讀；DOM 啟發式只做後備）；智能分段（序號／箭頭符號
> 清洗＋逐段看門狗防卡死）；設置抽屜按引擎顯示對應選項。Fish API key 不入
> repo：安裝後在瀏覽器 console 存一次 localStorage 即可（見【安裝】）。
>
> v0.2.1：①「跟麥」朗讀改為 90 秒**滾動窗口**——回答仲陸續出字就一路續期，
> 長回答（多輪工具調用那種）唔會再讀到一半斷；②修復 Fish 引擎朗讀完結後
> 圓球卡喺「講緊嘢」綠光狀態嘅 bug（現在播完會正確返「得閒中」）。
>
> v0.2 架構變更：不再自帶 OpenRouter 大腦與獨立對話框——小圓就是主會話的
> 嘴和耳，上下文即當前會話本身。

## 【功能特徵】

- **懸浮圓球 · 三態視覺**：64px 圓形 fixed 右下（right:24px bottom:120px），
  白色膠囊雙眼每 4.5 秒眨眼；vco-idle 柔紫呼吸 / vco-listening 青色光暈（聽寫中）
  / vco-speaking 翠綠光暈（朗讀中，明顯亮過 idle＝微微發亮）。旁邊有狀態膠囊
  （得閒中／聽緊你講嘢／講緊嘢／已輸入，撳 Enter 送出～）。
- **聽寫注入主輸入框**：Web Speech API 連續聽寫（默認 zh-HK，設置可換），
  終稿經官方 `inputActions.setDraft` 路徑接到草稿尾（CJK 直連、ASCII 補空格）；
  與主會話輸入框完全同構，支持繼續手動編輯。送出一律由你按 Enter 完成——
  插件永不代你發送。
- **回覆自動朗讀**：**優先讀會話快照**（DSH session 數據：只抽取 AI 回答的
  純文本塊——思考過程、統計列、界面文字天然排除；串流時只讀新增增量），
  DOM 啟發式偵測僅作後備。三種朗讀模式：跟住我講嘢之後（默認，講完後開始
  90 秒滾動窗口——回答仲陸續出字就一路續期，靜止 90 秒先停）／朗讀所有新
  訊息／關閉朗讀。
- **Fish Audio 神經 TTS（默認引擎）**：經 OpenRouter `/audio/speech` 調用
  `fish-audio/s2.1-pro-free:free`（免費檔 20 req/min）；串流 delta 合併
  （0.8s 靜默或滿 240 字先發一請求）；任一環節失敗自動跌返瀏覽器內置聲；
  聲線精選下拉（含自訂 Voice Library id）。API key 由瀏覽器 localStorage
  提供（不入 repo），無 key 時自動用內置聲。
- **內置聲 TTS（後備引擎）**：getVoices 異步守衛（voiceschanged＋3s 超時）；
  scoreVoice 自動評分挑最佳女聲（hiumaan 海曼／hiugaai 曉佳／yuenhan 等
  關鍵詞優先）；剝 markdown 與 emoji 後按。！？!?\n 分段；播放隊列帶代幣
  防串音；速度滑桿 0.7–1.3。
- **設置輕量**：朗讀模式／辨識語言／聲線（內置引擎用）／速度／語音引擎／
  Fish 聲線，按引擎自動顯示對應選項，存本機 localStorage（鍵 dsh_vc_config）；
  Esc 收起抽屜。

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

**啟用 Fish 聲（可選）**：F12 → Console 執行一次（用你自己的 OpenRouter key）：

```js
localStorage.setItem('dsh_vc_config', JSON.stringify(
  { ...JSON.parse(localStorage.getItem('dsh_vc_config') || '{}'), fishKey: 'sk-or-v1-你的key' }))
```

之後 Ctrl+Shift+R；右鍵圓球 → 語音引擎揀「Fish Audio」即可。唔存 key 就
自動用瀏覽器內置聲，功能照常。

熱迭代（開發機）：pnpm 對 `file:` 依賴生成真拷貝，改源碼想即時生效需刪拷貝
換目錄 Junction：

```powershell
Remove-Item -Recurse -Force "$env:USERPROFILE\.dsh\profiles\web\node_modules\dsh-voice-companion"
cmd /c mklink /J "$env:USERPROFILE\.dsh\profiles\web\node_modules\dsh-voice-companion" "C:\Users\<你>\dsh-voice-companion"
```

之後改源碼＝瀏覽器 Ctrl+Shift+R 即生效（web server 每請求重讀盤）。

## 【使用流程】

1. 撳右下圓球 → 圓球變青光「聽緊你講嘢」（連續聽寫，終稿陸續入框）
2. 講完再撳一下圓球收麥
3. 檢查輸入框草稿 → 按 Enter 送出（插件永不代你發送）
4. 主會話回答 → 小圓自動朗讀＋綠光

**設置入口**：**右鍵**圓球開關設置抽屜（單擊＝開/收麥）。Esc 亦可收起抽屜。

## 【私隱與邊界】

- **金鑰與網絡**：插件唯一網絡請求是 Fish 引擎開啟時經 OpenRouter
  `/audio/speech` 做語音合成（送出「要朗讀的回答文字」）；key 只存你本機
  瀏覽器 localStorage（`dsh_vc_config.fishKey`），唔會入 repo、唔會傳去
  第三方。用內置聲引擎＝插件零網絡請求、零憑證；AI 回答一律由 DSH 主會話
  （你既有的模型路由）完成。
- **語音通道**：聽寫走瀏覽器內置 Web Speech API（Chrome 核心通常把音頻
  送往廠商語音服務），TTS 用瀏覽器內置合成；插件不收集、不存儲音頻。
- **朗讀偵測限制**：基於 DOM 啟發式，極少數情況可能漏讀、誤讀非對話文本
  （如通知氣泡）；如被打擾可切換朗讀模式或關閉。
- **瀏覽器相容性**：Firefox/Safari 不支援語音辨識（mic 降級提示）；
  咪高峰需安全上下文（http://127.0.0.1:3080 或 HTTPS）。
- **與 dsh-voice-input 的關係**：功能重疊（同一輸入框 slot、同一 setDraft
  路徑），共存不衝突但按鈕會重複；擇一啟用即可（在 profile bundles 移除
  其中一項並重啟）。

License: MIT。
