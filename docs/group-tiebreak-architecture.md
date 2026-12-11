# 同分全員比牌與前三名頒獎（2026-12-09）

使用者已確認新同分規則：四組初賽全部結束後，才依八人最終分數分群，所有同分者（2～8 人）一起參加，每人兩張私有手牌，自行指定點數牌／花色牌，全員完成才公開。先比較點數牌的點數 A=1～K=13，點數相同時再比較花色牌的花色 ♠＞♥＞♦＞♣（點數牌的花色與花色牌的點數都不算；例：雙方點數牌同為 10，花色牌黑桃勝方塊）。仍相同者才一起再比；其他順位鎖定。只解決初賽同分順位，不累積 21 分、不改初賽積分。保留所有既有歷史、已確認排名、已完成正式演練的結果。

## 共同資料契約

shared/competition.ts 增加安全正規化的公開欄位及型別：

```ts
interface GroupTiebreakRound {
 id:string; roundNumber:number; players:ParticipantId[];
 cards:Partial<Record<ParticipantId,CardPair>>;
 pointValues:Partial<Record<ParticipantId,number>>;
 suitValues:Partial<Record<ParticipantId,number>>;
 buckets:ParticipantId[][]; // 本輪玩家的比較結果，由高至低，同值同一 bucket
 revealedAt:number;
}
interface GroupTiebreak {
 id:string; score:number; players:ParticipantId[];
 buckets:ParticipantId[][]; // 原整個同分群的有序順位，長度 1 已鎖定，長度 >1 待比
 status:'ACTIVE'|'COMPLETED'; nextRound:number;
 rounds:Record<string,GroupTiebreakRound>;
 usedCards:string[]; shuffleNumber:number; shuffleEvents:ShuffleEvent[];
}
// Competition.groupTiebreaks?:Record<string,GroupTiebreak>
// Competition.activeTiebreakId?:string|null
// OnlineRoundSummary.players?:ParticipantId[] (舊雙人可不帶)
// CompetitionCommand 新增 {type:'start-group-tiebreak';score:number}
```

建立時只傳初賽 score，由後端找出這個分數的完整同分群，至少兩人；不能任意挑兩人排除第三人。id=`tiebreak-group:${score}`。初始 buckets=[players]。一次只進行一群；每次發牌給該群第一個仍多人同分的 bucket，所有人同時參與。全員完成時，按 pointValues 降冪、再 suitValues 降冪分桶，替換原 bucket，不動其他已確定區段。全部 bucket 單人後 COMPLETED 並清 activeTiebreakId；主持人可開始下一個同分群。

公開 round.cards 只在最後一人完成時才出現。未完成前仍只有 Competition.onlineRound 的時間、players、ready、deckRemaining。private OnlineRound.players?:ParticipantId[] 保存本輪實際玩家，含當輪 hands/choices，沿用單一私有 aggregate CAS。round.matchId 也可指 group id；Private decks map 同樣可用 group id。

一群使用一副 52 張牌，每輪從同副牌先各發第一張，再各發第二張。dealtAt=now+400，visibleAt[i]=dealtAt+i*450 / dealtAt+(n+i)*450，dealEndsAt=dealtAt+2*n*450。剩餘牌不足 2*n 時需主持人明確洗牌，保留 buckets、所有歷史與初賽積分。舊雙人初賽／黑馬的 4 張門檻不變。

## 既有 API／服務延伸

不新增 endpoint：host command 可 start-group-tiebreak；POST deal 的 matchId 可 group id，roundNumber 為 group.nextRound；hand / choose 沿用（依 token 只能拿本人）。GameClient.dealRound 在 activeTiebreakId 存在時選該 group，否則原 activeMatch。Demo 與正式沿用同引擎。

確認排名後端必須依新 group 完成的 buckets 順序，不允許主持人倒換。全部同分群完成才可確認。新增 export resolvedRankingOrder(competition):ParticipantId[] 產生初賽分數排序、同分處依 group.buckets 平鋪排序；export canConfirmRanking(competition):boolean 驗證是否已完成全部初賽、無活動場／group、必要同分結果齊備（可重用 assertRankingOrder）。既有已完成的雙人加賽與已鎖排名／AWARDS 保留；舊尚在打的雙人加賽可完成，但 online host 不再建立新的 create-tiebreak 雙人配對，新介面統一走全員。舊 shared pure reducer 的歷史 scoring 測試仍可保留。

## 前端契約

新增 GroupTiebreakStage.tsx + group-tiebreak.css，props {competition,session,client,onCommand:(command:CompetitionCommand)=>Promise<unknown>,busy?:boolean}。

依初賽分數分群，主持人從完整群選「開始 N 人同分加賽」，不可自己挑對手。場上姓名、完成狀態、比牌結果動態依本輪 players 產生；本人沿用兩牌用途分配及完成按鈕，旁人只看牌背。全員完成才公開該輪每人兩牌及先點數再花色的排序。顯示已鎖順位、仍同分須重比區段、剩餘牌數，主持人可發下一輪或明確洗牌。自己的草稿選擇不能因別人完成而重置；晚回應不能鎖住下一輪。可重整恢復。

完成全部同分群後產生固定八人預覽及「確認排名」，不提供手動改已比出順位的 dropdown。二人、三人、四人及更多人的卡片容器自動換行；手機無橫向溢出，完整姓名不截斷。Root 整合 CompetitionPanel。

## 前三名設計

排名出來後加入金銀銅 podium：第一名皇冠、金色光暈及最明顯 blink/sparkle；第二銀色中度、第三銅色輕度，效果依序遞減。姓名與排名保持高對比，手機排版完整呈現，不遮蔽四～九名、黑馬結果與獎項。支援 prefers-reduced-motion。Root 另整合 podium component，不更動 ranking 資料。

## 驗證與發布

所有改動只以本機／公開 Demo 及 FakeFirebase 測試；正式資料只唯讀查詢，禁止重置、重抽、發牌或更改現有 AWARDS。維持 Spark、Workers Free、GitHub Pages；保留 secrets。完成 unit、typecheck、build、2/3/4 人 UI/全員保密/部分同分續比/CAS/前三名效果後，部署 Worker、推送 Pages 並驗收。原未追蹤 docs/AI_HANDOFF_2026-12-09.txt 不動。

## 最新黑馬規則（2026-12-11 更新，取代單場結算）

黑馬抽 A～8 一次決定起始挑戰名次；牌移到中央緩慢翻開，黑馬按「確認」後被挑戰者才收到通知，主持人開始挑戰。贏了插入該名次、後面順延，且強制繼續挑戰上一名，不能見好就收，一路打到輸掉或打到第 1 名；中途輸掉停在已打到的名次。每場挑戰都是新的 21 點對決，每場結束雙方確認結果、主持人推進；全部結束才產生最終九人排名與獎項。第一場就失敗維持舊插入規則：挑戰第 R 名失敗排第 R+1 名，例挑戰第 4 名失敗排第 5，原 5～8 順延 6～9；挑戰第 8 名失敗仍為第 9。已保存的 FINALIZED／AWARDS 排名不在正規化或部署時重新計算。金銀銅頒獎台也支援黑馬排第 2／3 名，不顯示虛構初賽分數。狀態機細節見 [線上牌架構](online-card-architecture.md) 末節。
