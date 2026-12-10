# 活動維運

## 更新生日/PIN

憑證更新只由本機 Admin SDK 執行，前端不需要重新編譯。用 stdin 避免新值出現在 command line：

```bash
read -r -s -p 'Jacky 新 PIN：' CREDENTIAL; printf '\n'; printf '%s' "$CREDENTIAL" | npm run credentials:update -- --id jacky --credential-stdin; unset CREDENTIAL
read -r -s -p '主持人新憑證：' CREDENTIAL; printf '\n'; printf '%s' "$CREDENTIAL" | npm run credentials:update -- --uid host-main --credential-stdin; unset CREDENTIAL
```

參加者值必須是四位數字；主持人值必須是 `host` 加四位數字。更新只會改變後續登入使用的值；已簽發的 ID token 仍依 Firebase token 有效期運作，完成後可要求該使用者重新登入。

## 重設 Firebase 測試憑證

以下命令會修改真實 Firebase 帳戶，與 `?demo=1` 示範模式分開。僅在明確要把雲端帳戶改回初始測試值時執行：

```bash
npm run setup:firebase -- --reset-test-pins
```

此命令會覆寫參加者與主持人的正式登入憑證，將其改成 `1111`／`host1111`；不會重置活動輪次或刪除 RTDB 資料。日常維護示範模式不需要執行此命令，示範版的測試憑證由獨立的 Demo client 處理。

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

## 十台設備與比賽

正式活動使用不帶 `?demo=1` 的網址，狀態顯示「即時同步」。主持人一台、九位參賽者各一台，各自登入，活動與戰績保存於同一個 Firebase 活動。重新整理會恢復目前分組、手牌及已完成選擇，不重新抽牌。

Firebase Spark 的 Realtime Database 上限為 100 個同時連線，十台設備在此範圍內；可於控制台監看使用量。[官方連線限制](https://firebase.google.com/docs/database/usage/limits)

同一瀏覽器的正式分頁可能共享 Firebase 登入。若要在一台電腦分飾十個身分，使用 `?demo=1` 的各分頁身分，或使用隔離的瀏覽器使用者環境。Demo 僅保存本機瀏覽器資料，不會寫入正式 Firebase，也無法跨不同手機同步。

初賽結束後，所有同分者一起參加同分比牌，每人兩張，先比點數、再比花色，全員完成才公開。仍同值者再比，已分出的順位不動。兩人以上使用相同規則；主持人不能任意挑選部分同分者或修改已比出的順序。

重新整理或重新登入會接續目前這一場。要從頭開始，由主持人在圓桌控制台或比賽頁按「開啟全新一場」，確認後才切換。比賽進行中及頒獎後都能使用，不需要直接刪除資料庫紀錄。

開新場會增加場次，清空當前報到、分組及競賽連結；十台設備同步回到等待報到。登入身分與密碼保留，已登入的參賽者各按「報到入座」，九人到齊後重新分組，新的競賽從零分及全新牌組開始。上一場的公開戰績與私人牌局依原 drawId 保存，與新場隔離；舊場請求不能更新新場。確認視窗綁定當時的場次，重複點擊或其他主持視窗已開新場時不會再開一次。

黑馬本人線上抽 A～8 決定挑戰名次。挑戰第 R 名成功則排第 R，失敗則排第 R+1，其他人依插入位置順延。例挑戰第 4 名失敗，黑馬第 5，原 5～8 變成 6～9。已確認的歷史排名保留，新規則用於後續排名計算。
