# 正式場快速設定

這份清單只涵蓋正式 Firebase Spark、Cloudflare Workers Free、GitHub Pages；完整背景與操作說明在根目錄 [README.md](../README.md)。

## Firebase

1. 建立 Firebase 專案並保持 Spark，不要綁 Cloud Billing。
2. 建立 Web app，保存包含 `apiKey`、`authDomain`、`databaseURL`、`projectId`、`appId` 的 JSON。
3. 建立 default Realtime Database，選 locked mode。
4. Authentication 啟用 Email/Password。
5. Authorized domains 加入 `fit-developer.github.io`。
6. Service accounts 下載 JSON 到本機；建議放在 `secrets/service-account.json`（已被 git 忽略），也可傳入其他本機路徑。

## 本機 seed

```bash
node scripts/setup-prepare.mjs \
  --web-config /path/to/firebase-web-config.json \
  --service-account /path/to/service-account.json
npm run setup:check -- --strict
npm run setup:firebase
```

seed 會建立 9 位參加者與 1 位主持人的固定 UID，並只在活動節點不存在時建立初始事件。既有帳戶、角色、PIN 與活動輪次會保留。

`setup:prepare` 只在本機設定檔記住服務帳戶檔案路徑，不會複製 JSON；`.env.local` 與 `worker/.dev.vars` 都是 600 權限，並已被 git 忽略。

## Worker

```bash
npx wrangler login
npm run worker:deploy:free
```

部署後，把 Worker HTTPS URL 填入本機 `VITE_API_BASE_URL`，並在 GitHub repository variables 設定同一個值。

## GitHub Pages

在 Settings → Secrets and variables → Actions → Variables 建立：

```text
VITE_FIREBASE_API_KEY
VITE_FIREBASE_AUTH_DOMAIN
VITE_FIREBASE_DATABASE_URL
VITE_FIREBASE_PROJECT_ID
VITE_FIREBASE_APP_ID
VITE_API_BASE_URL
```

Pages 的 Build and deployment 選 GitHub Actions。`main` push 會執行 test、build 與 production deploy；production check 會拒絕缺少 Firebase 或 Worker 公開設定的部署。

## 確認

- 正式頁面：`https://fit-developer.github.io/annual_festival_card21/`
- 本機 preview：`npm run dev`
- 示範模式：在本機或正式頁網址加 `?demo=1`；它只使用 localStorage，不會寫入 Firebase。
- 初始測試憑證：參加者 `1111`、主持人 `host1111`。正式活動前用 `credentials:update` 更新生日/PIN，不需修改前端。
