# 已部署環境

本專案使用 GitHub Pages、Firebase Spark 與 Cloudflare Workers Free。

| 項目 | 網址／設定 |
| --- | --- |
| 正式網頁 | https://fit-developer.github.io/annual_festival_card21/ |
| 原始碼 | https://github.com/FIT-developer/annual_festival_card21 |
| Firebase 專案 | `fit-annual-festival-card21` |
| Firebase 控制台 | https://console.firebase.google.com/project/fit-annual-festival-card21/overview |
| 後端健康檢查 | https://annual-festival-card21-api.fit-festival-a905.workers.dev/api/health |
| Worker 名稱 | `annual-festival-card21-api` |
| 資料庫位置 | `asia-southeast1`（新加坡） |

設定日期：2026-12-08（Asia/Taipei）。已透過 Google Cloud Billing API 確認此 Firebase 專案未啟用計費。Cloudflare 使用沒有額外付費服務綁定的免費 Worker。

Firebase 私鑰、登入用 pepper 與本機設定都不進入 Git；Worker 使用加密 secrets。GitHub Actions 只保存網頁所需的公開 Firebase 設定與 API 網址。

## 驗證紀錄

- 正式 Firebase 登入與 custom token 身份檢查。
- 九位參賽者入座、重複報到不增加人數。
- 一般參賽者無法啟動分菜；九人到齊後主持人才可啟動。
- 四個同時送出的分菜請求取得同一個抽籤識別與同一份結果。
- 分配為四組各兩人與一位黑馬，主持人操作席不參與。
- 重新讀取維持原結果，揭曉階段會保存回 Firebase。
- 兩個隔離瀏覽器環境實測手機參賽者與 iPad 主持人即時同步、重新整理保存登入。
- 主持人確認重置後，所有裝置更新成等待報到；仍登入的參賽者可以重新入座。
- 手機與平板姓名牌使用完整文字及動態定位，保留固定座位與八個持續存在的菜盤。

驗證後已重置為等待報到，沒有保留測試分組。輪次識別會依測試與主持人重置持續遞增。

## 示範與正式登入

示範模式（`?demo=1`）維持參賽者 `1111`、主持人 `host1111`，僅用於本機演練。正式模式使用各自的 Firebase 登入憑證，由管理者另行提供與維護；正式密碼不記錄於 repository 或網頁。更新方式見 [操作說明](operations.md)，不需修改前端。

## 更新與部署

`main` 分支推送後，GitHub Actions 會執行測試及正式建置，再部署 GitHub Pages。Worker 變更則執行 `npm run worker:deploy:free`；只更新程式、保留現有 secrets 時可使用 `npm run worker:deploy:free -- --skip-secrets`。

第一次在新 Cloudflare 帳號部署時，需先在 Workers & Pages 完成免費的 `workers.dev` 子網域設定。本專案的現有子網域已設定。

本機示範網址加上 `?demo=1`，資料僅保存在該瀏覽器，不會寫入正式 Firebase。正式網址不使用這個參數。

## 2026-12-09：v2.2 接續競賽功能

新增實體牌電子計分、四組初賽、同分加賽、八人排名確認、一次黑馬挑戰、九人最終名次及九份固定獎項。操作與資料契約見 [競賽操作說明](competition-v2.2.md)。

- Firebase Rules 已發布，既有九位參賽者及主持人可讀競賽公開紀錄，前端直接寫入仍禁止。
- Worker 已發布至既有 API，版本 `369a67c2-08d5-4106-af77-fb078acc9cb2`；沿用原有 secrets。
- 本機 60 個單元測試、30 個 Chrome 瀏覽器案例、TypeScript、前端正式建置及 Worker 打包均通過。
- 正式雲端已驗證主持人登入、Firebase token 交換、已登入成員讀取競賽、未登入讀取被拒，以及競賽狀態 API。
- 現場輪次、報到及分組保留。新競賽由主持人透過畫面明確建立；這次發布未提交正式牌面、建立正式競賽或重置活動。

前兩獎金額維持 `null`。三人以上同分賽程由主持人安排，不套用固定淘汰賽；排名確認仍由後端檢查完整性與積分順序。

## 2026-12-09：線上撲克牌更新

最新操作取代上節的實體牌輸入：主持人線上發牌，兩位玩家在自己的裝置指定點數牌與花色牌，雙方完成後才公開計分。黑馬本人從八張牌背選一張決定挑戰名次。操作見 [競賽說明](competition-v2.2.md)，資料契約見 [線上牌架構](online-card-architecture.md)。

- Worker 版本：`ba4b8502-4b33-4d0d-bc30-a1af9f60623d`，沿用既有 secrets，未變更計費服務。
- 牌堆與未公開牌保存於 `private/onlineGames/{drawId}`。現有 Firebase Rules 已禁止 client 讀寫 private，不開放新的私人手牌資料庫讀取權限。
- 公開資料只含完成狀態與已揭曉回合，手牌 API 只回本人兩張，主持人及旁觀者取得 `null`。
- 牌不足四張時需主持人明確洗牌；保留積分、回合與歷史。每場新牌堆及黑馬八張牌皆用加密亂數洗牌。
- 81 個單元／整合案例、23 個不同的 Chrome 瀏覽器案例通過；包含十視窗真實 Demo 登入、發牌四步、兩人同時完成、重新整理鎖定、手機排版、黑馬至獎項、洗牌續打與既有圓桌動畫回歸。
- TypeScript、正式前端建置、Worker 嚴格打包及免費架構檢查通過。瀏覽器演練使用獨立 Demo，後端整合測試使用 Firebase 替身。
- 正式環境只登入與讀取；未透過驗證開賽、發牌、選牌、重抽或重置。部署保留現場資料。

前端由 `main` 的 GitHub Actions 發布。已開啟的分頁需要重新整理載入新程式；目前分組及戰績繼續沿用。


## 2026-12-09：同分全員比牌、黑馬順位與前三名

- 同分群依實際 2～8 人顯示，每人兩張私有手牌，全員完成才公開；先比點數、再比花色。仍同值的區段繼續比，其他順位鎖定，初賽積分保留。牌不足本輪人數的兩倍時由主持人洗牌。
- 黑馬挑戰第 R 名，勝利插入第 R 名；失敗插入第 R+1 名，後面的名次及獎項順延。既有已確認的歷史排名不重新計算。
- 最終前三名增加金、銀、銅頒獎台，冠軍皇冠及閃光最明顯，亞軍與季軍效果遞減。手機完整顯示姓名，支援減少動態效果。
- Worker 版本：`1a8aee46-5ae0-495e-9974-7aa643e5e9c2`。沿用既有 API、Firebase Rules 與 secrets，免費架構未增加服務綁定。
- 89 個單元／整合案例與 38 個 Chrome 瀏覽器案例通過，涵蓋二／三／四人操作、八人同時完成的 CAS、部分同分續比及重新載入、主持人洗牌、黑馬挑戰第 1／4／8 名失敗的位置與第四名失敗後第五名獎項、前三名視覺、十視窗與圓桌動畫回歸。
- TypeScript、前端正式建置、Worker 嚴格打包與免費架構檢查通過。瀏覽器遊戲測試使用隔離 Demo；正式環境僅登入與唯讀核對，部署前後活動資料摘要一致。

操作與資料設計見 [同分比牌及頒獎規格](group-tiebreak-architecture.md)。十台設備正式使用時各自登入同一個活動；Demo 的單機分頁同步與正式 Firebase 資料分開。

## 2026-12-10：首頁模式切換與主持人開新場

- 首頁可雙向切換正式／示範模式，保留原網址路徑與其他參數、登入及各模式資料。
- 主持控制台與比賽／結果頁提供「開啟全新一場」，比賽中及頒獎後都能使用。確認後增加場次，全部設備回到 0/9 等待報到；登入不變，參賽者按「報到入座」即可重新加入。
- 新場重新分組、建立全新牌組與零分競賽。舊公開戰績及私人牌局依 drawId 留存；報到、分菜與競賽操作核對場次，舊確認或舊場請求不會更新新場。
- 94 項單元／整合測試及 44 個不同的 Chrome 瀏覽器案例已驗證，包含十視窗頒獎後重開、比賽中重開、取消確認、第二主持視窗舊確認失效與手機排版；TypeScript、正式前端建置、Worker 嚴格打包及免費架構檢查通過。
- 發布只更新程式，保留既有 secrets、帳號與正式活動資料；不代替主持人按下開新場確認。
