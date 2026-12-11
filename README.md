# 工程部尾牙｜決戰 21 點 × 黑馬逆襲

這是一個給 9 位參加者與 1 位主持人的年末尾牙活動系統，包含圓桌分組、開賽前玩法確認、線上發牌與選牌、即時計分、跨組積分排名、同分全員比牌、黑馬分段揭曉與強制連勝挑戰、九份固定獎項。正式模式使用 Firebase Authentication + Realtime Database、Cloudflare Workers Free API，以及 GitHub Pages 前端；示範模式只存在於目前瀏覽器的 localStorage，不會連到正式資料。手機（≤768px）在比賽進行中與頒獎儀式自動切換精簡模式：頂部只留精簡狀態列（組別・回合、雙方分數、牌堆剩餘、玩法入口；頒獎時顯示揭曉進度），手牌／發牌等操作區一屏可達、主要按鈕固定底部，頁首、橫幅、分頁與 HOST DESK 移到操作區之後（往下滑仍可看，頒獎時 HOST DESK 沉到最底部弱化顯示）；入席等待階段手機把報到／主持人啟動分菜控制提前到第一屏、玩法卡預設收合；桌機維持完整版面。

本專案刻意不使用 Firebase Cloud Functions、Cloud Run、Firestore、Cloud Storage 或其他付費服務。Firebase 必須維持 Spark；Cloudflare Worker 必須維持 Free。`scripts/validate-free.mjs` 只檢查 repository 內的設定，Firebase/Cloudflare 帳戶方案仍要在控制台確認。

競賽操作與資料鎖定請看 [競賽操作說明](docs/competition-v2.2.md)，開發資料契約請看 [線上牌架構](docs/online-card-architecture.md)。最新線上牌需求已取代原 v2.2 的實體牌輸入；[同分與頒獎更新](docs/group-tiebreak-architecture.md) 包含動態人數比牌與前三名設計；黑馬規則已更新為贏了強制繼續往上挑戰（見下文與競賽操作說明）。

## 需求

- Node.js 24.12 以上與 npm
- Firebase CLI（登入、查看專案及單獨發布 Database Rules；初始化腳本使用本機 Firebase Admin SDK）
- Wrangler 4 與 Cloudflare 帳戶
- GitHub repository 的 Pages 權限

## 一次設定 Firebase Spark

1. 在 Firebase Console 建立或選取專案，選擇 Spark，不要綁定 Cloud Billing。Analytics 可略過。
2. 建立 Web app，將 Web config 存成一個本機 JSON 檔，只保留 `apiKey`、`authDomain`、`databaseURL`、`projectId`、`appId`。
3. 建立 Realtime Database 的 default database，選擇 locked mode。
4. Authentication → Sign-in providers 啟用 Email/Password。
5. Authentication → Settings → Authorized domains 加入 `fit-developer.github.io`；本機開發的 `localhost` 通常已在清單中。
6. Project settings → Service accounts 下載一份服務帳戶 JSON 到本機；建議放在 repository 的 `secrets/service-account.json`（此目錄已被忽略），或在下方命令傳入其他本機路徑。不要把它放進 git。

在 repository 根目錄執行：

```bash
npm install
node scripts/setup-prepare.mjs \
  --web-config /path/to/firebase-web-config.json \
  --service-account /path/to/service-account.json
npm run setup:check
npm run free:check
npm run setup:firebase
```

`setup:prepare` 會建立權限為 600 的 `.env.local` 與 `worker/.dev.vars`，產生 32-byte `CREDENTIAL_PEPPER`，只讀取服務帳戶 JSON，不會複製或輸出私鑰；Worker 設定只記住本機檔案路徑，供 Admin SDK 使用。若設定檔已存在，工具會停止；只有確認要覆蓋時才使用 `--force`。同一個 pepper 必須一直保留，否則現有 Firebase Auth 密碼會全部失效。

`setup:firebase` 會建立固定 UID 的 9 個參加者帳戶與 `host-main` 帳戶、建立不存在的 `events/annual-festival` 初始資料，並發布 `firebase/database.rules.json`。重跑時既有帳戶與活動輪次會保留，不會靜默覆蓋 PIN、角色或分組。初始測試憑證是參加者 `1111`、主持人 `host1111`；正式活動前請用更新腳本改掉。

## 部署 Worker Free

先登入 Cloudflare：

```bash
npx wrangler login
```

確認 `worker/.dev.vars` 已有完整設定後執行：

```bash
npm run worker:deploy:free
```

部署腳本會先執行免費架構檢查，再用 `wrangler secret bulk --config worker/wrangler.jsonc` 從 stdin 上傳 secrets，最後使用 `--strict` 部署。任何 secret 都不會放在 CLI 參數或 log。要只做檢查：

```bash
npm run worker:deploy:free -- --dry-run
```

部署完成後，把 Worker URL 填回本機 `.env.local` 的 `VITE_API_BASE_URL`，再重新執行 `npm run setup:prepare`（或手動只更新這個公開欄位）。

更新既有部署時順序固定為先 Worker、後前端：新前端會呼叫 `/api/event/rules`、`/api/competition/horse-confirm`、`/api/competition/horse-outcome`、`/api/competition/horse-start`、`/api/competition/match-ack` 等新路由，若前端先上線，玩法確認、黑馬確認與結果確認會得到 404。Worker 先上線後、前端更新前，進行中的舊場次不受影響，但不要啟動新的分菜：新分菜會寫入玩法版本，舊前端沒有確認介面，將無法開賽。兩個部署應連續完成，中間不要開新場。

## GitHub Pages

Repository Settings → Secrets and variables → Actions → Variables 建立以下公開 repository variables：

```text
VITE_FIREBASE_API_KEY
VITE_FIREBASE_AUTH_DOMAIN
VITE_FIREBASE_DATABASE_URL
VITE_FIREBASE_PROJECT_ID
VITE_FIREBASE_APP_ID
VITE_API_BASE_URL
```

這些是 Firebase Web config 與 Worker URL，並非服務帳戶 secret。Pages 的 Build and deployment 選擇 **GitHub Actions**。`main` push 會先跑 test 與未設定環境的 preview build；只有 production deploy job 會要求上述 variables 全部存在，避免把未設定的頁面誤當成正式站。

正式網址是：

```text
https://fit-developer.github.io/annual_festival_card21/
```

前端 Vite base path 固定為 `/annual_festival_card21/`。本機則執行：

```bash
npm run dev
```

要看只在本機運作的示範場，在網址加 `?demo=1`。示範場不是 Firebase live mode，也不會驗證正式 PIN。

## 憑證與活動操作

參加者的生日/PIN 只經 Worker 送入 HMAC；Firebase Auth 儲存的是 opaque password 的雜湊，PIN 不寫入 RTDB、前端或 git。固定 UID 與角色對照由 Worker 驗證，主持人永遠是 `host-main`。

更新單一參加者生日，不需要修改前端：

```bash
read -r -s -p 'Jacky 新 PIN：' CREDENTIAL; printf '\n'; printf '%s' "$CREDENTIAL" | npm run credentials:update -- --id jacky --credential-stdin; unset CREDENTIAL
```

更新主持人憑證：

```bash
read -r -s -p '主持人新憑證：' CREDENTIAL; printf '\n'; printf '%s' "$CREDENTIAL" | npm run credentials:update -- --uid host-main --credential-stdin; unset CREDENTIAL
```

憑證更新會讓後續登入使用新值；已簽發的 ID token 仍依 Firebase token 有效期運作，必要時請讓使用者重新整理或重新登入。不要把新值貼到 issue、聊天或 shell history。`setup:firebase --reset-test-pins` 是明確的測試重設動作，會把 9 位參加者設為 `1111`、主持人設為 `host1111`。

正式流程是 9 位參加者登入並報到，主持人登入後才能啟動分菜。抽籤由 Worker 產生，使用 RTDB ETag conditional write 只提交一次；揭曉動畫持續 14 秒，結果與分組由 Realtime Database 即時同步。

分組揭曉後，9 位參加者各自的裝置會出現不可關閉的「遊戲玩法」說明，必須閱讀並確認；主持人畫面顯示確認進度（n/9），全員確認後才能按粉綠色「開始黑熊組初賽」，Worker 也會在開賽時強制檢查，未全員確認回 409。確認後可隨時從頁首「遊戲玩法」回看，不需要再次確認。此流程沒有主持人略過的入口；舊場次（分組時尚無玩法版本）不受影響，可直接繼續比賽。

開賽後主持人按「發牌」。出賽兩人在自己的裝置看到各自兩張牌，選一張作點數牌、另一張作花色牌並按「完成選擇（送出後不能改）」——完成送出是兩段式確認：第一次按下變成「確定送出？送出後不能改」，再按一次才真的送出（約 4 秒未確認或改選牌會自動回復；同分加賽完成選牌相同）；雙方完成後才公開四張及計分，回合勝出者以金色外框與「本回合勝出」標籤標示，平手則不標示。每場使用一副 52 張牌，牌不足四張時由主持人按「洗牌」，保留積分與回合繼續。

每場初賽與黑馬挑戰賽結束（任一方達到 21 分）後，畫面停留在最後一回合開牌畫面，不會自動跳開；約 1.8 秒後底部滑入確認列（非彈窗），兩位玩家各自按「知道結果了」，確認進度（n/2）即時同步到所有裝置。雙方都確認後主持人才能推進（開始下一組初賽／前往同分加賽／開始下一場黑馬挑戰／確認最終排名）；有人離線時主持人可用「未確認，仍要推進」強制推進。四組初賽全部比完之前不會進入同分加賽：已完成組別出現同分也先繼續初賽，四組完成且主持人推進後，才依八人最終分數把同分者組成同分群一起比對。

八人排名確認後進入黑馬分段揭曉：黑馬本人從八張牌背選一張，選中的牌自動移到中央並緩慢轉開（不用再按開牌；翻牌期間只有黑馬本人看得到牌面，其他裝置只看到遮蔽的正面，名次與對手不公開）；翻開後由黑馬本人按「確認」，被挑戰者才收到挑戰通知、結果才公布，最後由主持人按「開始挑戰賽」才進入對決。只能抽一次，主持人不能代抽、代確認或輸入名次；重新整理可恢復揭曉進度，黑馬中途斷線其他裝置仍會同步翻牌。抽牌卡正面以公司 Logo 為淡化浮水印背景，點數與花色在前景加白邊陰影保持清晰。黑馬贏了不能見好就收，必須繼續挑戰上一名（每場都是新的 21 點對決、雙方確認結果後主持人推進並通知下一位被挑戰者），直到輸掉或打到第 1 名；中途輸掉停在已打到的名次，第一場就輸則排被挑戰者下一名。連勝期間顯示的是暫定名次，不是最終排名；黑馬輸了或已是第 1 名，主持人推進才確認最終排名與獎項。

同分加賽先比點數牌的點數，點數相同時再比花色牌的花色（黑桃＞紅心＞方塊＞梅花；點數牌的花色與花色牌的點數都不算）。同分加賽的名次標示一律是全域名次：爭第 5～7 名的群組顯示 5／6／7，不會誤標第 1 名，標題也會寫「本群爭第 X～Y 名」；公開揭牌時牌面移到操作區最前面並自動捲動到揭牌處，下一輪發牌恢復選牌優先。主持人可在最新一場對決的已公開回合按「更正此回合」：更正只能交換該回合已發出牌面的點數牌／花色牌用途（不能換牌），需填原因，送出後分數重算、可能改變勝負與後續流程，已結束比賽雙方須重新確認結果；排名／黑馬／最終排名等下游流程開始後不能再更正上游。黑馬連勝中間態，下一位被挑戰者會看到黃色專屬通知「你被黑馬指名挑戰第 N 名」，其他人看到一般進度卡。最終排名確認後進入頒獎儀式：第 4～9 名先公布，前三名遮蔽，由主持人依第 3 名、第 2 名、第 1 名逐段揭曉並同步所有裝置，揭曉完成後才能確認頒獎結果；也可展開查看完整九名與獎項（僅本機展開，不影響他人）。已登入但活動狀態尚未同步時顯示「已登入為 X，同步中」，超過 10 秒提供重新訂閱／重新整理，不會退回登入頁。

正式模式的登入 session 以分頁為單位：同一瀏覽器的不同分頁可各自登入不同身分、互不搶奪，方便一台電腦十視窗演練；關閉分頁等於登出，誤關後需重新輸入 PIN。分頁身分若被其他登入換掉，畫面會明確要求重新登入，不會以錯誤身分送出操作。

## 本機工具

```bash
npm run setup:check                         # 只報告缺少哪些設定，不輸出值
npm run setup:check -- --strict             # 缺設定時以失敗結束
npm run free:check                          # 檢查沒有 Cloud Functions/付費綁定
npm run setup:firebase -- --dry-run         # 驗證本機 Admin 設定，不寫 Firebase
npm run setup:firebase                      # 建立帳戶、初始事件、發布 Rules
npm test
npm run build
```

## 安全邊界

- 不要把 `worker/.dev.vars`、`.env.local`、服務帳戶 JSON、pepper 或私鑰 commit。
- 不要把 Firebase Admin SDK 放進瀏覽器 bundle；只有本機 seed script 使用它。
- Worker 的 service-account key 同時用於 custom-token signing 與 RTDB OAuth，必須只放在 Wrangler secret，並在輪替時重新部署。
- RTDB client rules 禁止 client 寫入活動狀態；Worker 只暴露固定 API。登入 rate limit 儲存在 private RTDB path，避免用 Worker isolate memory 作為安全控制。
- 牌堆、未公開牌及選擇保存於 `private/onlineGames/{drawId}`；正式前端無法直接讀取。手牌 API 只回登入者自己的牌，主持人與旁觀者取得 `null`。公開競賽節點在雙方完成後才包含牌面。
- Demo 的私有資料仍存於同一瀏覽器，可由開發工具查看；正式模式由 Worker 與 RTDB 權限實施保密。Demo 多視窗使用各分頁身分，不能代表不同手機同步。
- 四位 PIN 仍然是低熵憑證；維持 per-IP + per-identity rate limit，並在正式活動前更換初始測試值。
