# 線上撲克牌接續規格（2026-12-09）

最新使用者需求取代 v2.2 的「實體牌輸入」：主持人發一副 52 張牌、依 A1→B1→A2→B2 順序各發兩張；玩家在自己裝置看自己的兩張，指定點數牌及花色牌，按完成。雙方完成才公開四張並自動計分。主持人、旁觀者與對手在公開前只能看牌背；牌背使用提供的公司 Logo。維持原計分／21 分門檻、初賽／同分／黑馬／獎項規則及免費架構。

同分全員比牌與前三名頒獎設計見 [後續規格](group-tiebreak-architecture.md)；黑馬規則已於 2026-12-11 更新為贏了強制繼續往上挑戰，見本文件末節，取代先前「贏插入該名次、失敗插入下一名即結算」的單場規則（第一場就失敗插入下一名仍保留）。

## 所有權與既有資料

保持既有九個 UID、draw.id、分菜 round、assignments、座位及動畫。禁止重抽、重置或修改目前正式活動來做測試。沿用已存在的比賽與公開回合紀錄。

## 共同資料契約

在 shared/competition.ts 定義並安全正規化（只選取列出的欄位）：

```ts
interface OnlineRoundSummary {
 id: string; matchId: string; roundNumber: number;
 phase: 'SELECTING' | 'REVEALED';
 dealtAt: number; dealEndsAt: number;
 ready: Partial<Record<ParticipantId, true>>;
 deckRemaining: number;
}
// Competition 增加 onlineRound?: OnlineRoundSummary | null。
// 線上手牌選擇與未使用牌不得出現在 Competition 中。
```

shared/online-game.ts 輸出：

```ts
interface OwnHand {
 roundId: string; matchId: string; roundNumber: number;
 cards: [Card,Card]; visibleAt: [number,number];
 dealEndsAt: number; confirmed: boolean; pointIndex: 0 | 1 | null;
}
interface OnlineGame {
 schemaVersion: 1;
 competition: Competition;
 decks: Record<string,{ cards:Card[]; shuffleNumber:number }>;
 round: null | {
  id:string; matchId:string; roundNumber:number;
  dealtAt:number; dealEndsAt:number;
  hands:Partial<Record<ParticipantId,[Card,Card]>>;
  choices:Partial<Record<ParticipantId,0|1>>;
 };
 // bounded replay ledgers; preserve across rounds
 dealRequests: Record<string,{matchId:string;roundNumber:number;roundId:string}>;
 dealtRounds: Record<string,string>;
}
createOnlineGame(competition:Competition):OnlineGame;
normalizeOnlineGame(raw:unknown):OnlineGame|null;
projectCompetition(state:OnlineGame):Competition;
dealRound(state:OnlineGame, args:{matchId:string;roundNumber:number;requestId:string}, now:number, randomBytes?:(n:number)=>Uint8Array):OnlineGame;
confirmChoice(state:OnlineGame, participantId:ParticipantId, roundId:string, pointIndex:0|1, now:number):OnlineGame;
applyHostCommand(state:OnlineGame, command:CompetitionCommand, now:number, randomBytes?:(n:number)=>Uint8Array):OnlineGame;
getOwnHand(state:OnlineGame, session:Session):OwnHand|null;
```

DEAL_LEAD_MS=400，DEAL_CARD_MS=450。dealtAt=now+400ms。第一張 A 於 dealtAt，B 於 +450ms；第二張 A +900ms，B +1350ms；dealEndsAt=dealtAt+1800ms。後端在 dealEndsAt 前拒絕完成。Owner API 可以傳自己的完整兩張及 visibleAt，畫面依共同時鐘依序顯示。所有其他人都收不到這兩張牌。

副牌使用加密亂數 Fisher–Yates 洗牌，不能 Math.random。一場牌堆只初始化一次；每回合移出四張，順序 A1/B1/A2/B2。未滿四張時停止發牌，由主持人明確按「洗牌」，洗回完整牌組並記錄既有 shuffleEvents。洗牌保留雙方積分及回合，延續同一場對決。新場使用新牌堆；重整不重新洗牌。初次接續已有手動回合時排除當副 usedCards。

同一回合不能重發；相同 requestId 重送或不同 requestId 指向同一已發回合都返回現況，不重新抽。既有回合之後的重送也不得重發。完成後選擇鎖定，同一 roundId+pointIndex 重送冪等，不同選擇拒絕；兩位完成同時發生由 CAS 合併。第二位完成時以實際手牌及選擇呼叫既有計分 reducer，僅提交一次。pointIndex=0 是有效選擇，不可用 truthiness 判斷。

公開 Competition.version 在發牌、第一位完成、第二位完成時遞增；updatedAt 同步。ready 不包含選到哪張牌。REVEALED 的牌面才存入 MatchRound 公開歷史。主動 host command 不得直接 submit-round 繞過發牌；correct-round 僅主持人、僅最新一場、且每位玩家的牌組必須與該回合已發出牌面完全相同（只能交換點數／花色用途），由 `applyHostCommand` 驗證後才進 reducer，私有回合的鎖定選擇同步更新，牌堆不受影響。頒獎揭曉以公開欄位 `awardRevealStep`（0=前三名遮蔽、1=揭第 3 名、2=揭第 2 名、3=揭第 1 名）與 host command `award-reveal` 同步，`finalize` 設 0、`awards` 要求 3；舊紀錄無此欄位視為 3。demo 沿用同一 command 路徑。新場 start-next/create-tiebreak/horse-draw 清除前一場 onlineRound；已有待完成手牌時不得切換／重洗。保留 legacy scoring pure functions 給內部計分與歷史驗證。

## Worker 與投影

正式權威狀態：private/onlineGames/{drawId}，包含比賽、牌堆、手牌、選擇，整份 ETag CAS；前端 Rules 仍禁止讀取 private。公開 competitions/{drawId} 只保存 projectCompetition 的結果。

所有舊 competition host command 也改走同一私人 aggregate CAS，避免兩個權威分叉。初次建立／遷移從既有公開 Competition 讀入，不變動分組或歷史。start API 仍先以原 event CAS 設 competitionId，保護普通 reset。

CAS 成功後以公開節點 ETag CAS 發布投影；僅較高 version 可覆蓋，避免較慢請求把更新倒退。失敗的發布由重試、status 讀取修復。可見前端每十秒補查一次，回到分頁與恢復連線也會補查，避免等待畫面永久停住。公開投影不能含 deck/hands/choices；任何回應都不能回整份 OnlineGame。

新增 API（均需 Firebase Bearer token）：

- POST /api/competition/deal：host only；body drawId、expectedRound、expectedVersion、matchId、roundNumber、requestId。
- GET /api/competition/hand?drawId=...：只回 token 本人 OwnHand；host／旁觀者 hand=null。
- POST /api/competition/choose：participant only；body drawId、expectedRound、roundId、pointIndex。participantId 只從 token 取得，不信任 body。獨立的兩人選擇不以全局 expectedVersion 阻擋，只驗證 roundId 和完成鎖定；CAS 競爭重試合併。

回應：deal/choose 為 competition + serverTime；hand 為 hand + serverTime。JSON 請求上限沿用 16KiB、公開 Competition 512KiB，私人 aggregate 上限 1MiB。一般 client 無法直接寫任何節點。

## GameClient

新增必填方法：

```ts
dealRound(competition:Competition, requestId:string):Promise<Competition>;
getOwnHand(drawId:string):Promise<OwnHand|null>;
completeHand(competition:Competition, roundId:string, pointIndex:0|1):Promise<Competition>;
```

live 使用上述 API 與既有公開 RTDB 監聽，維持 UID/generation 及版本防倒退。demo 使用同一純引擎，私人 aggregate 分開存 festival:demo:online:{drawId}:v1（本機模式可被開發工具檢查，正式模式的保密由 Worker 實現）；只把公開 projection 存到既有 festival:demo:competition:{drawId}:v1，BroadcastChannel 照常同步。demo 讀自己的手牌只使用本分頁 Session，不接受任意身分參數；維持 Web Locks 競爭保護。

## 前端

新增 OnlineMatch.tsx + online-cards.css，props {competition,session,client,onNext,busy?}。保留原比分、進度、回合／勝者、下一組流程，替換手動牌面輸入。主持人牌堆一疊背面牌、Logo、剩餘數與「發牌」；等待雙方完成時停用發牌。玩家只在自己出賽時抓自己的 OwnHand；兩張依 visibleAt 顯示牌面，可選其中一張放點數位，另一張自動進花色位，明確「完成」按鈕。完成後鎖定，顯示對手完成狀態。其他人看牌背；公開後使用 MatchRound 的四張牌、倍率、得分。所有其他人不得靠 DOM、隱藏 CSS 或 public snapshot 取得未公開牌。

公司 Logo 用 public/assets/company-logo.svg（依使用者提供參考製作），卡背以公司青色／灰色圖形放在奶白底；不可另造企業圖樣。原主要入口「決戰 21 點・積分與獎項」改粉綠底、深綠字，對比清楚。

只在發牌動作短暫更新動畫時鐘；空閒不持續更新整個 GameShell，支援重新載入、分頁切回與 reduced motion。手機點按即可完成兩張牌用途分配，不要求拖曳。

## 最新確認：黑馬挑戰名次也線上抽

使用者已確認：不再現場抽 A～8。黑馬本人在八張公司 Logo 牌背中選一張；主持人不能代選、不能填排名。私人 OnlineGame 增加 privateHorseDeck?:number[]（洗勻 1～8）及 horseDraw?:{requestId:string;cardIndex:number}。confirm-ranking 後建立一次；舊資料可於首次抽取時初始化。公開 HorseChallenge 增加 cardIndex?:number（0～7）；既有 rank/drawnAt/targetId 在抽取完成後公開。

新增純函式 drawHorseCard(state,participantId,cardIndex,requestId,now,randomBytes?)，以及 POST /api/competition/horse-card（participant token only、participantId 必須是 horseId；body drawId/expectedRound/cardIndex/requestId）。取固定私有八張牌的指定位置，內部呼叫原 horse-draw reducer。首次之後同一抽牌重試冪等，不允許換位置或重抽，即使後續對決已開始也不能重抽。host competitionCommand 的 horse-draw 改為拒絕。

GameClient 新增 drawHorseCard(competition,cardIndex,requestId):Promise<Competition>。Root 負責 OnlineHorseDraw.tsx；OnlineMatch 提供 CardBack/CardFace 共用 Logo 牌背。黑馬本人八張牌可點選，其他角色只能等待。（公布時機已由下節取代：抽牌後自動移至中央緩慢翻開，黑馬按「確認」後才公布名次與對手、通知被挑戰者，主持人才開始挑戰；贏了強制繼續往上打，見末節。）

## 2026-12-10 追加：玩法確認、黑馬分段揭曉、分頁 session

### 開賽前玩法確認

分菜提交時 Worker 一併寫入 `rulesVersion = GAME_RULES_VERSION`（`shared/domain.ts`，目前 `2026-12-11-v2`）並清空 `rulesRead`。分組揭曉後，未確認的參賽者看到不可關閉的 `GameRulesModal`（`src/components/GameRulesModal.tsx` + `src/game-rules.css`）；確認走 `POST /api/event/rules`（participant token only，body `expectedRound`/`rulesVersion`，版本不符回 400、揭曉前回 409、重複確認冪等），在 `rulesRead/{participantId}` 記錄 `readAt`。主持人畫面顯示 n/9 進度；`/api/competition/start` 在 `rulesVersion` 為目前版本且未全員確認時回 409，沒有主持人 override。無 `rulesVersion` 的舊場次不套用門檻。確認後頁首「遊戲玩法」提供唯讀回看，不寫入任何資料。demo client 同步實作同一門檻。玩法內容改版時必須提高 `GAME_RULES_VERSION`，前端與 Worker 共用同一常數。

### 黑馬分段揭曉（2026-12-11 改為自動翻牌＋黑馬確認）

取代上一節「公布後接著主持人為黑馬對決發牌」的即時揭曉：選牌、自動翻牌、黑馬確認、開打拆成四個階段。`POST /api/competition/horse-card` 記錄選牌並由伺服器排定同步翻牌時間軸（移到中央 `HORSE_PICK_DELAY_MS` 1000ms、緩慢翻面 `HORSE_REVEAL_DURATION_MS` 2400ms，皆定義於 `shared/online-game.ts`），不再需要開牌動作，所有裝置依同一 revealStartedAt/revealAt 翻牌，黑馬斷線也不影響；reduced-motion 顯示靜態正面。公開投影只含選中的牌背位置與時間軸，名次與對手留在私有 aggregate，黑馬本人經 `GET /api/competition/horse-outcome` 取得私有牌面（其他人取得 `null`）。翻牌完成後 `POST /api/competition/horse-confirm` 僅黑馬本人可呼叫且冪等，確認後公開投影才含 rank/targetId、被挑戰者才收到通知；`POST /api/competition/horse-start` 僅主持人可呼叫，確認前回 409。`POST /api/competition/horse-reveal` 保留為舊紀錄修復（無排程的 DRAWN 依原選牌時間補排程）。私有 `horsePresentation` 狀態機為 DRAWN→FLIPPING→REVEALED（待確認）→CONFIRMED，公開 `horseDrawState` 只投影階段與同步所需時間，CONFIRMED 前不含 rank/targetId；重新整理、status 修復與重送請求都依此狀態機恢復或冪等，舊格式紀錄（無 presentation、已揭曉未確認、已開打）可遷移接續。GameClient 提供 `confirmHorseChallenge(competition)`、`getHorseOutcome(drawId)`、`startHorseBattle(competition)`，demo 沿用同一純引擎函式。

### 正式模式分頁獨立 session

正式 client 改用具名 Firebase app 加 `browserSessionPersistence`，並以 sessionStorage 標記本分頁預期 UID：不同分頁可登入不同身分而不互相搶奪，關閉分頁即登出。每次讀寫前驗證目前 UID 與分頁標記一致，不一致明確報錯要求重新登入；寫入操作等伺服器確認的場次 round 後才送出，避免用到舊 round。demo 的分頁身分行為不變。

### 對決結束確認列與初賽／同分順序（2026-12-11）

初賽與黑馬挑戰賽完成後不再自動跳開開牌畫面。後端在第四組完成時先維持 `PRELIMINARY`（不再立即翻 `TIEBREAK`），主持人推進的 `start-next` 才切換階段；黑馬戰維持 `HORSE_BATTLE`，`finalize` 為推進動作：黑馬贏且未到第 1 名時 `finalize` 建立下一場挑戰（強制往上打、無自願停止），輸掉或已是第 1 名時才確認最終排名。確認狀態是後端權威狀態：`match.resultAck`（玩家 → 確認時間）與 `match.resultAdvancedAt` 存在公開投影，`POST /api/competition/match-ack` 僅本場玩家本人可呼叫（身分取自 token）、冪等，`shared/competition.ts` 的 `acknowledgeMatchResult`／`pendingResultMatch` 為單一事實來源，demo 沿用同一純函式。主持人 `start-next`／`finalize` 在 2/2 前回 `RESULT_ACK_REQUIRED`，附 `force: true` 可強制推進（有人離線時使用）；更正已完成結果會清空確認。前端 `OnlineMatch` 在開牌後約 1.8 秒（以伺服器 `completedAt` 計，重新整理不重等）滑入底部確認列而非彈窗，顯示勝者比分、雙方確認狀態與 n/2；只有本人有「知道結果了」按鈕，主持人推進按鈕 2/2 前停用並提供「未確認，仍要推進」，旁觀者唯讀。reduced-motion 取消滑入動畫但保留出現延遲。

同分順序：四組初賽全部完成前同分不成立。`rankings()` 僅在四組完成後標記 `tied`／`requiresTiebreak`（未出賽者不再以 0 分形成假同分），`tiedGroups()` 與前端 `groupEntries()` 同樣以四組完成為前提，`CompetitionPanel` 僅在四組完成且無待確認結果時渲染同分加賽畫面，後端 `start-group-tiebreak`／`confirm-ranking` 在此之前一律拒絕。四組完成後才依八人最終分數分組，同分 n 人一群同時比牌，仍同值者繼續比。舊紀錄（無 `resultAck`、已翻 `TIEBREAK` 或已進入後續階段）可正常讀取且不回頭等待確認；停在完成畫面的舊場次可補確認或由主持人強制推進。

### 回合勝出標示

公開回合的點數勝出者在比分卡與公開牌面（初賽、黑馬戰、同分比牌）以金色外框加「本回合勝出」標籤標示，資料來自既有公開 `pointWinner`，不新增私有資訊；平手不標示，下一回合發牌後清除。

## 2026-12-11 追加：黑馬強制連勝爬升與抽牌卡浮水印

黑馬贏了必須繼續挑戰上一名，直到輸掉或打到第 1 名，不能見好就收。狀態機仍是單一 `HORSE_BATTLE`，進度記錄在公開 `horseChallenge`：`battles[]`（每場名次／對手／matchId／結果）、`drawnRank`、`achievedRank`（暫定名次）、`nextRank`、`climbComplete`；`rank`／`targetId`／`matchId`／`result` 描述目前一場，舊前端與舊紀錄形狀不變。`shared/competition.ts` 的 `horseClimbState()` 為衍生進度的單一事實來源，`applyFinalize`（主持人推進，含 ack 門檻與 `force`）在連勝未結束時建立 `horse:<名次>` 新比賽並寫 `horse-climb` audit，下一位被挑戰者由公開狀態得知並在對決畫面看到指名通知；結束時以 `achievedRank` 插入最終排名（第一場就輸則插入被挑戰者下一名）。`applyHostCommand` 將爬升推進視為換場：丟棄舊公開回合並為新比賽建立獨立 52 張牌堆，demo 與 Worker 共用同一路徑，不新增 API 路由。無 `battles` 的舊單場紀錄以舊規則結算；RTDB 掉 null 後 `normalizeHorseChallenge` 由 `battles` 還原爬升欄位。前端推進按鈕依狀態顯示「開始挑戰第 N 名」或「確認最終排名」，連勝期間顯示暫定名次卡片並註明不是最終排名，沒有停止挑戰入口。

黑馬抽牌卡正面改以公司 Logo 為淡化浮水印（`opacity: 0.13`、置於前景之後），中央與角落點數／花色加白邊與陰影；翻牌過半後背面以 `visibility: hidden` 明確隱藏，避免部分瀏覽器 3D flattening 讓牌背 Logo 透出疊在正面上。翻牌動畫、時間軸與版面尺寸不變。
