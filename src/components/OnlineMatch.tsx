import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock3,
  Dices,
  Eye,
  Layers3,
  LockKeyhole,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trophy,
  UsersRound,
} from 'lucide-react';
import {
  horseClimbState,
  pendingResultMatch,
  resultAckCount,
  type Competition,
  type Card,
  type Match,
  type MatchRound,
  type OnlineRoundSummary,
} from '../../shared/competition';
import type { GroupId, ParticipantId, Session } from '../../shared/domain';
import { PARTICIPANTS } from '../../shared/domain';
import type { OwnHand } from '../../shared/online-game';
import type { GameClient } from '../services/game-client';
import { MascotSprite } from './TableScene';
import { usePrefersReducedMotion } from './animation';
import { useTwoStepConfirm } from './two-step-confirm';
import '../online-cards.css';

export interface OnlineMatchProps {
  competition: Competition;
  session: Session;
  client: GameClient;
  /** Host advance past a completed result; force skips acknowledgement. */
  onAdvance?: (force: boolean) => void;
  advanceLabel?: string;
  busy?: boolean;
  /** Host-only correction entry for a revealed round of the latest match. */
  onCorrectRound?: (matchId: string, roundNumber: number) => void;
}

/** Let the reveal and victory notice land before the confirm bar slides in. */
const RESULT_ACK_DELAY_MS = 1800;

type OnlineRound = OnlineRoundSummary;

const DEAL_STEPS = [
  { key: 'A1', offset: 0, label: 'A1', recipient: 0 as const, cardIndex: 0 as const },
  { key: 'B1', offset: 450, label: 'B1', recipient: 1 as const, cardIndex: 0 as const },
  { key: 'A2', offset: 900, label: 'A2', recipient: 0 as const, cardIndex: 1 as const },
  { key: 'B2', offset: 1350, label: 'B2', recipient: 1 as const, cardIndex: 1 as const },
] as const;

const GROUP_NAMES: Record<GroupId, string> = {
  bear: '黑熊組',
  carp: '鯉魚組',
  plum: '梅花組',
  bubble_tea: '珍奶組',
  dark_horse: '黑馬',
};

const SUIT_LABELS: Record<string, string> = {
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
const HORSE_RANK_LABELS = ['', 'A', '2', '3', '4', '5', '6', '7', '8'];

function participantName(id: ParticipantId | undefined) {
  return PARTICIPANTS.find((participant) => participant.id === id)?.name ?? id ?? '參賽者';
}

function groupName(group: GroupId | undefined) {
  return group ? GROUP_NAMES[group] : '牌局';
}

function cardName(card: Card | undefined) {
  if (!card) return '尚未公開';
  return `${SUIT_LABELS[String(card.suit)] ?? String(card.suit)} ${String(card.rank)}`;
}

function isRedSuit(suit: Card['suit']) {
  return ['diamonds', 'diamond', 'd', '♦', '方塊', 'hearts', 'heart', 'h', '♥', '紅心'].includes(
    String(suit),
  );
}

function horseRankLabel(rank: number) {
  return HORSE_RANK_LABELS[rank] ?? String(rank);
}

function stableDealRequestId(matchId: string, roundNumber: number) {
  return `online-deal-${matchId.replace(/[^A-Za-z0-9_-]/g, '_')}-${roundNumber}`;
}

function activeMatch(competition: Competition): Match | null {
  if (competition.activeMatchId) return competition.matches[competition.activeMatchId] ?? null;
  return (
    Object.values(competition.matches)
      .filter(
        (match) =>
          match.type === 'preliminary' || match.type === 'tiebreak' || match.type === 'horse',
      )
      .sort((left, right) => right.sequence - left.sequence)[0] ?? null
  );
}

function publicRounds(match: Match | null) {
  return match
    ? Object.values(match.rounds ?? {}).sort((left, right) => left.roundNumber - right.roundNumber)
    : [];
}

function remainingFromMatch(match: Match) {
  return Math.max(0, 52 - new Set(match.usedCards ?? []).size);
}

function roundForOnlineState(match: Match, onlineRound: OnlineRound | null): MatchRound | null {
  if (onlineRound) {
    const rounds = match.rounds ?? {};
    const exact = rounds[onlineRound.id];
    if (exact) return exact;
    const byNumber = Object.values(rounds).find(
      (round) => round.roundNumber === onlineRound.roundNumber,
    );
    if (byNumber) return byNumber;
    return null;
  }
  return publicRounds(match).at(-1) ?? null;
}

function matchTitle(match: Match) {
  if (match.type === 'horse') return '黑馬挑戰賽';
  if (match.type === 'tiebreak') return '同分加賽';
  return `${groupName(match.groupId)}初賽`;
}

function matchEyebrow(match: Match) {
  if (match.type === 'horse') return 'HORSE CHALLENGE・ONLINE CARDS';
  if (match.type === 'tiebreak') return 'TIEBREAK・ONLINE CARDS';
  return 'PRELIMINARY・ONLINE CARDS';
}

function useDealClock(
  client: GameClient,
  onlineRound: OnlineRound | null,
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
      if (!onlineRound || onlineRound.phase !== 'SELECTING') return;
      const upcoming = [
        onlineRound.dealtAt,
        onlineRound.dealEndsAt,
        ...DEAL_STEPS.map((step) => onlineRound.dealtAt + step.offset),
        ...visibleAt,
      ]
        .filter((time) => Number.isFinite(time) && time > current)
        .sort((left, right) => left - right)[0];
      if (upcoming !== undefined) {
        timer = setTimeout(sync, Math.max(12, upcoming - current + 8));
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') sync();
    };
    sync();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [
    client,
    onlineRound?.dealEndsAt,
    onlineRound?.dealtAt,
    onlineRound?.id,
    onlineRound?.phase,
    visibleKey,
  ]);

  return now;
}

function dealStepState(onlineRound: OnlineRound, now: number, step: (typeof DEAL_STEPS)[number]) {
  const elapsed = now - onlineRound.dealtAt;
  if (elapsed >= step.offset) return 'done';
  if (step.offset === 0) return 'waiting';
  if (elapsed >= step.offset - 450) return 'active';
  return 'waiting';
}

function handCardVisible(
  hand: OwnHand | null,
  cardIndex: 0 | 1,
  now: number,
  reducedMotion: boolean,
) {
  if (!hand) return false;
  const visibleAt = hand.visibleAt[cardIndex];
  // Reduced motion removes the movement, not the shared reveal times.
  return reducedMotion ? now >= visibleAt : now >= visibleAt;
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function logoSrc() {
  return `${import.meta.env.BASE_URL}assets/company-logo.svg`;
}

export function OnlineMatch({
  competition,
  session,
  client,
  onAdvance,
  advanceLabel = '開始下一組初賽',
  busy = false,
  onCorrectRound,
}: OnlineMatchProps) {
  const match = activeMatch(competition);
  const onlineRound = competition.onlineRound ?? null;
  const reducedMotion = usePrefersReducedMotion();
  const [actionBusy, setActionBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  const [handError, setHandError] = useState('');
  const [handLoading, setHandLoading] = useState(false);
  const [ownHand, setOwnHand] = useState<OwnHand | null>(null);
  const [choice, setChoice] = useState<0 | 1 | null>(null);
  const [submittedChoice, setSubmittedChoice] = useState<0 | 1 | null>(null);
  const [reshuffledDeck, setReshuffledDeck] = useState<{
    matchId: string;
    remaining: number;
  } | null>(null);
  const [ackBarVisible, setAckBarVisible] = useState(false);
  const [optimisticAck, setOptimisticAck] = useState(false);
  const handRequest = useRef(0);
  const currentRoundRef = useRef<OnlineRound | null>(onlineRound);
  const mountedRef = useRef(false);
  currentRoundRef.current = onlineRound;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      handRequest.current += 1;
    };
  }, []);

  const playerId = session.role === 'participant' ? session.participantId : undefined;
  const isOwner = Boolean(playerId && match?.players.includes(playerId));
  const ownPlayerIndex =
    playerId && match
      ? match.players[0] === playerId
        ? 0
        : match.players[1] === playerId
          ? 1
          : -1
      : -1;
  const isHost = session.role === 'host';
  const ownVisibleAt = isOwner && ownHand ? ownHand.visibleAt : [];
  const now = useDealClock(client, onlineRound, ownVisibleAt);
  const publicRound =
    match && (onlineRound?.phase === 'REVEALED' || match.status === 'COMPLETED')
      ? roundForOnlineState(match, onlineRound)
      : null;
  const history = publicRounds(match);
  const handForRound =
    ownHand && onlineRound && ownHand.roundId === onlineRound.id ? ownHand : null;
  const matchId = match?.id;
  const roundId = onlineRound?.id;
  const roundPhase = onlineRound?.phase;
  const submitted = Boolean(handForRound?.confirmed || submittedChoice !== null);
  const selectedPointIndex =
    handForRound?.confirmed && handForRound.pointIndex !== null
      ? handForRound.pointIndex
      : (submittedChoice ?? choice);
  const bothCardsVisible = Boolean(
    handForRound &&
      handCardVisible(handForRound, 0, now, reducedMotion) &&
      handCardVisible(handForRound, 1, now, reducedMotion),
  );
  const dealFinished = Boolean(onlineRound && now >= onlineRound.dealEndsAt);
  const selectedReady = selectedPointIndex === 0 || selectedPointIndex === 1;
  const matchDone = match?.status === 'COMPLETED';
  const deckRemaining =
    onlineRound?.deckRemaining ??
    (match && reshuffledDeck?.matchId === match.id
      ? reshuffledDeck.remaining
      : match
        ? remainingFromMatch(match)
        : undefined);
  const needsShuffle = deckRemaining !== undefined && deckRemaining < 4;
  const pendingRound = onlineRound?.phase === 'SELECTING';
  const canDeal = Boolean(
    isHost &&
      match &&
      match.status === 'ACTIVE' &&
      !pendingRound &&
      !needsShuffle &&
      !actionBusy &&
      !busy,
  );
  const canShuffle = Boolean(
    isHost &&
      match &&
      match.status === 'ACTIVE' &&
      needsShuffle &&
      !pendingRound &&
      !actionBusy &&
      !busy,
  );
  const pendingResult = pendingResultMatch(competition);
  const awaitingResultAck = Boolean(match && pendingResult?.id === match.id);
  const ackCount = match ? resultAckCount(match) : 0;
  const ownAcked = Boolean(
    optimisticAck || (playerId && typeof match?.resultAck?.[playerId] === 'number'),
  );
  const bothAcked = ackCount >= 2;
  const matchCompletedAt = match?.completedAt;

  useEffect(() => {
    setOptimisticAck(false);
    if (!awaitingResultAck || !match) {
      setAckBarVisible(false);
      return undefined;
    }
    // Delay from the server completion time, not from mount: a refresh or
    // late arrival after the delay shows the bar immediately, while the
    // reveal moment itself is never covered. Reduced motion only removes
    // the slide-in animation (CSS), not this pacing delay.
    const completedAt = matchCompletedAt;
    const remaining =
      typeof completedAt === 'number'
        ? completedAt + RESULT_ACK_DELAY_MS - client.serverNow()
        : 0;
    if (remaining <= 0) {
      setAckBarVisible(true);
      return undefined;
    }
    setAckBarVisible(false);
    const timer = window.setTimeout(() => setAckBarVisible(true), remaining);
    return () => window.clearTimeout(timer);
  }, [awaitingResultAck, client, matchCompletedAt, matchId]);

  const loadOwnHand = useCallback(async () => {
    if (!isOwner || !roundId || roundPhase !== 'SELECTING' || !matchId) return;
    const expectedRoundId = roundId;
    const request = ++handRequest.current;
    setHandLoading(true);
    setHandError('');
    try {
      const next = await client.getOwnHand(competition.drawId);
      if (!mountedRef.current || request !== handRequest.current) return;
      const current = currentRoundRef.current;
      if (!current || current.id !== expectedRoundId || current.phase !== 'SELECTING') return;
      setOwnHand(next && next.roundId === expectedRoundId ? next : null);
      if (next && next.roundId === expectedRoundId && next.confirmed && next.pointIndex !== null) {
        setSubmittedChoice(next.pointIndex);
        setChoice(next.pointIndex);
      }
    } catch (error) {
      if (mountedRef.current && request === handRequest.current)
        setHandError(errorMessage(error, '手牌暫時無法同步，請重新載入。'));
    } finally {
      if (mountedRef.current && request === handRequest.current) setHandLoading(false);
    }
  }, [client, competition.drawId, isOwner, matchId, roundId, roundPhase]);

  useEffect(() => {
    setLocalError('');
    setHandError('');
    setHandLoading(false);
    setOwnHand(null);
    setChoice(null);
    setSubmittedChoice(null);
    handRequest.current += 1;
    if (isOwner && roundPhase === 'SELECTING') void loadOwnHand();
  }, [isOwner, loadOwnHand, matchId, roundId, roundPhase]);

  useEffect(() => {
    if (!isOwner || !roundId || roundPhase !== 'SELECTING') return undefined;
    const refreshOnReturn = () => {
      if (document.visibilityState === 'visible') void loadOwnHand();
    };
    document.addEventListener('visibilitychange', refreshOnReturn);
    return () => document.removeEventListener('visibilitychange', refreshOnReturn);
  }, [isOwner, loadOwnHand, roundId, roundPhase]);

  const deal = useCallback(async () => {
    if (!match || !canDeal) return;
    const requestId = stableDealRequestId(match.id, match.nextRound);
    setActionBusy(true);
    setLocalError('');
    try {
      await client.dealRound(competition, requestId);
    } catch (error) {
      // The deterministic request id makes a retry idempotent at the Worker boundary.
      if (mountedRef.current) setLocalError(errorMessage(error, '發牌未完成，請稍後重試。'));
    } finally {
      if (mountedRef.current) setActionBusy(false);
    }
  }, [canDeal, client, competition, match]);

  const shuffle = useCallback(async () => {
    if (!match || !canShuffle) return;
    setActionBusy(true);
    setLocalError('');
    try {
      await client.competitionCommand(competition, { type: 'reshuffle', matchId: match.id });
      if (!mountedRef.current) return;
      setReshuffledDeck({ matchId: match.id, remaining: 52 });
    } catch (error) {
      if (mountedRef.current) setLocalError(errorMessage(error, '洗牌未完成，請稍後重試。'));
    } finally {
      if (mountedRef.current) setActionBusy(false);
    }
  }, [canShuffle, client, competition, match]);

  const complete = useCallback(async () => {
    if (
      !match ||
      !onlineRound ||
      onlineRound.phase !== 'SELECTING' ||
      !isOwner ||
      !handForRound ||
      submitted ||
      !dealFinished ||
      !bothCardsVisible ||
      !selectedReady ||
      busy ||
      actionBusy
    )
      return;
    const pointIndex = selectedPointIndex;
    if (pointIndex !== 0 && pointIndex !== 1) return;
    const expectedRoundId = onlineRound.id;
    setActionBusy(true);
    setLocalError('');
    try {
      await client.completeHand(competition, onlineRound.id, pointIndex);
      if (!mountedRef.current) return;
      const current = currentRoundRef.current;
      if (!current || current.id !== expectedRoundId || current.phase !== 'SELECTING') return;
      setSubmittedChoice(pointIndex);
      setOwnHand((previous) =>
        previous ? { ...previous, confirmed: true, pointIndex } : previous,
      );
    } catch (error) {
      if (mountedRef.current) setLocalError(errorMessage(error, '完成選擇未成功，請再試一次。'));
    } finally {
      if (mountedRef.current) setActionBusy(false);
    }
  }, [
    actionBusy,
    bothCardsVisible,
    busy,
    client,
    competition,
    dealFinished,
    handForRound,
    isOwner,
    match,
    onlineRound,
    selectedPointIndex,
    selectedReady,
    submitted,
  ]);

  const acknowledgeResult = useCallback(async () => {
    if (!match || !awaitingResultAck || !isOwner || ownAcked || busy || actionBusy) return;
    setActionBusy(true);
    setLocalError('');
    setOptimisticAck(true);
    try {
      await client.acknowledgeMatchResult(competition, match.id);
    } catch (error) {
      if (mountedRef.current) {
        setOptimisticAck(false);
        setLocalError(errorMessage(error, '確認結果未成功，請稍後重試。'));
      }
    } finally {
      if (mountedRef.current) setActionBusy(false);
    }
  }, [actionBusy, awaitingResultAck, busy, client, competition, isOwner, match, ownAcked]);

  const choosePoint = (index: 0 | 1) => {
    if (!handForRound || submitted || !handCardVisible(handForRound, index, now, reducedMotion))
      return;
    setChoice(index);
    setLocalError('');
  };

  if (!match) {
    return (
      <section className="oc-online-match" aria-label="線上牌局">
        <div className="oc-empty">
          <Dices size={28} aria-hidden="true" />
          <h2>等待下一場牌局</h2>
          <p>主持人開始對決後，這裡會同步發牌與計分。</p>
        </div>
      </section>
    );
  }

  const shownError = localError;
  const hasSelectingRound = onlineRound?.phase === 'SELECTING';
  const opponentId = playerId ? match.players.find((id) => id !== playerId) : undefined;
  const opponentReady = Boolean(opponentId && onlineRound?.ready?.[opponentId]);
  const roundDescription = matchDone
    ? '已達到 21 分，這場對決已結束。'
    : hasSelectingRound
      ? '兩位玩家各自看自己的手牌；請在自己的裝置選牌並按完成。'
      : onlineRound?.phase === 'REVEALED'
        ? '雙方已完成選擇，四張牌與本回合計分已公開。'
        : '主持人準備好後，依 A1 → B1 → A2 → B2 發牌。';

  return (
    <section
      className={`oc-online-match${reducedMotion ? ' oc-online-match--reduced-motion' : ''}${awaitingResultAck && ackBarVisible ? ' oc-online-match--ack-bar' : ''}`}
      data-online-match
      data-match-id={match.id}
      data-match-type={match.type}
      aria-label="線上牌局"
    >
      <header className="oc-heading">
        <div className="oc-heading__title">
          <div className="oc-heading__mark" aria-hidden="true">
            <Sparkles size={19} />
          </div>
          <div>
            <p className="oc-eyebrow">
              <UsersRound size={13} /> {matchEyebrow(match)}
            </p>
            <h2>{matchTitle(match)}</h2>
            <p>
              第 {onlineRound?.roundNumber ?? (matchDone ? match.currentRound : match.nextRound)}{' '}
              回合・{roundDescription}
            </p>
          </div>
        </div>
        <div className="oc-heading__meta">
          <span className={`oc-status oc-status--${match.status.toLowerCase()}`}>
            <span aria-hidden="true" />
            {matchDone
              ? '已完成'
              : hasSelectingRound
                ? '發牌與選擇中'
                : onlineRound?.phase === 'REVEALED'
                  ? '牌面已公開'
                  : '等待發牌'}
          </span>
          <span className="oc-round-badge">
            ROUND {onlineRound?.roundNumber ?? (matchDone ? match.currentRound : match.nextRound)}
          </span>
        </div>
      </header>

      {shownError ? <InlineError message={shownError} /> : null}

      <ScoreBoard competition={competition} match={match} winnerId={publicRound?.pointWinner === 0 || publicRound?.pointWinner === 1 ? match.players[publicRound.pointWinner] : null} />

      {match.type === 'horse' ? (
        <div className="oc-mode-banner oc-mode-banner--horse">
          <MascotSprite group="dark_horse" small />
          <span>
            <b>黑馬挑戰模式</b>・沿用同一套線上發牌與計分規則。
            {competition.horseChallenge?.battles ? (
              <small data-horse-climb-progress>
                {' '}
                贏了必須繼續往上挑戰，直到輸掉或打到第 1 名。
              </small>
            ) : null}
            {playerId &&
            competition.horseChallenge &&
            playerId === competition.horseChallenge.targetId &&
            match.status === 'ACTIVE' ? (
              <b data-horse-climb-notice role="alert">
                {' '}
                你被黑馬指名挑戰第 {competition.horseChallenge.rank} 名，請準備參戰！
              </b>
            ) : null}
          </span>
          {competition.horseChallenge ? (
            <HorseChallengeResult competition={competition} />
          ) : null}
        </div>
      ) : match.type === 'tiebreak' ? (
        <div className="oc-mode-banner oc-mode-banner--tiebreak">
          <ShieldCheck size={18} aria-hidden="true" />
          <span>
            <b>同分加賽</b>・本局只用來確認排名，規則與初賽相同。
          </span>
        </div>
      ) : null}

      <div className={`oc-main-grid${isHost ? ' oc-main-grid--host' : ''}`}>
        <div className="oc-play-area">
          {onlineRound?.phase === 'SELECTING' ? (
            <DealInProgress
              onlineRound={onlineRound}
              now={now}
              isOwner={isOwner}
              ownPlayerIndex={ownPlayerIndex}
              ownHand={handForRound}
              handLoading={handLoading}
              handError={handError}
              submitted={submitted}
              selectedPointIndex={selectedPointIndex}
              dealFinished={dealFinished}
              bothCardsVisible={bothCardsVisible}
              opponentReady={opponentReady}
              actionBusy={actionBusy}
              busy={busy}
              reducedMotion={reducedMotion}
              players={match.players}
              onChoose={choosePoint}
              onComplete={complete}
              onReload={() => void loadOwnHand()}
            />
          ) : onlineRound?.phase === 'REVEALED' || publicRound ? (
            publicRound ? (
              <>
                <PublicRound round={publicRound} players={match.players} match={match} />
                {isHost && onCorrectRound ? (
                  <div className="oc-correct-row">
                    <button
                      className="oc-button oc-button--ghost oc-button--small"
                      data-correct-round={publicRound.roundNumber}
                      disabled={busy || actionBusy}
                      onClick={() => onCorrectRound(match.id, publicRound.roundNumber)}
                      type="button"
                    >
                      更正此回合（主持人）
                    </button>
                  </div>
                ) : null}
              </>
            ) : (
              <div className="oc-sync-note" role="status">
                <Clock3 size={18} /> 公開牌面正在同步，請稍候。
              </div>
            )
          ) : (
            <WaitingForDeal isHost={isHost} />
          )}

          {history.length > 0 &&
          (!publicRound || history.some((round) => round.id !== publicRound?.id)) ? (
            <PublicHistory
              rounds={history}
              players={match.players}
              currentId={publicRound?.id}
              onCorrectRound={
                isHost && onCorrectRound
                  ? (roundNumber) => onCorrectRound(match.id, roundNumber)
                  : undefined
              }
              correctBusy={busy || actionBusy}
            />
          ) : null}

          {matchDone ? <CompletionNotice match={match} players={match.players} /> : null}

          {awaitingResultAck && ackBarVisible ? (
            <ResultAckBar
              competition={competition}
              match={match}
              ackCount={ackCount}
              bothAcked={bothAcked}
              isHost={isHost}
              isOwner={isOwner}
              ownAcked={ownAcked}
              advanceLabel={advanceLabel}
              busy={busy || actionBusy}
              onAcknowledge={() => void acknowledgeResult()}
              onAdvance={onAdvance}
            />
          ) : null}
        </div>

        <aside className="oc-deck-panel" aria-label="線上牌堆">
          <DeckDisplay
            deckRemaining={deckRemaining}
            canDeal={canDeal}
            canShuffle={canShuffle}
            completed={matchDone}
            isHost={isHost}
            actionBusy={actionBusy}
            needsShuffle={needsShuffle}
            onlineRound={onlineRound}
            onDeal={() => void deal()}
            onShuffle={() => void shuffle()}
          />
        </aside>
      </div>
    </section>
  );
}

function InlineError({ message }: { message: string }) {
  return (
    <div className="oc-error" role="alert">
      <AlertTriangle size={17} aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}

function WaitingForDeal({ isHost }: { isHost: boolean }) {
  return (
    <div className="oc-waiting" role="status">
      <div className="oc-waiting__icon">
        <Layers3 size={27} aria-hidden="true" />
      </div>
      <h3>{isHost ? '準備發牌' : '等待主持人發牌'}</h3>
      <p>
        {isHost
          ? '確認兩位玩家都在場後，按右側「發牌」。'
          : '主持人按下發牌後，牌面會依共同時間軸出現。'}
      </p>
    </div>
  );
}

function DeckDisplay({
  deckRemaining,
  canDeal,
  canShuffle,
  completed,
  isHost,
  actionBusy,
  needsShuffle,
  onlineRound,
  onDeal,
  onShuffle,
}: {
  deckRemaining: number | undefined;
  canDeal: boolean;
  canShuffle: boolean;
  completed: boolean;
  isHost: boolean;
  actionBusy: boolean;
  needsShuffle: boolean;
  onlineRound: OnlineRound | null;
  onDeal: () => void;
  onShuffle: () => void;
}) {
  const nextRound = onlineRound?.phase === 'REVEALED';
  const pendingRound = onlineRound?.phase === 'SELECTING';
  return (
    <div className="oc-deck-card">
      <div className="oc-subheading">
        <div>
          <p className="oc-eyebrow">
            <Dices size={13} /> PLAYING CARDS
          </p>
          <h3>線上牌堆</h3>
        </div>
        <span className="oc-readonly-chip">
          <ShieldCheck size={14} /> 本場牌組
        </span>
      </div>
      <div className="oc-deck-visual" aria-hidden="true">
        <div className="oc-card-back oc-card-back--stack oc-card-back--one">
          <img src={logoSrc()} alt="" />
        </div>
        <div className="oc-card-back oc-card-back--stack oc-card-back--two">
          <img src={logoSrc()} alt="" />
        </div>
        <div className="oc-card-back oc-card-back--stack oc-card-back--top">
          <img src={logoSrc()} alt="" />
        </div>
      </div>
      <div className="oc-deck-count">
        <strong>{deckRemaining ?? '—'}</strong>
        <span>張剩餘</span>
      </div>
      <p className="oc-deck-copy">
        {pendingRound
          ? '本回合發牌中，雙方完成後才會公開。'
          : needsShuffle
            ? '牌堆剩餘不足四張，需主持人明確洗牌後才能繼續。'
            : nextRound
              ? '上一回合已公開，可開始下一回合。'
              : '每回合由同一副牌取出四張。'}
      </p>
      {completed ? (
        <p className="oc-readonly-note">
          <Check size={14} /> 本場已完成，等待雙方確認結果
        </p>
      ) : isHost && needsShuffle && !pendingRound ? (
        <button
          className="oc-button oc-button--shuffle"
          data-oc-reshuffle
          data-reshuffle-deck
          disabled={!canShuffle}
          onClick={onShuffle}
          type="button"
        >
          <RefreshCw size={19} aria-hidden="true" />
          {actionBusy ? '洗牌中…' : '洗牌'}
        </button>
      ) : isHost ? (
        <button
          className="oc-button oc-button--deal"
          data-oc-deal
          data-deal-round
          disabled={!canDeal}
          onClick={onDeal}
          type="button"
        >
          <Layers3 size={20} aria-hidden="true" />
          {actionBusy ? '發牌中…' : nextRound ? '發下一回合' : '發牌'}
        </button>
      ) : (
        <p className="oc-readonly-note">
          <LockKeyhole size={14} />{' '}
          {needsShuffle && !pendingRound ? '等待主持人洗牌' : '僅主持人可以發牌'}
        </p>
      )}
      {onlineRound?.phase === 'SELECTING' ? (
        <p className="oc-readonly-note">
          <Clock3 size={14} /> 等待雙方完成選擇
        </p>
      ) : null}
    </div>
  );
}

function DealInProgress({
  onlineRound,
  now,
  isOwner,
  ownPlayerIndex,
  ownHand,
  handLoading,
  handError,
  submitted,
  selectedPointIndex,
  dealFinished,
  bothCardsVisible,
  opponentReady,
  actionBusy,
  busy,
  reducedMotion,
  players,
  onChoose,
  onComplete,
  onReload,
}: {
  onlineRound: OnlineRound;
  now: number;
  isOwner: boolean;
  ownPlayerIndex: number;
  ownHand: OwnHand | null;
  handLoading: boolean;
  handError: string;
  submitted: boolean;
  selectedPointIndex: 0 | 1 | null;
  dealFinished: boolean;
  bothCardsVisible: boolean;
  opponentReady: boolean;
  actionBusy: boolean;
  busy: boolean;
  reducedMotion: boolean;
  players: [ParticipantId, ParticipantId];
  onChoose: (index: 0 | 1) => void;
  onComplete: () => void;
  onReload: () => void;
}) {
  return (
    <section className="oc-deal-stage" aria-label="本回合發牌與選牌">
      <div className="oc-deal-stage__heading">
        <div>
          <p className="oc-eyebrow">
            <Clock3 size={13} /> DEAL ORDER
          </p>
          <h3>依序發牌・雙方各兩張</h3>
          <p>各發兩張後，選一張作點數牌、另一張作花色牌。</p>
        </div>
        <span className="oc-deal-countdown" role="status" aria-live="polite">
          {dealFinished
            ? '發牌完成'
            : `${Math.max(0, Math.ceil((onlineRound.dealEndsAt - now) / 1000))} 秒`}
        </span>
      </div>
      <div className="oc-deal-timeline" aria-label="A1 B1 A2 B2 發牌進度">
        {DEAL_STEPS.map((step) => {
          const state = dealStepState(onlineRound, now, step);
          const name = participantName(players[step.recipient]);
          return (
            <div
              className={`oc-deal-step oc-deal-step--${state}`}
              key={step.key}
              data-deal-step={step.key}
            >
              <span className="oc-deal-step__dot" aria-hidden="true">
                {state === 'done' ? <Check size={13} /> : step.label}
              </span>
              <b>{step.label}</b>
              <small>{name}</small>
            </div>
          );
        })}
      </div>
      {isOwner && ownHand ? (
        <OwnerHand
          ownHand={ownHand}
          now={now}
          ownPlayerIndex={ownPlayerIndex}
          submitted={submitted}
          selectedPointIndex={selectedPointIndex}
          dealFinished={dealFinished}
          bothCardsVisible={bothCardsVisible}
          opponentReady={opponentReady}
          handError={handError}
          onReload={onReload}
          actionBusy={actionBusy}
          busy={busy}
          reducedMotion={reducedMotion}
          onChoose={onChoose}
          onComplete={onComplete}
        />
      ) : isOwner ? (
        <div className="oc-hand-loading" role="status">
          <Clock3 size={19} /> {handLoading ? '正在安全載入你的手牌…' : '尚未取得你的手牌。'}
          {!handLoading ? (
            <button
              className="oc-button oc-button--ghost oc-button--small"
              onClick={onReload}
              type="button"
            >
              <RefreshCw size={15} /> 重新載入
            </button>
          ) : null}
          {handError ? (
            <span className="oc-hand-error" role="alert">
              {handError}
            </span>
          ) : null}
        </div>
      ) : (
        <ObserverHandState players={players} onlineRound={onlineRound} />
      )}
    </section>
  );
}

function OwnerHand({
  ownHand,
  now,
  ownPlayerIndex,
  submitted,
  selectedPointIndex,
  dealFinished,
  bothCardsVisible,
  opponentReady,
  handError,
  onReload,
  actionBusy,
  busy,
  reducedMotion,
  onChoose,
  onComplete,
}: {
  ownHand: OwnHand;
  now: number;
  ownPlayerIndex: number;
  submitted: boolean;
  selectedPointIndex: 0 | 1 | null;
  dealFinished: boolean;
  bothCardsVisible: boolean;
  opponentReady: boolean;
  handError: string;
  onReload: () => void;
  actionBusy: boolean;
  busy: boolean;
  reducedMotion: boolean;
  onChoose: (index: 0 | 1) => void;
  onComplete: () => void;
}) {
  const cardVisibility = [
    handCardVisible(ownHand, 0, now, reducedMotion),
    handCardVisible(ownHand, 1, now, reducedMotion),
  ] as [boolean, boolean];
  const completeDisabled =
    submitted ||
    !dealFinished ||
    !bothCardsVisible ||
    (selectedPointIndex !== 0 && selectedPointIndex !== 1) ||
    actionBusy ||
    busy;
  // Irreversible submission guard: first press arms, second press submits;
  // changing the chosen point card (reset key) disarms again.
  const twoStep = useTwoStepConfirm(
    `${ownHand.roundId}:${selectedPointIndex ?? 'none'}:${submitted}`,
  );
  return (
    <div className="oc-owner-hand" data-owner-hand data-player-index={ownPlayerIndex}>
      <div className="oc-owner-hand__header">
        <div>
          <p className="oc-eyebrow">
            <Eye size={13} /> YOUR PRIVATE HAND
          </p>
          <h3>你的兩張牌</h3>
          <p>選一張作為點數牌；另一張會自動成為花色牌。</p>
        </div>
        {submitted ? (
          <span className="oc-lock-chip">
            <Check size={14} /> 已完成・已鎖定
          </span>
        ) : null}
      </div>
      <div className="oc-hand-cards">
        {ownHand.cards.map((card, index) => {
          const cardIndex = index as 0 | 1;
          const visible = cardVisibility[cardIndex];
          const point = selectedPointIndex === cardIndex;
          const roleLabel = point
            ? '點數牌'
            : selectedPointIndex === null
              ? '尚未選用途'
              : '花色牌';
          return (
            <div
              className={`oc-hand-card${visible ? ' is-visible' : ''}${point ? ' is-point' : ''}${submitted ? ' is-locked' : ''}`}
              key={`${ownHand.roundId}-${index}`}
            >
              {visible ? (
                <CardFace
                  card={card}
                  className="oc-card-face--hand"
                  label={`${cardName(card)}・${roleLabel}`}
                  roleLabel={roleLabel}
                />
              ) : (
                <CardBack className="oc-card-back--hand" label={`第 ${index + 1} 張尚未發出`} />
              )}
              <button
                className={`oc-card-choice${point ? ' is-selected' : ''}`}
                aria-pressed={point}
                data-point-card={cardIndex}
                disabled={!visible || submitted}
                onClick={() => onChoose(cardIndex)}
                type="button"
              >
                {point ? <Check size={16} /> : null} {point ? '點數牌' : '選為點數牌'}
              </button>
            </div>
          );
        })}
      </div>
      <div className="oc-choice-summary" aria-live="polite">
        <span>
          {selectedPointIndex === 0 || selectedPointIndex === 1
            ? `第 ${selectedPointIndex + 1} 張：點數牌`
            : '尚未指定點數牌'}
        </span>
        <span>
          {selectedPointIndex === 0 || selectedPointIndex === 1
            ? `第 ${selectedPointIndex === 0 ? 2 : 1} 張：花色牌`
            : '另一張牌會自動成為花色牌'}
        </span>
      </div>
      {handError ? (
        <div className="oc-hand-reload" role="alert">
          <p className="oc-hand-error">{handError}</p>
          <button
            className="oc-button oc-button--ghost oc-button--small"
            onClick={onReload}
            type="button"
          >
            <RefreshCw size={15} /> 重新載入手牌
          </button>
        </div>
      ) : null}
      {!dealFinished && !submitted ? (
        <p className="oc-note">
          <Clock3 size={14} /> 發牌完成後才能按「完成」。
        </p>
      ) : null}
      {dealFinished && !bothCardsVisible && !submitted ? (
        <p className="oc-note">
          <Clock3 size={14} /> 等待第二張手牌發出。
        </p>
      ) : null}
      {submitted ? (
        <p className="oc-success">
          <Check size={16} />{' '}
          {opponentReady ? '對手也已完成，牌面正在公開。' : '已收到你的選擇，等待對手完成。'}{' '}
          選擇無法更改。
        </p>
      ) : (
        <>
          <button
            className="oc-button oc-button--primary oc-complete"
            data-complete-hand
            data-confirm-hand
            data-complete-armed={twoStep.armed || undefined}
            disabled={completeDisabled}
            onClick={() => {
              if (twoStep.press()) onComplete();
            }}
            type="button"
          >
            <Send size={17} />{' '}
            {actionBusy
              ? '送出中…'
              : twoStep.armed
                ? '確定送出？送出後不能改'
                : '完成選擇（送出後不能改）'}
          </button>
          {twoStep.armed ? (
            <p className="oc-note" role="status">
              再按一次才會送出；改選點數牌會取消確認。
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function ObserverHandState({
  players,
  onlineRound,
}: {
  players: [ParticipantId, ParticipantId];
  onlineRound: OnlineRound;
}) {
  const ready = players.map((id) => Boolean(onlineRound.ready?.[id]));
  return (
    <div className="oc-observer-hand" role="status">
      <div className="oc-observer-hand__icon">
        <LockKeyhole size={22} />
      </div>
      <div>
        <h3>牌面尚未公開</h3>
        <p>只有參賽者本人能在自己的裝置查看手牌；公開前其他人只會看到牌背。</p>
      </div>
      <div className="oc-observer-card-backs" aria-label="尚未公開的兩張牌">
        <CardBack className="oc-card-back--observer" label="未公開牌背一" />
        <CardBack className="oc-card-back--observer" label="未公開牌背二" />
      </div>
      <div className="oc-ready-list" aria-label="雙方完成狀態">
        {players.map((id, index) => (
          <span className={ready[index] ? 'is-ready' : ''} key={id}>
            <span aria-hidden="true" />
            {participantName(id)}・{ready[index] ? '已完成' : '等待中'}
          </span>
        ))}
      </div>
    </div>
  );
}

function HorseChallengeResult({ competition }: { competition: Competition }) {
  const challenge = competition.horseChallenge!;
  const climb = horseClimbState(competition);
  const targetName = participantName(challenge.targetId);
  const time = Number.isFinite(challenge.drawnAt)
    ? new Date(challenge.drawnAt).toLocaleTimeString('zh-TW', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : '時間已確認';
  const drawnRank = climb?.drawnRank ?? challenge.rank;
  let headline: string;
  let detail: string;
  if (!climb || climb.legacy) {
    headline = `已公開抽牌：第 ${horseRankLabel(challenge.rank)} 名`;
    detail = `勝利第 ${challenge.rank} 名・失敗第 ${challenge.rank + 1} 名`;
  } else if (challenge.result === 'success' && climb.nextRank) {
    headline = `黑馬連勝中・暫定第 ${climb.achievedRank} 名`;
    detail = `抽到第 ${drawnRank} 名・已贏 ${climb.wins} 場・必須繼續挑戰第 ${climb.nextRank} 名`;
  } else if (climb.complete && climb.finalRank) {
    headline = `黑馬挑戰結束・第 ${climb.finalRank} 名`;
    detail = `抽到第 ${drawnRank} 名・共贏 ${climb.wins} 場・等待主持人確認最終排名`;
  } else {
    headline = `正在挑戰第 ${challenge.rank} 名・${targetName}`;
    detail =
      climb.achievedRank !== null
        ? `抽到第 ${drawnRank} 名・已贏 ${climb.wins} 場・暫定第 ${climb.achievedRank} 名，贏了繼續往上`
        : `抽到第 ${drawnRank} 名・贏了繼續往上挑戰，輸了排第 ${challenge.rank + 1} 名`;
  }
  return (
    <div className="oc-horse-result" data-horse-result>
      <CardFace
        card={{ rank: horseRankLabel(drawnRank) as Card['rank'], suit: 'spades' }}
        className="oc-horse-card-face"
        label={`黑馬抽中第 ${drawnRank} 名`}
      />
      <span>
        <b>{headline}</b>
        <small>{detail}</small>
        <small>
          第 {challenge.cardIndex === undefined ? '—' : challenge.cardIndex + 1} 張・挑戰{' '}
          {targetName}・{time}
        </small>
      </span>
    </div>
  );
}

export interface CardBackProps {
  className?: string;
  label?: string;
}

export function CardBack({ className = '', label = '牌背' }: CardBackProps) {
  return (
    <div
      className={`oc-card-back${className ? ` ${className}` : ''}`}
      role="img"
      aria-label={label}
    >
      <img src={logoSrc()} alt="" />
    </div>
  );
}

export interface CardFaceProps {
  card: Card;
  className?: string;
  label?: string;
  roleLabel?: string;
}

export function CardFace({ card, className = '', label, roleLabel }: CardFaceProps) {
  const role =
    roleLabel ?? (card.use === 'suit' ? '花色牌' : card.use === 'point' ? '點數牌' : undefined);
  return (
    <div
      className={`oc-card-face${isRedSuit(card.suit) ? ' oc-card-face--red' : ''}${className ? ` ${className}` : ''}`}
      role="img"
      aria-label={label ?? cardName(card)}
    >
      <span className="oc-card-face__rank">{String(card.rank)}</span>
      <span className="oc-card-face__suit">
        {SUIT_LABELS[String(card.suit)] ?? String(card.suit)}
      </span>
      {role ? <span className="oc-card-face__role">{role}</span> : null}
    </div>
  );
}

function ScoreBoard({ competition, match, winnerId }: { competition: Competition; match: Match; winnerId: ParticipantId | null }) {
  return (
    <div className="oc-scoreboard" aria-label="雙方累積積分">
      {match.players.map((id, index) => {
        const score = match.totals[index];
        const group = competition.assignments[id];
        return (
          <article
            className={`oc-score-card oc-score-card--${index === 0 ? 'first' : 'second'}${id === winnerId ? ' is-round-winner' : ''}`}
            data-round-winner={id === winnerId ? id : undefined}
            key={id}
          >
            <div className="oc-score-card__person">
              <span className="oc-avatar">{participantName(id).slice(0, 1)}</span>
              <div>
                <b>{participantName(id)}</b>
                <small>{groupName(group)}</small>
              </div>
            </div>
            <div className="oc-score-card__number">
              <strong>{score}</strong>
              <span>/ 21</span>
            </div>
            <div className="oc-score-track" aria-label={`${participantName(id)} 21 分進度`}>
              <span style={{ width: `${Math.min(100, (score / 21) * 100)}%` }} />
            </div>
            <p>{score >= 21 ? '已達 21 分' : `距離 21 分還差 ${Math.max(0, 21 - score)} 分`}</p>
            {id === winnerId ? <span className="oc-winner-label"><Trophy size={13} aria-hidden="true" /> 本回合勝出</span> : null}
          </article>
        );
      })}
    </div>
  );
}

function PublicRound({
  round,
  players,
  match,
}: {
  round: MatchRound;
  players: [ParticipantId, ParticipantId];
  match: Match;
}) {
  const winnerName =
    round.pointWinner === null ? null : participantName(players[round.pointWinner]);
  return (
    <section
      className="oc-public-round"
      aria-label={`第 ${round.roundNumber} 回合公開牌面`}
      data-public-round={round.id}
    >
      <div className="oc-public-round__heading">
        <div>
          <p className="oc-eyebrow">
            <Eye size={13} /> PUBLIC REVEAL
          </p>
          <h3>第 {round.roundNumber} 回合・四張牌已公開</h3>
        </div>
        <span className="oc-revealed-chip">
          <Check size={14} /> 雙方已完成
        </span>
      </div>
      <div className="oc-public-players">
        {players.map((id, index) => (
          <article className={`oc-public-player${index === round.pointWinner ? ' is-round-winner' : ''}`} data-public-winner={index === round.pointWinner ? id : undefined} key={id}>
            <div className="oc-public-player__name">
              <b>{participantName(id)}</b>
              <span>{index === round.pointWinner ? '點數勝出' : '本回合牌面'}</span>
            </div>
            <div className="oc-public-cards">
              {round.cards[index].map((card, cardIndex) => {
                const role = card.use ?? (cardIndex === 0 ? 'point' : 'suit');
                return (
                  <div
                    className={`oc-public-card oc-public-card--${role}${isRedSuit(card.suit) ? ' oc-public-card--red' : ''}`}
                    key={`${id}-${cardIndex}`}
                  >
                    <strong>{String(card.rank)}</strong>
                    <span>{SUIT_LABELS[String(card.suit)] ?? String(card.suit)}</span>
                    <small>{role === 'point' ? '點數牌' : '花色牌'}</small>
                  </div>
                );
              })}
            </div>
            <div className="oc-public-player__score">
              本回合 <b>{round.roundScores[index]}</b> 分・累積 <b>{round.totals[index]}</b> 分
            </div>
          </article>
        ))}
      </div>
      <div className="oc-result-strip">
        <span>{winnerName ? `${winnerName} 點數勝出` : '點數平手・雙方 0 分・不計花色倍率'}</span>
        {winnerName ? (
          <span>
            點數差 {round.pointDifference}・基礎 {round.basePoints}・花色倍率 ×{round.multiplier}
          </span>
        ) : null}
      </div>
      {match.status === 'COMPLETED' ? (
        <p className="oc-success">
          <Trophy size={16} /> 已有人達到 21 分，這場對決結束。
        </p>
      ) : null}
    </section>
  );
}

function PublicHistory({
  rounds,
  players,
  currentId,
  onCorrectRound,
  correctBusy = false,
}: {
  rounds: MatchRound[];
  players: [ParticipantId, ParticipantId];
  currentId?: string;
  onCorrectRound?: (roundNumber: number) => void;
  correctBusy?: boolean;
}) {
  const oldRounds = rounds.filter((round) => round.id !== currentId);
  if (!oldRounds.length) return null;
  return (
    <details className="oc-history" open>
      <summary>
        <span>
          <Clock3 size={16} /> 已公開回合紀錄
        </span>
        <small>{oldRounds.length} 回合</small>
      </summary>
      <div className="oc-history-list">
        {oldRounds.map((round) => (
          <div className="oc-history-row" key={round.id}>
            <b>R{round.roundNumber}</b>
            <span>
              {players
                .map((id, index) => `${participantName(id)} ${round.totals[index]} 分`)
                .join('・')}
            </span>
            <small>
              {round.pointWinner === null
                ? '點數平手'
                : `${participantName(players[round.pointWinner])} 點數勝出・×${round.multiplier}`}
            </small>
            {onCorrectRound ? (
              <button
                className="oc-button oc-button--ghost oc-button--small"
                data-correct-round={round.roundNumber}
                disabled={correctBusy}
                onClick={() => onCorrectRound(round.roundNumber)}
                type="button"
              >
                更正此回合
              </button>
            ) : null}
          </div>
        ))}
      </div>
    </details>
  );
}

function ResultAckBar({
  competition,
  match,
  ackCount,
  bothAcked,
  isHost,
  isOwner,
  ownAcked,
  advanceLabel,
  busy,
  onAcknowledge,
  onAdvance,
}: {
  competition: Competition;
  match: Match;
  ackCount: number;
  bothAcked: boolean;
  isHost: boolean;
  isOwner: boolean;
  ownAcked: boolean;
  advanceLabel: string;
  busy: boolean;
  onAcknowledge: () => void;
  onAdvance?: (force: boolean) => void;
}) {
  const winner = match.winner ? participantName(match.winner) : null;
  return (
    <div
      className="oc-result-ack-bar"
      data-result-ack-bar
      data-result-ack-count={ackCount}
      role="status"
      aria-label="對決結果確認"
    >
      <div className="oc-result-ack-bar__summary">
        <b>
          <Trophy size={16} aria-hidden="true" />{' '}
          {winner ? `${winner} 贏得這場對決` : '這場對決已完成'}（{match.totals[0]}：
          {match.totals[1]}）
        </b>
        <span className="oc-result-ack-bar__players">
          {match.players.map((id) => {
            const acked = typeof match.resultAck?.[id] === 'number';
            return (
              <span
                className={`oc-result-ack-chip${acked ? ' is-acked' : ''}`}
                data-result-ack-player={id}
                data-acked={acked || undefined}
                key={id}
              >
                {acked ? <Check size={13} aria-hidden="true" /> : <Clock3 size={13} aria-hidden="true" />}
                {participantName(id)}
                {acked ? ' 已確認' : ' 等待確認'}
              </span>
            );
          })}
          <span className="oc-result-ack-bar__count">雙方確認 {ackCount}/2</span>
        </span>
      </div>
      <div className="oc-result-ack-bar__actions">
        {isOwner ? (
          <button
            className="oc-button oc-button--primary"
            data-result-ack
            disabled={busy || ownAcked}
            onClick={onAcknowledge}
            type="button"
          >
            {ownAcked ? '已確認，等待對方' : '知道結果了'}
          </button>
        ) : null}
        {isHost && onAdvance ? (
          <>
            <button
              className="oc-button oc-button--primary"
              data-advance-result
              data-start-next={match.type === 'preliminary' || undefined}
              data-horse-climb-advance={
                match.type === 'horse' &&
                horseClimbState(competition)?.nextRank
                  ? horseClimbState(competition)!.nextRank!
                  : undefined
              }
              data-finalize-rankings={
                match.type === 'horse' && !horseClimbState(competition)?.nextRank
                  ? true
                  : undefined
              }
              disabled={busy || !bothAcked}
              onClick={() => onAdvance(false)}
              type="button"
            >
              {busy ? '切換中…' : advanceLabel}
            </button>
            {!bothAcked ? (
              <button
                className="oc-button oc-button--ghost"
                data-force-advance
                disabled={busy}
                onClick={() => onAdvance(true)}
                type="button"
              >
                未確認，仍要推進
              </button>
            ) : null}
          </>
        ) : null}
        {!isOwner && !isHost ? (
          <span className="oc-result-ack-bar__waiting">
            {bothAcked ? '雙方已確認，等待主持人推進' : '等待雙方確認結果'}
          </span>
        ) : null}
        {isOwner && bothAcked ? (
          <span className="oc-result-ack-bar__waiting">雙方已確認，等待主持人推進</span>
        ) : null}
      </div>
    </div>
  );
}

function CompletionNotice({
  match,
  players,
}: {
  match: Match;
  players: [ParticipantId, ParticipantId];
}) {
  const winner = match.winner ? participantName(match.winner) : null;
  return (
    <div className="oc-completion" role="status">
      <Trophy size={21} aria-hidden="true" />
      <div>
        <b>{winner ? `${winner} 贏得這場對決` : '這場對決已完成'}</b>
        <span>
          {winner
            ? '累積分數達到或超過 21 分。'
            : `${players.map((id) => participantName(id)).join('、')} 的牌局已鎖定。`}
        </span>
      </div>
    </div>
  );
}

export default OnlineMatch;
