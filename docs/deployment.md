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

## 測試登入

目前九位參賽者均使用 `1111`，主持人使用 `host1111`。正式生日資料可用 [操作說明](operations.md) 的工具更新，前端流程不需變更。

## 更新與部署

`main` 分支推送後，GitHub Actions 會執行測試及正式建置，再部署 GitHub Pages。Worker 變更則執行 `npm run worker:deploy:free`；只更新程式、保留現有 secrets 時可使用 `npm run worker:deploy:free -- --skip-secrets`。

第一次在新 Cloudflare 帳號部署時，需先在 Workers & Pages 完成免費的 `workers.dev` 子網域設定。本專案的現有子網域已設定。

本機示範網址加上 `?demo=1`，資料僅保存在該瀏覽器，不會寫入正式 Firebase。正式網址不使用這個參數。
