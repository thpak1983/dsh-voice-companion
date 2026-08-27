// dsh-voice-companion — host half（宿主空殼）v0.2.0
//
// 小圓是主會話的語音化身：瀏覽器端（lib/client.js）把 Web Speech API 聽寫
// 結果經 inputActions.setDraft 注入主聊天輸入框，並用 MutationObserver
// 偵測主會話新回覆自動朗讀。Node 進程側零行為、零網絡、零存儲。
//
// 宿主半邊按外掛合約只需最小 ESM 形狀：
//   1. 讓 cordis.patch.yml 的 `- insert:` 行能掛載本包為啟用 Loader 行；
//   2. 讓 dsh.client(platform:web) 宣告把 lib/client.js 派發給瀏覽器。

export const name = 'dsh-voice-companion'

export const inject = []

export function apply(ctx) {}
