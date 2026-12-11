import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Clock3,
  Dices,
  Eye,
  Layers3,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  Trophy,
  UsersRound,
} from 'lucide-react';
import type {
  Card,
  CardPair,
  Competition,
  CompetitionCommand,
  GroupTiebreak,
  GroupTiebreakRound,
  OnlineRoundSummary,
} from '../../shared/competition';
import {
  canConfirmRanking as canConfirmRankingShared,
  groupTiebreakDealPlayers,
  isPreliminaryComplete,
  rankings,
  resolvedRankingOrder as resolvedRankingOrderShared,
} from '../../shared/competition';
import { PARTICIPANTS, type ParticipantId, type Session } from '../../shared/domain';
import type { OwnHand } from '../../shared/online-game';
import type { GameClient } from '../services/game-client';
import { CardBack, CardFace } from './OnlineMatch';
import { usePrefersReducedMotion } from './animation';
import { bucketRankLabels, groupRankRangeLabel, rankOffsetForScore } from './tiebreak-ranks';
import { useTwoStepConfirm } from './two-step-confirm';
import '../group-tiebreak.css';

/** Keep the render helpers named after the shared contract for readability. */
type GroupTiebreakView = GroupTiebreak;
type GroupTiebreakRoundView = GroupTiebreakRound;
type OnlineRoundView = OnlineRoundSummary;

type DraftChoice = 0 | 1;

export interface GroupTiebreakStageProps {
  competition: Competition;
  session: Session;
  client: GameClient;
  onCommand: (command: CompetitionCommand) => Promise<unknown>;
  busy?: boolean;
}

const START_COMMAND = 'start-group-tiebreak';
const RANK_VALUE: Record<string, number> = {
  A: 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  '10': 10,
  J: 11,
  Q: 12,
  K: 13,
};
const SUIT_VALUE: Record<string, number> = {
  clubs: 1,
  club: 1,
  c: 1,
  '♣': 1,
  梅花: 1,
  diamonds: 2,
  diamond: 2,
  d: 2,
  '♦': 2,
  方塊: 2,
  hearts: 3,
  heart: 3,
  h: 3,
  '♥': 3,
  紅心: 3,
  spades: 4,
  spade: 4,
  s: 4,
  '♠': 4,
  黑桃: 4,
};
const SUIT_LABEL: Record<string, string> = {
  clubs: '♣ 梅花',
  club: '♣ 梅花',
  c: '♣ 梅花',
  '♣': '♣ 梅花',
  梅花: '♣ 梅花',
  diamonds: '♦ 方塊',
  diamond: '♦ 方塊',
  d: '♦ 方塊',
  '♦': '♦ 方塊',
  方塊: '♦ 方塊',
  hearts: '♥ 紅心',
  heart: '♥ 紅心',
  h: '♥ 紅心',
  '♥': '♥ 紅心',
  紅心: '♥ 紅心',
  spades: '♠ 黑桃',
  spade: '♠ 黑桃',
  s: '♠ 黑桃',
  '♠': '♠ 黑桃',
  黑桃: '♠ 黑桃',
};

function asOnlineRound(competition: Competition): OnlineRoundView | null {
  return competition.onlineRound ?? null;
}

function participantName(id: ParticipantId): string {
  return PARTICIPANTS.find((participant) => participant.id === id)?.name ?? id;
}

function participantInitial(id: ParticipantId): string {
  return participantName(id).slice(0, 1);
}

function cardRankValue(card: Card | undefined): number {
  if (!card) return 0;
  if (typeof card.rank === 'number') return card.rank;
  return RANK_VALUE[String(card.rank).toUpperCase()] ?? 0;
}

function cardSuitValue(card: Card | undefined): number {
  return card
    ? (SUIT_VALUE[String(card.suit).toLowerCase()] ?? SUIT_VALUE[String(card.suit)] ?? 0)
    : 0;
}

function cardLabel(card: Card | undefined): string {
  if (!card) return '尚未公開';
  return `${SUIT_LABEL[String(card.suit)] ?? String(card.suit)} ${String(card.rank)}`;
}

function displayPair(pair: CardPair | undefined): string {
  return pair ? `${cardLabel(pair[0])}／${cardLabel(pair[1])}` : '尚未公開';
}

function groupEntries(competition: Competition): { score: number; players: ParticipantId[] }[] {
  // Tiebreak groups form only after all four preliminary groups finish;
  // equal scores (including unplayed placeholders) before that are not ties.
  if (!isPreliminaryComplete(competition)) return [];
  const scoreMap = new Map<number, ParticipantId[]>();
  const entries = rankings(competition);
  for (const entry of entries) {
    const players = scoreMap.get(entry.score) ?? [];
    players.push(entry.participantId);
    scoreMap.set(entry.score, players);
  }
  return [...scoreMap.entries()]
    .filter(([, players]) => players.length > 1)
    .sort((left, right) => right[0] - left[0])
    .map(([score, players]) => ({ score, players }));
}

function tiebreakRankOffset(competition: Competition, score: number): number {
  return rankOffsetForScore(
    rankings(competition).map((entry) => entry.score),
    score,
  );
}

/** Global rank where a contiguous segment of this group starts. */
function segmentRankStart(
  competition: Competition,
  tiebreak: GroupTiebreakView,
  players: ParticipantId[],
): number {
  const flat = normalizedBuckets(tiebreak).flat();
  const indexes = players.map((id) => flat.indexOf(id)).filter((index) => index >= 0);
  const start = indexes.length ? Math.min(...indexes) : 0;
  return tiebreakRankOffset(competition, tiebreak.score) + start + 1;
}

function allGroupTiebreaks(competition: Competition): GroupTiebreakView[] {
  const source = competition.groupTiebreaks;
  if (!source) return [];
  return Object.values(source)
    .filter((item) => item && typeof item.id === 'string')
    .sort((left, right) => left.score - right.score);
}

function tiebreakForScore(competition: Competition, score: number): GroupTiebreakView | null {
  return allGroupTiebreaks(competition).find((item) => item.score === score) ?? null;
}

function legacyPairResolved(competition: Competition, players: ParticipantId[]): boolean {
  if (players.length !== 2) return false;
  return Object.values(competition.matches).some(
    (match) =>
      match.type === 'tiebreak' &&
      match.status === 'COMPLETED' &&
      !!match.winner &&
      match.players.includes(players[0]) &&
      match.players.includes(players[1]),
  );
}

function activeTiebreak(competition: Competition): GroupTiebreakView | null {
  if (competition.activeTiebreakId && competition.groupTiebreaks?.[competition.activeTiebreakId]) {
    return competition.groupTiebreaks[competition.activeTiebreakId];
  }
  return allGroupTiebreaks(competition).find((item) => item.status === 'ACTIVE') ?? null;
}

function normalizedPlayers(tiebreak: GroupTiebreakView | null): ParticipantId[] {
  if (!tiebreak) return [];
  return tiebreak.players.filter((id): id is ParticipantId =>
    PARTICIPANTS.some((item) => item.id === id),
  );
}

function normalizedBuckets(tiebreak: GroupTiebreakView): ParticipantId[][] {
  const players = normalizedPlayers(tiebreak);
  const buckets = Array.isArray(tiebreak.buckets)
    ? tiebreak.buckets
        .map((bucket) => bucket.filter((id): id is ParticipantId => players.includes(id)))
        .filter((bucket) => bucket.length)
    : [];
  const seen = new Set(buckets.flat());
  const missing = players.filter((id) => !seen.has(id));
  if (missing.length) buckets.push(missing);
  return buckets.length ? buckets : [players];
}

function currentBucket(tiebreak: GroupTiebreakView | null): ParticipantId[] {
  return tiebreak ? groupTiebreakDealPlayers(tiebreak) : [];
}

function allRounds(tiebreak: GroupTiebreakView | null): GroupTiebreakRoundView[] {
  if (!tiebreak || !tiebreak.rounds) return [];
  return Object.values(tiebreak.rounds)
    .filter((round) => round && typeof round.id === 'string')
    .sort((left, right) => left.roundNumber - right.roundNumber);
}

function onlineRoundFor(
  competition: Competition,
  tiebreak: GroupTiebreakView | null,
): OnlineRoundView | null {
  const round = asOnlineRound(competition);
  if (!round || !tiebreak) return null;
  if (round.matchId !== tiebreak.id) return null;
  return round;
}

function publicRoundFor(
  tiebreak: GroupTiebreakView | null,
  onlineRound: OnlineRoundView | null,
): GroupTiebreakRoundView | null {
  if (!tiebreak || !onlineRound || onlineRound.phase !== 'REVEALED') return null;
  const rounds = allRounds(tiebreak);
  return (
    rounds.find((round) => round.id === onlineRound.id) ??
    rounds.find((round) => round.roundNumber === onlineRound.roundNumber) ??
    null
  );
}

function roundCards(round: GroupTiebreakRoundView | null, id: ParticipantId): CardPair | undefined {
  const cards = round?.cards?.[id];
  if (!Array.isArray(cards) || cards.length < 2) return undefined;
  return [cards[0], cards[1]];
}

function pointValue(round: GroupTiebreakRoundView, id: ParticipantId): number {
  const persisted = round.pointValues?.[id];
  if (typeof persisted === 'number') return persisted;
  return cardRankValue(roundCards(round, id)?.[0]);
}

function suitValue(round: GroupTiebreakRoundView, id: ParticipantId): number {
  const persisted = round.suitValues?.[id];
  if (typeof persisted === 'number') return persisted;
  return cardSuitValue(roundCards(round, id)?.[1]);
}

function derivedBuckets(
  round: GroupTiebreakRoundView | null,
  players: ParticipantId[],
): ParticipantId[][] {
  if (!round) return [players];
  if (round.buckets.length) return round.buckets;
  const sorted = [...players].sort((left, right) => {
    const point = pointValue(round, right) - pointValue(round, left);
    return point || suitValue(round, right) - suitValue(round, left);
  });
  const result: ParticipantId[][] = [];
  for (const id of sorted) {
    const previous = result.at(-1)?.[0];
    if (
      previous &&
      pointValue(round, previous) === pointValue(round, id) &&
      suitValue(round, previous) === suitValue(round, id)
    ) {
      result.at(-1)?.push(id);
    } else {
      result.push([id]);
    }
  }
  return result;
}

function remainingCards(
  tiebreak: GroupTiebreakView | null,
  onlineRound: OnlineRoundView | null,
): number {
  if (typeof onlineRound?.deckRemaining === 'number') return onlineRound.deckRemaining;
  return Math.max(0, 52 - new Set(tiebreak?.usedCards ?? []).size);
}

function nextRoundNumber(tiebreak: GroupTiebreakView | null): number {
  if (!tiebreak) return 1;
  if (Number.isInteger(tiebreak.nextRound) && tiebreak.nextRound > 0) return tiebreak.nextRound;
  return (allRounds(tiebreak).at(-1)?.roundNumber ?? 0) + 1;
}

function stableDealRequestId(tiebreak: GroupTiebreakView, roundNumber: number): string {
  return `group-deal-${tiebreak.id.replace(/[^A-Za-z0-9_-]/g, '_')}-${roundNumber}`;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function useGroupDealClock(
  client: GameClient,
  round: OnlineRoundView | null,
  visibleAt: readonly number[],
) {
  const [now, setNow] = useState(() => client.serverNow());
  const visibleKey = visibleAt.join(',');
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    const sync = () => {
      if (!active) return;
      const current = client.serverNow();
      setNow(current);
      const future = [round?.dealtAt, round?.dealEndsAt, ...visibleAt]
        .filter(
          (time): time is number =>
            typeof time === 'number' && Number.isFinite(time) && time > current,
        )
        .sort((left, right) => left - right)[0];
      if (future !== undefined) timer = setTimeout(sync, Math.max(24, future - current + 8));
    };
    sync();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') sync();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [client, round?.dealEndsAt, round?.dealtAt, round?.id, visibleKey]);
  return now;
}

function faceVisible(hand: OwnHand | null, index: DraftChoice, now: number): boolean {
  return Boolean(hand && typeof hand.visibleAt[index] === 'number' && now >= hand.visibleAt[index]);
}

function playerIsReady(round: OnlineRoundView | null, id: ParticipantId): boolean {
  return Boolean(round?.ready?.[id]);
}

function PlayerName({ id, locked = false }: { id: ParticipantId; locked?: boolean }) {
  return (
    <span className="group-tiebreak-player-name">
      <span className="group-tiebreak-avatar" aria-hidden="true">
        {participantInitial(id)}
      </span>
      <span>
        <b>{participantName(id)}</b>
        {locked ? <small>順位已鎖定</small> : null}
      </span>
    </span>
  );
}

function PrivateCard({
  card,
  index,
  visible,
  selected,
  assigned,
  disabled,
  onSelect,
}: {
  card: Card;
  index: DraftChoice;
  visible: boolean;
  selected: boolean;
  assigned: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      className={`group-tiebreak-private-card${selected ? ' is-selected' : ''}`}
      data-group-point={index}
      aria-label={`${visible ? cardLabel(card) : '牌背'}，${index === 0 ? '第一張' : '第二張'}${selected ? '，已選為點數牌' : assigned ? '，花色牌' : ''}`}
      disabled={disabled}
      onClick={onSelect}
      type="button"
    >
      {visible ? (
        <CardFace card={card} label={cardLabel(card)} />
      ) : (
        <CardBack label="尚未公開的私人手牌" />
      )}
      <span className="group-tiebreak-private-card__tag">
        {selected ? '點數牌' : assigned ? '花色牌' : index === 0 ? '第一張' : '第二張'}
      </span>
    </button>
  );
}

function PublicPair({ pair, id }: { pair: CardPair | undefined; id: ParticipantId }) {
  if (!pair) {
    return (
      <div
        className="group-tiebreak-card-pair group-tiebreak-card-pair--hidden"
        aria-label={`${participantName(id)}的牌尚未公開`}
      >
        <CardBack label={`${participantName(id)}的牌背`} />
        <CardBack label={`${participantName(id)}的牌背`} />
      </div>
    );
  }
  return (
    <div
      className="group-tiebreak-card-pair"
      aria-label={`${participantName(id)}的兩張牌：${displayPair(pair)}`}
    >
      <CardFace card={pair[0]} label={`${participantName(id)}的第一張牌：${cardLabel(pair[0])}`} />
      <CardFace card={pair[1]} label={`${participantName(id)}的第二張牌：${cardLabel(pair[1])}`} />
    </div>
  );
}

function GroupScoreCard({
  competition,
  score,
  players,
  tiebreak,
  legacyResolved,
  active,
  host,
  busy,
  canStart,
  onStart,
}: {
  competition: Competition;
  score: number;
  players: ParticipantId[];
  tiebreak: GroupTiebreakView | null;
  legacyResolved: boolean;
  active: boolean;
  host: boolean;
  busy: boolean;
  canStart: boolean;
  onStart: () => void;
}) {
  const resolved = legacyResolved || tiebreak?.status === 'COMPLETED';
  const status = resolved ? '已完成' : !tiebreak ? '待開始' : active ? '進行中' : '等待中';
  return (
    <article
      className={`group-tiebreak-score-card${active ? ' is-active' : ''}`}
      data-group-score={score}
    >
      <div className="group-tiebreak-score-card__header">
        <div>
          <span className="group-tiebreak-score-card__eyebrow">初賽同分群</span>
          <h4>
            {score} 分・{players.length} 人
          </h4>
          <p data-group-rank-range>
            {groupRankRangeLabel(tiebreakRankOffset(competition, score), players.length)}
          </p>
        </div>
        <span
          className={`group-tiebreak-status group-tiebreak-status--${status === '已完成' ? 'done' : status === '進行中' ? 'active' : 'waiting'}`}
        >
          {status}
        </span>
      </div>
      <div className="group-tiebreak-score-card__players">
        {players.map((id) => (
          <PlayerName id={id} key={id} />
        ))}
      </div>
      {resolved ? (
        <p className="group-tiebreak-score-card__note">
          <Check size={14} /> {legacyResolved ? '既有雙人加賽結果已保留' : '已完成全員同分排序'}
        </p>
      ) : active ? (
        <p className="group-tiebreak-score-card__note">
          <Dices size={14} /> 場上正在進行這一群
        </p>
      ) : host ? (
        <button
          className="button button--ghost group-tiebreak-start"
          data-group-start={score}
          disabled={!canStart || busy}
          onClick={onStart}
          type="button"
        >
          <UsersRound size={15} /> 開始 {players.length} 人同分加賽
        </button>
      ) : (
        <p className="group-tiebreak-score-card__note">
          <Clock3 size={14} /> 等待主持人開始這一群
        </p>
      )}
    </article>
  );
}

function BucketPreview({
  competition,
  tiebreak,
}: {
  competition: Competition;
  tiebreak: GroupTiebreakView;
}) {
  const buckets = normalizedBuckets(tiebreak);
  const offset = tiebreakRankOffset(competition, tiebreak.score);
  const labels = bucketRankLabels(
    offset,
    buckets.map((bucket) => bucket.length),
  );
  return (
    <section className="group-tiebreak-buckets" aria-label="同分加賽排名區段">
      <div className="group-tiebreak-subheading">
        <div>
          <h4>排名進度</h4>
          <p data-group-rank-range>
            {groupRankRangeLabel(offset, normalizedPlayers(tiebreak).length)}
            ；單人區段已鎖定，仍有多人者只會在下一輪一起再比。
          </p>
        </div>
        <Layers3 size={19} />
      </div>
      <div className="group-tiebreak-bucket-list">
        {buckets.map((bucket, index) => {
          const locked = bucket.length === 1;
          return (
            <div
              className={`group-tiebreak-bucket${locked ? ' is-locked' : ' is-tied'}`}
              key={`${index}-${bucket.join('-')}`}
            >
              <span className="group-tiebreak-bucket__rank" data-bucket-rank-label>
                {labels[index]}
              </span>
              <div className="group-tiebreak-bucket__names">
                {bucket.map((id) => (
                  <PlayerName id={id} key={id} locked={locked} />
                ))}
              </div>
              <span className="group-tiebreak-bucket__state">
                {locked ? (
                  <>
                    <LockKeyhole size={13} /> 已鎖定
                  </>
                ) : (
                  <>
                    <RefreshCw size={13} /> 仍同分・待重比
                  </>
                )}
              </span>
            </div>
          );
        })}
      </div>
      <p className="group-tiebreak-bucket-help">
        <Eye size={14} />{' '}
        {competition.status === 'TIEBREAK'
          ? '公開結果依點數，再依花色決定區段。'
          : '同分區段將保留在排名預覽中。'}
      </p>
    </section>
  );
}

function LiveRound({
  competition,
  tiebreak,
  round,
  session,
  client,
  busy,
  actionBusy,
  ownHand,
  choice,
  now,
  onChoice,
  onComplete,
}: {
  competition: Competition;
  tiebreak: GroupTiebreakView;
  round: OnlineRoundView;
  session: Session;
  client: GameClient;
  busy: boolean;
  actionBusy: boolean;
  ownHand: OwnHand | null;
  choice: DraftChoice | null;
  now: number;
  onChoice: (choice: DraftChoice) => void;
  onComplete: () => void;
}) {
  const players = round.players?.length ? round.players : currentBucket(tiebreak);
  const playerId = session.role === 'participant' ? session.participantId : undefined;
  const isOwner = Boolean(playerId && players.includes(playerId));
  const hand = ownHand && ownHand.roundId === round.id ? ownHand : null;
  const bothVisible = Boolean(hand && faceVisible(hand, 0, now) && faceVisible(hand, 1, now));
  const dealFinished = now >= round.dealEndsAt;
  const ready = playerId ? playerIsReady(round, playerId) : false;
  const canComplete = Boolean(
    isOwner &&
      hand &&
      bothVisible &&
      dealFinished &&
      choice !== null &&
      !ready &&
      !busy &&
      !actionBusy,
  );
  const otherReadyCount = players.filter((id) => playerIsReady(round, id)).length;
  // Irreversible submission guard: first press arms, second press submits;
  // changing the chosen point card (reset key) disarms again.
  const twoStep = useTwoStepConfirm(`${round.id}:${choice ?? 'none'}:${ready}`);
  const completeControl = isOwner ? (
    <div className="group-tiebreak-complete-row">
      <button
        className="button button--primary"
        data-group-complete
        data-group-complete-armed={twoStep.armed || undefined}
        disabled={!canComplete}
        onClick={() => {
          if (twoStep.press()) onComplete();
        }}
        type="button"
      >
        <Check size={15} />{' '}
        {ready
          ? '已完成選牌'
          : actionBusy
            ? '送出中…'
            : twoStep.armed
              ? '確定送出？送出後不能改'
              : '完成我的選牌（送出後不能改）'}
      </button>
      {!ready && !bothVisible ? <span>等待兩張牌公開後即可選牌。</span> : null}
      {!ready && bothVisible && choice === null ? <span>請先點選點數牌。</span> : null}
      {!ready && twoStep.armed ? <span>再按一次才會送出；改選點數牌會取消確認。</span> : null}
    </div>
  ) : null;
  return (
    <section className="group-tiebreak-live" aria-label={`同分加賽第 ${round.roundNumber} 回合`}>
      <div className="group-tiebreak-live__heading">
        <div>
          <p className="group-tiebreak-eyebrow">
            <Dices size={13} /> GROUP TIEBREAK・ROUND {round.roundNumber}
          </p>
          <h3>{players.length} 人同時比牌</h3>
          <p>每位玩家兩張私人手牌；全員完成前，其他人只會看到牌背。</p>
        </div>
        <span className="group-tiebreak-round-pill">
          {otherReadyCount}/{players.length} 已完成
        </span>
      </div>
      <div className="group-tiebreak-live-grid">
        {players.map((id) => {
          const owner = id === playerId;
          return (
            <article
              className={`group-tiebreak-player${owner ? ' is-owner' : ''}`}
              data-group-player={id}
              key={id}
            >
              <div className="group-tiebreak-player__heading">
                <PlayerName id={id} />
                <span
                  className={`group-tiebreak-ready${playerIsReady(round, id) ? ' is-ready' : ''}`}
                >
                  {playerIsReady(round, id) ? (
                    <>
                      <Check size={13} /> 已完成
                    </>
                  ) : (
                    <>
                      <Clock3 size={13} /> 選牌中
                    </>
                  )}
                </span>
              </div>
              {owner && hand ? (
                <div className="group-tiebreak-private-cards">
                  {hand.cards.map((card, index) => (
                    <PrivateCard
                      card={card}
                      disabled={!bothVisible || ready || busy || actionBusy}
                      index={index as DraftChoice}
                      key={`${round.id}-${index}`}
                      onSelect={() => onChoice(index as DraftChoice)}
                      selected={choice === index}
                      assigned={choice !== null}
                      visible={faceVisible(hand, index as DraftChoice, now)}
                    />
                  ))}
                </div>
              ) : (
                <div
                  className="group-tiebreak-private-cards group-tiebreak-private-cards--observer"
                  aria-label={`${participantName(id)}的私人手牌`}
                >
                  <CardBack label={`${participantName(id)}的第一張私人牌背`} />
                  <CardBack label={`${participantName(id)}的第二張私人牌背`} />
                </div>
              )}
              {owner ? (
                <div className="group-tiebreak-choice-copy">
                  {ready
                    ? '已提交，等待全員完成。'
                    : choice === null
                      ? '請選一張作為點數牌，另一張自動作為花色牌。'
                      : `已選：${choice + 1} 號牌為點數牌。`}
                </div>
              ) : null}
              {owner ? completeControl : null}
            </article>
          );
        })}
      </div>
      {!isOwner ? (
        <p className="group-tiebreak-waiting-note">
          <Clock3 size={15} /> 只有本人能選擇自己的點數牌；等待全員完成後公開結果。
        </p>
      ) : null}
      <div className="group-tiebreak-deck-note">
        <Layers3 size={14} /> 本群牌堆剩餘 {round.deckRemaining} 張・本回合每人取兩張
      </div>
    </section>
  );
}

function PublicRound({
  round,
  players,
  highlightWinner = false,
  rankStart = 1,
}: {
  round: GroupTiebreakRoundView;
  players: ParticipantId[];
  highlightWinner?: boolean;
  /** Global rank this round's segment starts at (not always 1). */
  rankStart?: number;
}) {
  const buckets = derivedBuckets(round, players);
  const winnerId = highlightWinner && buckets[0]?.length === 1 ? buckets[0][0] : null;
  return (
    <article className="group-tiebreak-public-round" data-group-public-round={round.id}>
      <div className="group-tiebreak-public-round__heading">
        <div>
          <span className="group-tiebreak-history-round">R{round.roundNumber}</span>
          <h4>全員結果已公開</h4>
        </div>
        <span className="group-tiebreak-revealed-pill">
          <Eye size={14} /> 公開
        </span>
      </div>
      <div className="group-tiebreak-public-grid">
        {players.map((id) => (
          <div className={`group-tiebreak-public-player${id === winnerId ? ' is-round-winner' : ''}`} data-group-player={id} data-group-round-winner={id === winnerId ? id : undefined} key={id}>
            <PlayerName id={id} />
            {id === winnerId ? <span className="oc-winner-label"><Trophy size={13} aria-hidden="true" /> 本回合勝出</span> : null}
            <PublicPair id={id} pair={roundCards(round, id)} />
            <div className="group-tiebreak-public-values">
              <span>
                點數 <b>{pointValue(round, id)}</b>
              </span>
              <span>
                花色 <b>{SUIT_LABEL[String(roundCards(round, id)?.[1]?.suit)] ?? '—'}</b>
              </span>
            </div>
          </div>
        ))}
      </div>
      <div
        className="group-tiebreak-public-buckets"
        aria-label={`第 ${round.roundNumber} 回合排序`}
      >
        <span className="group-tiebreak-public-buckets__label">本回合比較結果</span>
        {buckets.map((bucket, index) => (
          <span
            className={`group-tiebreak-public-bucket${bucket.length > 1 ? ' is-tied' : ''}`}
            key={`${index}-${bucket.join('-')}`}
          >
            第 {rankStart + buckets.slice(0, index).reduce((sum, item) => sum + item.length, 0)}
            {bucket.length > 1
              ? `～${rankStart + buckets.slice(0, index + 1).reduce((sum, item) => sum + item.length, 0) - 1}`
              : ''}{' '}
            名・{bucket.map((id) => participantName(id)).join('、')}
            {bucket.length > 1 ? '（仍同分）' : ''}
          </span>
        ))}
      </div>
    </article>
  );
}

function History({
  competition,
  tiebreak,
  excludeId,
}: {
  competition: Competition;
  tiebreak: GroupTiebreakView;
  excludeId?: string;
}) {
  const rounds = allRounds(tiebreak).filter((round) => round.id !== excludeId);
  if (!rounds.length) return null;
  return (
    <section className="group-tiebreak-history" aria-label="同分加賽歷史回合">
      <div className="group-tiebreak-subheading">
        <div>
          <h4>已公開回合</h4>
          <p>已完成的比較與牌面為唯讀歷史，會保留在本群。</p>
        </div>
        <span className="group-tiebreak-history-count">{rounds.length} 回合</span>
      </div>
      <div className="group-tiebreak-history-list">
        {rounds.map((round) => (
          <PublicRound
            key={round.id}
            players={round.players?.length ? round.players : normalizedPlayers(tiebreak)}
            rankStart={segmentRankStart(
              competition,
              tiebreak,
              round.players?.length ? round.players : normalizedPlayers(tiebreak),
            )}
            round={round}
          />
        ))}
      </div>
    </section>
  );
}

function RankingPreview({
  competition,
  groups,
}: {
  competition: Competition;
  groups: { score: number; players: ParticipantId[] }[];
}) {
  const order = resolvedRankingOrderShared(competition);
  const scoreById = new Map(
    rankings(competition).map((entry) => [entry.participantId, entry.score]),
  );
  return (
    <section className="group-tiebreak-ranking-preview" aria-label="八人固定排名預覽">
      <div className="group-tiebreak-subheading">
        <div>
          <h4>八人固定排名預覽</h4>
          <p>排名由初賽積分與同分加賽結果產生；主持人不能手動調換已比出順序。</p>
        </div>
        <ShieldCheck size={19} />
      </div>
      <div className="group-tiebreak-ranking-list">
        {Array.from({ length: 8 }, (_, index) => {
          const id = order[index];
          const sourceScore = id ? scoreById.get(id) : undefined;
          return (
            <div
              className="group-tiebreak-ranking-row"
              data-group-ranking={index + 1}
              key={id ?? `empty-${index}`}
            >
              <span className="group-tiebreak-ranking-row__number">{index + 1}</span>
              {id ? (
                <PlayerName id={id} />
              ) : (
                <span className="group-tiebreak-ranking-empty">等待排名同步</span>
              )}
              <span className="group-tiebreak-ranking-row__score">
                {sourceScore === undefined ? '—' : `${sourceScore} 分`}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function GroupTiebreakStage({
  competition,
  session,
  client,
  onCommand,
  busy = false,
}: GroupTiebreakStageProps) {
  const isHost = session.role === 'host';
  const playerId = session.role === 'participant' ? session.participantId : undefined;
  const reducedMotion = usePrefersReducedMotion();
  const groups = useMemo(() => groupEntries(competition), [competition]);
  const active = activeTiebreak(competition);
  const latestCompleted =
    allGroupTiebreaks(competition)
      .filter((group) => group.status === 'COMPLETED')
      .sort(
        (a, b) => (allRounds(b).at(-1)?.revealedAt ?? 0) - (allRounds(a).at(-1)?.revealedAt ?? 0),
      )[0] ?? null;
  const viewed =
    active ??
    (competition.onlineRound?.matchId
      ? competition.groupTiebreaks?.[competition.onlineRound.matchId]
      : null) ??
    latestCompleted;
  const onlineRound = onlineRoundFor(competition, viewed);
  const publicRound =
    publicRoundFor(viewed, onlineRound) ??
    (!active && viewed ? (allRounds(viewed).at(-1) ?? null) : null);
  const livePlayers = onlineRound?.players?.length ? onlineRound.players : currentBucket(active);
  const isOwner = Boolean(playerId && livePlayers.includes(playerId));
  const currentRoundId = onlineRound?.id ?? null;
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState('');
  const [handError, setHandError] = useState('');
  const [handLoading, setHandLoading] = useState(false);
  const [ownHand, setOwnHand] = useState<OwnHand | null>(null);
  const [drafts, setDrafts] = useState<Record<string, DraftChoice>>({});
  const handRequest = useRef(0);
  const mounted = useRef(false);
  const currentRoundRef = useRef<OnlineRoundView | null>(onlineRound);
  const competitionRef = useRef(competition);
  currentRoundRef.current = onlineRound;
  competitionRef.current = competition;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      handRequest.current += 1;
    };
  }, []);

  const visibleAt = isOwner && ownHand?.roundId === currentRoundId ? ownHand.visibleAt : [];
  const now = useGroupDealClock(client, onlineRound, visibleAt);
  const choice = currentRoundId
    ? (drafts[currentRoundId] ?? (ownHand?.confirmed ? ownHand.pointIndex : null))
    : null;

  const run = useCallback(async (operation: () => Promise<unknown>, fallback: string) => {
    setActionBusy(true);
    setError('');
    try {
      await operation();
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause, fallback));
    } finally {
      if (mounted.current) setActionBusy(false);
    }
  }, []);

  const loadOwnHand = useCallback(async () => {
    if (!isOwner || !currentRoundId || currentRoundRef.current?.phase !== 'SELECTING') return;
    const expectedRoundId = currentRoundId;
    const requestId = ++handRequest.current;
    setHandLoading(true);
    setHandError('');
    try {
      const next = await client.getOwnHand(competitionRef.current.drawId);
      if (!mounted.current || requestId !== handRequest.current) return;
      const current = currentRoundRef.current;
      if (!current || current.id !== expectedRoundId || current.phase !== 'SELECTING') return;
      setOwnHand(next && next.roundId === expectedRoundId ? next : null);
      if (next && next.roundId === expectedRoundId && next.confirmed && next.pointIndex !== null) {
        setDrafts((previous) => ({
          ...previous,
          [expectedRoundId]: next.pointIndex as DraftChoice,
        }));
      }
    } catch (cause) {
      if (mounted.current && requestId === handRequest.current)
        setHandError(errorMessage(cause, '私人手牌暫時無法同步，請重新載入。'));
    } finally {
      if (mounted.current && requestId === handRequest.current) setHandLoading(false);
    }
  }, [client, currentRoundId, isOwner]);

  // Only a new round changes the hand lifecycle. The ready map is intentionally
  // absent from this dependency list so a peer completing cannot erase a draft.
  useEffect(() => {
    handRequest.current += 1;
    setHandError('');
    setHandLoading(false);
    if (!isOwner || !onlineRound || onlineRound.phase !== 'SELECTING') {
      setOwnHand(null);
      return;
    }
    setOwnHand(null);
    void loadOwnHand();
  }, [currentRoundId, isOwner, loadOwnHand, onlineRound?.phase]);

  useEffect(() => {
    if (!isOwner || !currentRoundId || onlineRound?.phase !== 'SELECTING') return undefined;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void loadOwnHand();
    };
    const onOnline = () => void loadOwnHand();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [currentRoundId, isOwner, loadOwnHand, onlineRound?.phase]);

  const startGroup = useCallback(
    (score: number) => {
      if (!isHost || busy || actionBusy) return;
      void run(
        () => onCommand({ type: START_COMMAND, score } as unknown as CompetitionCommand),
        '同分加賽尚未開始，請稍後再試。',
      );
    },
    [actionBusy, busy, isHost, onCommand, run],
  );

  const bucket = currentBucket(active);
  const remaining = remainingCards(viewed, onlineRound);
  const needed = Math.max(2, bucket.length * 2);
  const roundSelecting = onlineRound?.phase === 'SELECTING';
  const needsShuffle = Boolean(
    active && active.status === 'ACTIVE' && !roundSelecting && remaining < needed,
  );
  const canDeal = Boolean(
    isHost &&
      active &&
      active.status === 'ACTIVE' &&
      bucket.length > 1 &&
      !roundSelecting &&
      !needsShuffle &&
      !busy &&
      !actionBusy,
  );
  const canShuffle = Boolean(
    isHost &&
      active &&
      active.status === 'ACTIVE' &&
      bucket.length > 1 &&
      !roundSelecting &&
      needsShuffle &&
      !busy &&
      !actionBusy,
  );

  const dealNext = useCallback(() => {
    if (!active || !canDeal) return;
    void run(
      () => client.dealRound(competition, stableDealRequestId(active, nextRoundNumber(active))),
      '發牌未完成，請稍後重試。',
    );
  }, [active, canDeal, client, competition, run]);

  const shuffle = useCallback(() => {
    if (!active || !canShuffle) return;
    void run(
      () => client.competitionCommand(competition, { type: 'reshuffle', matchId: active.id }),
      '洗牌未完成，請稍後重試。',
    );
  }, [active, canShuffle, client, competition, run]);

  const choosePoint = useCallback(
    (nextChoice: DraftChoice) => {
      if (
        !currentRoundId ||
        !ownHand ||
        ownHand.roundId !== currentRoundId ||
        ownHand.confirmed ||
        now < ownHand.visibleAt[nextChoice]
      )
        return;
      setDrafts((previous) => ({ ...previous, [currentRoundId]: nextChoice }));
      setError('');
    },
    [currentRoundId, now, ownHand],
  );

  const complete = useCallback(() => {
    if (
      !active ||
      !onlineRound ||
      onlineRound.phase !== 'SELECTING' ||
      !isOwner ||
      !ownHand ||
      ownHand.roundId !== onlineRound.id ||
      choice === null ||
      now < onlineRound.dealEndsAt ||
      actionBusy ||
      busy
    )
      return;
    const roundId = onlineRound.id;
    void run(async () => {
      await client.completeHand(competition, roundId, choice);
      if (!mounted.current || currentRoundRef.current?.id !== roundId) return;
      setOwnHand((previous) =>
        previous ? { ...previous, confirmed: true, pointIndex: choice } : previous,
      );
      setDrafts((previous) => ({ ...previous, [roundId]: choice }));
    }, '完成選牌未成功，請再試一次。');
  }, [
    actionBusy,
    active,
    busy,
    choice,
    client,
    competition,
    isOwner,
    now,
    onlineRound,
    ownHand,
    run,
  ]);

  const revealFirst = Boolean(publicRound && onlineRound?.phase === 'REVEALED');
  const publicRoundRef = useRef<HTMLDivElement | null>(null);
  const publicRoundId = revealFirst ? publicRound?.id : null;
  useEffect(() => {
    if (!publicRoundId) return;
    if (!window.matchMedia('(max-width: 768px)').matches) return;
    publicRoundRef.current?.scrollIntoView({
      block: 'start',
      behavior: reducedMotion ? 'auto' : 'smooth',
    });
  }, [publicRoundId, reducedMotion]);

  const confirmRanking = useCallback(() => {
    if (!isHost || busy || actionBusy || !canConfirmRankingShared(competition)) return;
    const order = resolvedRankingOrderShared(competition);
    void run(
      () => onCommand({ type: 'confirm-ranking', order } as CompetitionCommand),
      '排名尚未完成，請先完成所有同分群。',
    );
  }, [actionBusy, busy, competition, isHost, onCommand, run]);

  const completedPreliminary =
    Object.values(competition.matches).filter(
      (match) => match.type === 'preliminary' && match.status === 'COMPLETED',
    ).length === 4;
  const showRankingPreview =
    completedPreliminary &&
    !active &&
    groups.every((group) => {
      const item = tiebreakForScore(competition, group.score);
      return item?.status === 'COMPLETED' || legacyPairResolved(competition, group.players);
    });
  const activeRoundMatches = Boolean(viewed && onlineRound);
  const title = groups.length ? '全員同分加賽' : '同分加賽';

  return (
    <section
      className={`group-tiebreak-stage${reducedMotion ? ' prefers-reduced-motion' : ''}${roundSelecting ? ' group-tiebreak-stage--selecting' : ''}`}
      data-group-tiebreak
      aria-label="全員同分加賽"
    >
      <header className="group-tiebreak-stage__heading">
        <div className="group-tiebreak-stage__title">
          <span className="group-tiebreak-stage__mark">
            <Trophy size={22} />
          </span>
          <div>
            <p className="group-tiebreak-eyebrow">
              <UsersRound size={13} /> GROUP TIEBREAK・ALL TIED PLAYERS
            </p>
            <h2>{title}</h2>
            <p>依初賽分數整群進場；每人兩張私人手牌，全員完成才公開牌面與排序。</p>
          </div>
        </div>
        <span className="group-tiebreak-stage__rule">先比點數牌點數（A=1～K=13）；同點比花色牌的花色 ♠＞♥＞♦＞♣</span>
      </header>

      {error || handError ? (
        <div className="group-tiebreak-error" role="alert">
          <AlertTriangle size={16} /> <span>{error || handError}</span>
          {handError && isOwner ? (
            <button
              type="button"
              className="button button--ghost"
              disabled={handLoading}
              onClick={() => void loadOwnHand()}
            >
              {handLoading ? '載入中…' : '重新載入手牌'}
            </button>
          ) : null}
        </div>
      ) : null}

      <details className="group-tiebreak-score-groups" open={!active}>
        <summary className="group-tiebreak-subheading">
          <div>
            <h3>初賽同分群</h3>
            <p>同分者會一起進場，每人兩張牌。</p>
          </div>
          <ChevronDown size={18} aria-hidden="true" />
        </summary>
        {groups.length ? (
          <div className="group-tiebreak-score-grid">
            {groups.map((group) => {
              const item = tiebreakForScore(competition, group.score);
              const legacyResolved = legacyPairResolved(competition, group.players);
              return (
                <GroupScoreCard
                  active={active?.score === group.score}
                  busy={busy || actionBusy}
                  canStart={Boolean(
                    isHost && !active && competition.status === 'TIEBREAK' && !legacyResolved,
                  )}
                  competition={competition}
                  key={group.score}
                  legacyResolved={legacyResolved}
                  onStart={() => startGroup(group.score)}
                  players={group.players}
                  score={group.score}
                  tiebreak={item}
                  host={isHost}
                />
              );
            })}
          </div>
        ) : (
          <p className="group-tiebreak-empty">
            <Clock3 size={15} /> 初賽尚未產生需要加賽的同分群。
          </p>
        )}
      </details>

      {viewed ? (
        <section className="group-tiebreak-active" aria-label={`目前 ${viewed.score} 分同分加賽`}>
          <div className="group-tiebreak-active__heading">
            <div>
              <p className="group-tiebreak-eyebrow">
                <Dices size={13} /> ACTIVE GROUP・{viewed.score} POINTS
              </p>
              <h3>
                {normalizedPlayers(viewed)
                  .map((id) => participantName(id))
                  .join('、')}
              </h3>
              <p data-group-rank-range>
                {groupRankRangeLabel(
                  tiebreakRankOffset(competition, viewed.score),
                  normalizedPlayers(viewed).length,
                )}
                。
                {viewed.status === 'COMPLETED'
                  ? '本群順位已確定，最後揭牌與歷史紀錄保留於下方。'
                  : `本群目前 ${remaining} 張牌；下一輪需 ${needed} 張。仍同分者會一起再比，已分出者的順位保留。`}
              </p>
            </div>
            <span
              className={`group-tiebreak-status group-tiebreak-status--${viewed.status === 'COMPLETED' ? 'done' : 'active'}`}
            >
              {viewed.status === 'COMPLETED' ? (
                <>
                  <Check size={14} /> 本群完成
                </>
              ) : (
                <>
                  <Dices size={14} /> 進行中
                </>
              )}
            </span>
          </div>

          <p className="group-tiebreak-rule-hint" data-tiebreak-rule-hint>
            先比點數牌；同點比花色牌的花色 ♠＞♥＞♦＞♣（點數牌花色、花色牌點數都不算）
          </p>
          {revealFirst ? <>          {publicRound ? (
            <div
              ref={publicRoundRef}
              data-group-reveal-first={revealFirst || undefined}
              className={revealFirst ? 'group-tiebreak-reveal-first' : undefined}
            >
              <PublicRound
                players={
                  publicRound.players?.length
                    ? publicRound.players
                    : livePlayers.length
                      ? livePlayers
                      : normalizedPlayers(viewed)
                }
                rankStart={segmentRankStart(
                  competition,
                  viewed,
                  publicRound.players?.length
                    ? publicRound.players
                    : livePlayers.length
                      ? livePlayers
                      : normalizedPlayers(viewed),
                )}
                round={publicRound}
                highlightWinner={!roundSelecting && (onlineRound?.phase === 'REVEALED' || viewed.status === 'COMPLETED')}
              />
            </div>
          ) : null}</> : null}
          {viewed.status === 'ACTIVE' && !roundSelecting ? (
            <div className="group-tiebreak-host-controls">
              <div>
                <h4>
                  {bucket.length > 1 ? `下一輪：${bucket.length} 人一起比` : '本群正在整理結果'}
                </h4>
                <p>
                  {needsShuffle
                    ? `剩餘 ${remaining} 張，不足本輪 ${needed} 張；請主持人先洗牌。`
                    : '主持人發牌後，所有仍同分者同時收到兩張牌。'}
                </p>
              </div>
              {isHost ? (
                <div className="group-tiebreak-host-controls__actions">
                  {needsShuffle ? (
                    <button
                      className="button button--ghost"
                      data-group-shuffle
                      disabled={!canShuffle}
                      onClick={shuffle}
                      type="button"
                    >
                      <RefreshCw size={15} /> 洗牌
                    </button>
                  ) : null}
                  <button
                    className="button button--primary"
                    data-group-deal
                    disabled={!canDeal}
                    onClick={dealNext}
                    type="button"
                  >
                    <Dices size={15} /> 發下一輪（{bucket.length} 人）
                  </button>
                </div>
              ) : (
                <span className="group-tiebreak-waiting-note">
                  <Clock3 size={15} /> 等待主持人發下一輪
                </span>
              )}
            </div>
          ) : null}
          {activeRoundMatches && onlineRound && onlineRound.phase === 'SELECTING' ? (
            <LiveRound
              actionBusy={actionBusy}
              busy={busy}
              choice={choice}
              client={client}
              competition={competition}
              now={now}
              onChoice={choosePoint}
              onComplete={complete}
              ownHand={ownHand}
              round={onlineRound}
              session={session}
              tiebreak={viewed}
            />
          ) : null}
          <BucketPreview competition={competition} tiebreak={viewed} />
          {!revealFirst ? <>          {publicRound ? (
            <div
              ref={publicRoundRef}
              data-group-reveal-first={revealFirst || undefined}
              className={revealFirst ? 'group-tiebreak-reveal-first' : undefined}
            >
              <PublicRound
                players={
                  publicRound.players?.length
                    ? publicRound.players
                    : livePlayers.length
                      ? livePlayers
                      : normalizedPlayers(viewed)
                }
                rankStart={segmentRankStart(
                  competition,
                  viewed,
                  publicRound.players?.length
                    ? publicRound.players
                    : livePlayers.length
                      ? livePlayers
                      : normalizedPlayers(viewed),
                )}
                round={publicRound}
                highlightWinner={!roundSelecting && (onlineRound?.phase === 'REVEALED' || viewed.status === 'COMPLETED')}
              />
            </div>
          ) : null}</> : null}
          <History competition={competition} tiebreak={viewed} excludeId={publicRound?.id} />
        </section>
      ) : null}

      {allGroupTiebreaks(competition)
        .filter((group) => group.status === 'COMPLETED' && group.id !== viewed?.id)
        .map((group) => (
          <details
            className="group-tiebreak-completed"
            data-group-history={group.id}
            key={group.id}
          >
            <summary>
              {group.score} 分群・{group.players.map(participantName).join('、')} 的已完成比牌
            </summary>
            <BucketPreview competition={competition} tiebreak={group} />
            <History competition={competition} tiebreak={group} />
          </details>
        ))}

      {showRankingPreview ? <RankingPreview competition={competition} groups={groups} /> : null}
      {showRankingPreview ? (
        <div className="group-tiebreak-confirm">
          <div>
            <ShieldCheck size={18} />
            <span>
              <b>所有同分群已完成</b>
              <small>名次依比牌結果排列，確認後進入黑馬挑戰。</small>
            </span>
          </div>
          {isHost ? (
            <button
              className="button button--primary"
              data-group-confirm-ranking
              disabled={busy || actionBusy || !canConfirmRankingShared(competition)}
              onClick={confirmRanking}
              type="button"
            >
              <Check size={15} /> {actionBusy ? '確認中…' : '確認固定排名'}
            </button>
          ) : (
            <span className="group-tiebreak-waiting-note">
              <Clock3 size={15} /> 等待主持人確認排名
            </span>
          )}
        </div>
      ) : null}
    </section>
  );
}

export function CompletedGroupTiebreaks({ competition }: { competition: Competition }) {
  const groups = allGroupTiebreaks(competition).filter((group) => group.status === 'COMPLETED');
  if (!groups.length) return null;
  return (
    <section className="group-tiebreak-stage" aria-label="已完成的同分比牌">
      <h3>同分比牌紀錄</h3>
      {groups.map((group) => (
        <details className="group-tiebreak-completed" data-group-history={group.id} key={group.id}>
          <summary>
            {group.score} 分群・{group.players.map(participantName).join('、')}
          </summary>
          <BucketPreview competition={competition} tiebreak={group} />
          <History competition={competition} tiebreak={group} />
        </details>
      ))}
    </section>
  );
}

export default GroupTiebreakStage;
