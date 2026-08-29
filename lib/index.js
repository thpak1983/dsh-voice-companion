// dsh-voice-companion — host half（宿主空殼）v0.5.0
//
// 小圓是主會話的語音化身：瀏覽器端（lib/client.js）把語音（Web Speech 聽寫，
// 或 Qwen3.5-Omni 即時語音對話的 handoff）經 inputActions.setDraft 注入主聊天
// 輸入框，並讀 session snapshot 自動朗讀主會話回覆（DOM observer 為後備）。
// Node 進程側零行為、零網絡、零存儲——realtime 的 WebSocket 轉發係另一支
// 獨立的本機工具 tools/relay.js，唔屬於本進程。
//
// 宿主半邊按外掛合約只需最小 ESM 形狀：
//   1. 讓 cordis.patch.yml 的 `- insert:` 行能掛載本包為啟用 Loader 行；
//   2. 讓 dsh.client(platform:web) 宣告把 lib/client.js 派發給瀏覽器。

export const name = 'dsh-voice-companion'

export const inject = []

export function apply(ctx) {}
