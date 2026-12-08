# 活動維運

## 更新生日/PIN

憑證更新只由本機 Admin SDK 執行，前端不需要重新編譯。用 stdin 避免新值出現在 command line：

```bash
read -r -s -p 'Jacky 新 PIN：' CREDENTIAL; printf '\n'; printf '%s' "$CREDENTIAL" | npm run credentials:update -- --id jacky --credential-stdin; unset CREDENTIAL
read -r -s -p '主持人新憑證：' CREDENTIAL; printf '\n'; printf '%s' "$CREDENTIAL" | npm run credentials:update -- --uid host-main --credential-stdin; unset CREDENTIAL
```

參加者值必須是四位數字；主持人值必須是 `host` 加四位數字。更新只會改變後續登入使用的值；已簽發的 ID token 仍依 Firebase token 有效期運作，完成後可要求該使用者重新登入。

## 重設測試帳戶

只有在需要回到本機測試值時才執行：

```bash
npm run setup:firebase -- --reset-test-pins
```

此命令會把參加者設成 `1111`、主持人設成 `host1111`，不會重置活動輪次或刪除 RTDB 資料。

## 發布 Rules 與初始事件

```bash
npm run setup:firebase
```

此命令會讀取目前 repository 的 `firebase/database.rules.json` 並發布；只在 `events/annual-festival` 不存在時建立初始事件，已存在的活動不會被覆蓋。任何設定錯誤都會在寫入前停止。

## 正式流程

1. 9 位參加者選擇自己的名字並輸入 PIN；登入成功即完成報到。
2. 主持人登入主持台，等待報到進度到 9/9。
3. 主持人啟動分菜。Worker 在 RTDB conditional write 中提交一次隨機結果。
4. 14 秒動畫結束後，前端顯示同一份已提交的結果；重新整理不會重抽。

如果 Worker 回傳設定或 upstream 錯誤，先確認 `worker/.dev.vars`、Wrangler secrets、Firebase Spark 專案與 RTDB URL，再重試；不要用前端 demo 模式代替正式資料檢查。
