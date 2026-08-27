# dsh-voice-companion

小圓——DSH Web GUI 的語音夥伴插件 v0.1：屏幕右邊一顆會眨眼的人面圓球，
點開是深色聊天面板，可以打字或按麥克風講廣東話，AI 用年輕女性粵語聲回答，
朗讀時圓球微微發光。像桌面版 ChatGPT 語音模式，但長在你的 DSH 上。

## 【功能特徵】

- **懸浮圓球 · 四態視覺**：64px 圓形容器 fixed 右下（right:24px bottom:120px），
  白色膠囊形雙眼＋高光、radial-gradient 底色，每 4.5 秒眨眼一次（vco-blink）；
  同一容器以類名切換四個狀態——vco-idle 柔紫呼吸 / vco-listening 青色光暈 /
  vco-thinking 琥珀慢脈衝 / vco-speaking 翠綠光暈脈衝（明顯亮過 idle＝朗讀發光），
  hover 放大 1.05。點擊圓球開／關面板，Esc 快捷關閉。
- **粵語 STT**：Web Speech API 語音辨識（默認 lang=zh-HK，設置內可換其他選項）；
  interim 結果即時寫入輸入框做草稿，isFinal 自動等同按下送出；TTS 朗讀期間
  recognizer 強制暫停不自啟，杜絕自問自答迴圈。不支持語音辨識的瀏覽器 mic
  按鈕直接停用並出降級提示。
- **年輕女性粵語 TTS**：speechSynthesis 先剝離 markdown 符號與 emoji 再按
  。！？!?\n 切段逐段入隊連播；getVoices() 異步守衛＋voiceschanged 監聽；
  scoreVoice 自動評分挑最佳女聲（hiumaan 海曼／hiugaai 曉佳／yuenhan 等
  真實關鍵詞優先）；速度滑桿 0.7–1.3；辨識／思考／朗讀狀態同步映照在圓球上。
- **OpenRouter 自配 key**：瀏覽器直連 POST /api/v1/chat/completions，默認模型
  z-ai/glm-5.2:free（可切 z-ai/glm-5.3-flash、z-ai/glm-5.3）；HTTP 429 或網絡
  失敗等 1500ms 自動重試一次再報錯、401 提示 key 無效；錯誤一律出廣東話氣泡。
  未配置 key 時只顯示三步驟引導卡，配置前絕不發請求。
- **本地對話歷史**：歷史保存在瀏覽器 localStorage（上限 60 條，超出丟最舊，
  系統提示不入列表），重開瀏覽器原樣還原；『清除對話』即時生效。

## 【安裝】

前置：全局可用 pnpm（沒有就先 `npm install -g pnpm`）。PowerShell 兩步：

步驟一——把本目錄裝進 web profile 的 node_modules：

```powershell
pnpm --dir "$env:USERPROFILE\.dsh\profiles\web" add --save-exact "file:C:/Users/<你>/dsh-voice-companion"
```

步驟二——重啟 dsh web，刷新瀏覽器後右下角即可見小圓。

> 熱迭代提示：pnpm 對 `file:` 協議依賴生成的是 profile node_modules 裡的
> **真拷貝**（不是 Junction/symlink）。之後直接修改本目錄源碼，插件加載的
> 仍是舊快照。熱迭代方案＝刪掉拷貝、換成指向源碼目錄的目錄 Junction：

```powershell
Remove-Item -Recurse -Force "$env:USERPROFILE\.dsh\profiles\web\node_modules\dsh-voice-companion"
cmd /c mklink /J "$env:USERPROFILE\.dsh\profiles\web\node_modules\dsh-voice-companion" "C:\Users\<你>\dsh-voice-companion"
```

換好 Junction 後改源碼全程免重啟 dsh web：保存文件 → 瀏覽器 Ctrl+Shift+R
強制刷新即可（web server 對 /plugins/*/client.js 每次請求都重新讀盤）。
首次安裝或 bundle 組態變更仍需重啟一次 dsh web 才生效。

## 【私隱與邊界】

- **API key 明文存放**：OpenRouter API key 以明文保存在你本機瀏覽器的
  localStorage（鍵 dsh_vc_config），只有本機瀏覽器讀取，本插件無任何服務器
  端存儲；也因此沒有加密——請勿在他人共用電腦上使用。
- **請求直連**：所有 AI 請求由你的瀏覽器直發 https://openrouter.ai/api/v1，
  不經 DSH 主進程或其他伺服器轉發；對話內容與 key 同走 HTTPS 直連。
- **語音通道**：麥克風辨識走瀏覽器內置 Web Speech API（Chrome 核心通常把
  音頻送往廠商語音服務處理），TTS 用瀏覽器內置合成引擎；本插件本身不額外
  收集、存儲或傳輸音頻。
- **瀏覽器相容性**：Firefox 與 Safari **不支持**語音辨識——語音入口會整體
  降級為提示文案（mic 按鈕停用）；打字對話與 TTS 在這些瀏覽器一般仍可用。

License: MIT。
