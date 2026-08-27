// dsh-voice-companion — host half（宿主空殼）
//
// 本插件的全部行為——右下角會眨眼的人面圓球、聊天面板、廣東話 STT、
// 女聲 TTS、OpenRouter 直連通訊——都存在於瀏覽器端的 lib/client.js。
// 宿主半邊按外掛合約只需提供最小 ESM 形狀：
//   1. 讓 cordis.patch.yml 的 `- insert:` 行能以命名空間條目掛載本包；
//   2. 讓客戶端構建掃描到本包宣告的 dsh.client(platform:web)，從而把
//      lib/client.js 以 /plugins/dsh-voice-companion/client.js 派發給瀏覽器。
//
// 因此 apply() 是刻意的空殼：組態級生命週期錨點，不做任何行為。
// 鐵律：本檔不得引入任何 node 模組。

export const name = 'dsh-voice-companion'

/** No host services required: all behavior lives in the browser client. */
export const inject = []

/**
 * Empty-shell apply: composition-visible lifecycle anchor only.
 * 浮動圓球與語音堆疊由 web client 腳本建立；Node 進程側零副作用。
 */
export function apply(ctx) {}
