import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  ClipboardCheck,
  Clock3,
  Coins,
  Crown,
  LockKeyhole,
  Dices,
  Medal,
  ShieldCheck,
  Sparkles,
  Trophy,
  UsersRound,
} from 'lucide-react';
import type { EventSnapshot, GroupId, ParticipantId, Session } from '../../shared/domain';
import { PARTICIPANTS } from '../../shared/domain';
import {
  awardRevealStep,
  canCorrectMatch,
  horseClimbState,
  isAwardRankRevealed,
  pendingResultMatch,
  type Card,
  type Competition,
  type CompetitionCommand,
  type Match,
  type MatchRound,
  type Suit,
} from '../../shared/competition';
import { MascotSprite } from './TableScene';
import type { GameClient } from '../services/game-client';
import OnlineMatch from './OnlineMatch';
import { CompletedGroupTiebreaks, GroupTiebreakStage } from './GroupTiebreakStage';
import { WinnersPodium } from './WinnersPodium';
import { OnlineHorseDraw } from './OnlineHorseDraw';
import { usePrefersReducedMotion } from './animation';
import { ConfirmDialog } from './Modal';
import { isCompetitionFocusStatus, useFocusAutoScroll } from './focus-mode';

export interface CompetitionPanelProps {
  competition: Competition | null;
  event: EventSnapshot;
  session: Session;
  client: GameClient;
  onStart: () => Promise<unknown>;
  onCommand: (command: CompetitionCommand) => Promise<unknown>;
  error?: string;
  /** Opens the game-rules modal from the mobile focus status bar. */
  onOpenRules?: () => void;
}
interface DisplayPlayer {
  id: ParticipantId;
  name: string;
  groupId: GroupId;
}

const GROUP_NAMES: Record<GroupId, string> = {
  bear: '黑熊組',
  carp: '鯉魚組',
  plum: '梅花組',
  bubble_tea: '珍奶組',
  dark_horse: '黑馬',
};
const GROUP_ACCENTS: Record<GroupId, string> = {
  bear: '#835427',
  carp: '#b1442c',
  plum: '#a74062',
  bubble_tea: '#8b621d',
  dark_horse: '#71538b',
};
const SUIT_OPTIONS: { value: Suit; label: string; short: string }[] = [
  { value: 'spades', label: '♠ 黑桃', short: '♠' },
  { value: 'hearts', label: '♥ 紅心', short: '♥' },
  { value: 'diamonds', label: '♦ 方塊', short: '♦' },
  { value: 'clubs', label: '♣ 梅花', short: '♣' },
];
const AWARD_DEFAULTS = [
  { rank: 1, name: '森福德的祕寶', amount: null, description: '神秘獎項' },
  { rank: 2, name: 'BB 幫你刷', amount: null, description: '金額未揭曉' },
  { rank: 3, name: '現金獎', amount: 10000, description: 'NT$10,000' },
  { rank: 4, name: '現金獎', amount: 8800, description: 'NT$8,800' },
  { rank: 5, name: '現金獎', amount: 8600, description: 'NT$8,600' },
  { rank: 6, name: '現金獎', amount: 8000, description: 'NT$8,000' },
  { rank: 7, name: '現金獎', amount: 6800, description: 'NT$6,800' },
  { rank: 8, name: '現金獎', amount: 6600, description: 'NT$6,600' },
  { rank: 9, name: '現金獎', amount: 6000, description: 'NT$6,000' },
] as const;
const STATUS_LABELS: Record<Competition['status'], string> = {
  NOT_STARTED: '等待開戰',
  PRELIMINARY: '四組初賽',
  TIEBREAK: '同分加賽・排名確認',
  HORSE_DRAW: '黑馬線上抽牌',
  HORSE_BATTLE: '黑馬挑戰賽',
  FINALIZED: '最終排名',
  AWARDS: '九項獎項',
};

function groupName(group: GroupId) {
  return GROUP_NAMES[group];
}
function groupColor(group: GroupId) {
  return GROUP_ACCENTS[group];
}
function displayPlayer(competition: Competition, id: ParticipantId): DisplayPlayer {
  return {
    id,
    name: PARTICIPANTS.find((item) => item.id === id)?.name ?? id,
    groupId: competition.assignments[id],
  };
}
function activeMatch(competition: Competition): Match | null {
  return competition.activeMatchId
    ? (competition.matches[competition.activeMatchId] ?? null)
    : null;
}
function latestMatch(competition: Competition): Match | null {
  const matches = Object.values(competition.matches).filter(
    (match) => match.type === 'preliminary' || match.type === 'horse' || match.type === 'tiebreak',
  );
  return matches.sort((a, b) => b.sequence - a.sequence)[0] ?? null;
}
function matchRounds(match: Match): MatchRound[] {
  return Object.values(match.rounds).sort((a, b) => a.roundNumber - b.roundNumber);
}
function cardText(card: Card | undefined) {
  return card
    ? `${SUIT_OPTIONS.find((item) => item.value === card.suit)?.short ?? card.suit} ${card.rank}`
    : '尚未記錄';
}
function amountText(amount: number | null) {
  return amount === null ? '金額未揭曉' : `NT$${amount.toLocaleString('zh-TW')}`;
}

export function CompetitionPanel({
  competition,
  event,
  session,
  client,
  onStart,
  onCommand,
  error,
  onOpenRules,
}: CompetitionPanelProps) {
  const panelRef = useRef<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  const [rankAnimated, setRankAnimated] = useState(false);
  const [correction, setCorrection] = useState<{
    matchId: string;
    roundNumber: number;
    swap: [boolean, boolean];
    reason: string;
  } | null>(null);
  const [awardsExpanded, setAwardsExpanded] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  const host = session.role === 'host';
  const revealed = event.phase === 'REVEALED';
  const match = competition ? (activeMatch(competition) ?? latestMatch(competition)) : null;
  const players =
    competition && match
      ? (match.players.map((id) => displayPlayer(competition, id)) as [
          DisplayPlayer,
          DisplayPlayer,
        ])
      : null;
  const completedPreliminary = competition
    ? Object.values(competition.matches).filter(
        (item) => item.type === 'preliminary' && item.status === 'COMPLETED',
      ).length
    : 0;
  const finalRows = (competition?.finalRanking ?? []).map((id, index) => ({
    id,
    rank: index + 1,
    player: displayPlayer(competition!, id),
  }));

  useEffect(() => {
    if (!competition?.finalRanking) {
      setRankAnimated(false);
      return;
    }
    const timer = window.setTimeout(() => setRankAnimated(true), 20);
    return () => window.clearTimeout(timer);
  }, [competition?.finalRanking?.join('|')]);

  const run = useCallback(async (operation: () => Promise<unknown>) => {
    setBusy(true);
    setLocalError('');
    try {
      await operation();
      return true;
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : '操作未完成，請稍後再試。');
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  const send = (command: CompetitionCommand) => {
    if (host && !busy) void run(() => onCommand(command));
  };
  const nextMatch = (force = false) =>
    send({ type: 'start-next', ...(force ? { force: true } : {}) });
  const finalize = (force = false) =>
    send({ type: 'finalize', ...(force ? { force: true } : {}) });
  const start = () => {
    if (host && revealed && !busy) void run(onStart);
  };
  const openCorrection = (matchId: string, roundNumber: number) => {
    if (!host || !competition || !canCorrectMatch(competition, matchId)) return;
    setCorrection({ matchId, roundNumber, swap: [false, false], reason: '' });
  };
  const correctionMatch = correction ? competition?.matches[correction.matchId] : undefined;
  const correctionRound = correctionMatch?.rounds[String(correction?.roundNumber)];
  const submitCorrection = async () => {
    if (!correction || !correctionRound || busy) return;
    const cards = correctionRound.cards.map((pair, index) => {
      const ordered = correction.swap[index] ? [pair[1], pair[0]] : [pair[0], pair[1]];
      return [
        { ...ordered[0], use: 'point' as const },
        { ...ordered[1], use: 'suit' as const },
      ];
    }) as [[Card, Card], [Card, Card]];
    const ok = await run(() =>
      onCommand({
        type: 'correct-round',
        matchId: correction.matchId,
        roundNumber: correction.roundNumber,
        cards,
        reason: correction.reason.trim(),
      }),
    );
    if (ok) setCorrection(null);
  };
  const shownError = error || localError;
  // Stage transitions scroll the mobile action area back to the top once.
  // Declared before the early return so hook order never changes.
  const stageKey = [
    competition?.status ?? '',
    competition?.activeMatchId ?? '',
    competition?.onlineRound?.id ?? '',
    competition?.onlineRound?.phase ?? '',
    competition ? awardRevealStep(competition) : '',
  ].join(':');
  useFocusAutoScroll(stageKey, panelRef, reducedMotion);

  if (!competition)
    return (
      <section className="competition-panel panel-card" aria-label="決戰 21 點競賽">
        <PanelHeading status="NOT_STARTED" />
        <StartCard host={host} busy={busy} revealed={revealed} created={false} onStart={start} />
        {shownError ? <PanelError message={shownError} /> : null}
      </section>
    );
  // The reveal shell owns the entire HORSE_DRAW interval. The backend keeps
  // this status until the host explicitly starts the battle, so a race match
  // cannot unmount the synchronized card midway through its reveal.
  const horseBattleStarted = competition.status === 'HORSE_BATTLE';
  // A completed preliminary/horse match holds the reveal screen until both
  // players acknowledge and the host advances. Tiebreak UI additionally
  // requires all four preliminary groups to be finished, whatever a stale
  // or legacy status value says.
  const pendingResult = pendingResultMatch(competition);
  const prelimComplete = completedPreliminary === 4;
  const showMatch =
    competition.status === 'PRELIMINARY' ||
    horseBattleStarted ||
    Boolean(pendingResult) ||
    (competition.status === 'TIEBREAK' && prelimComplete && match?.status === 'ACTIVE');
  const showTiebreakStage =
    competition.status === 'TIEBREAK' &&
    prelimComplete &&
    !pendingResult &&
    match?.status !== 'ACTIVE';
  const climb = horseClimbState(competition);
  const climbNextRank =
    match?.type === 'horse' && match.status === 'COMPLETED' && climb && !climb.complete
      ? climb.nextRank
      : null;
  const advanceLabel =
    match?.type === 'horse'
      ? climbNextRank
        ? `開始挑戰第 ${climbNextRank} 名`
        : '確認最終排名'
      : prelimComplete
        ? '前往同分加賽'
        : '開始下一組初賽';
  const onAdvance = match?.type === 'horse' ? finalize : nextMatch;
  const focusActive = isCompetitionFocusStatus(competition.status);
  return (
    <section
      ref={panelRef}
      className={`competition-panel panel-card${focusActive ? ' competition-panel--focus' : ''}`}
      data-competition-status={competition.status}
      aria-label="決戰 21 點競賽"
    >
      {focusActive ? (
        <FocusStatusBar
          competition={competition}
          match={showMatch ? match : null}
          session={session}
          onOpenRules={onOpenRules}
        />
      ) : null}
      <PanelHeading
        status={
          competition.status === 'TIEBREAK' && !prelimComplete
            ? 'PRELIMINARY'
            : competition.status
        }
        match={showTiebreakStage ? activeMatch(competition) : match}
        completed={completedPreliminary}
      />
      {shownError ? <PanelError message={shownError} /> : null}
      {competition.status === 'NOT_STARTED' ? (
        <StartCard host={host} busy={busy} revealed={revealed} created onStart={() => nextMatch()} />
      ) : null}
      {showMatch ? (
        <OnlineMatch
          competition={competition}
          session={session}
          client={client}
          onAdvance={onAdvance}
          advanceLabel={advanceLabel}
          busy={busy}
          onCorrectRound={
            host && match && canCorrectMatch(competition, match.id) ? openCorrection : undefined
          }
        />
      ) : null}
      {showTiebreakStage ? (
        <GroupTiebreakStage
          competition={competition}
          session={session}
          client={client}
          onCommand={onCommand}
          busy={busy}
        />
      ) : null}
      {competition.status === 'HORSE_DRAW' ? (
        <OnlineHorseDraw competition={competition} session={session} client={client} />
      ) : null}
      {competition.status === 'HORSE_BATTLE' && match?.status === 'COMPLETED' ? (
        climbNextRank && climb ? (
          <FinalizeCard
            host={host}
            busy={busy}
            title={`黑馬贏了，暫定第 ${climb.achievedRank} 名`}
            description={`依規則必須繼續往上挑戰第 ${climbNextRank} 名${
              climb.nextTargetId
                ? `（${displayPlayer(competition, climb.nextTargetId).name}）`
                : ''
            }，不能見好就收；這還不是最終排名。`}
            buttonLabel={`開始挑戰第 ${climbNextRank} 名`}
            waitingText={
              pendingResult
                ? '雙方確認結果後，主持人將開始下一場挑戰'
                : '等待主持人開始下一場挑戰'
            }
            onFinalize={pendingResult ? undefined : () => finalize()}
            nextTargetNotice={
              session.participantId && climb.nextTargetId === session.participantId
                ? {
                    rank: climbNextRank,
                    horseName: displayPlayer(competition, competition.horseId).name,
                  }
                : undefined
            }
          />
        ) : (
          <FinalizeCard
            host={host}
            busy={busy}
            title="黑馬挑戰已完成"
            description={
              climb?.finalRank
                ? `黑馬將排第 ${climb.finalRank} 名，確認後產生九人排名與對應獎項。`
                : '確認後將進入九人最終排名與固定獎項對應。'
            }
            buttonLabel="確認最終排名"
            waitingText={
              pendingResult ? '雙方確認結果後，主持人將確認最終排名' : '等待主持人確認'
            }
            onFinalize={pendingResult ? undefined : () => finalize()}
          />
        )
      ) : null}
      {competition.status === 'FINALIZED' || competition.status === 'AWARDS' ? (
        <>
          <FinalRanking
            competition={competition}
            rows={finalRows}
            horseId={competition.horseId}
            animate={rankAnimated && !reducedMotion}
            host={host}
            busy={busy}
            expanded={awardsExpanded}
            onToggleExpanded={() => setAwardsExpanded((value) => !value)}
            onReveal={(step) => send({ type: 'award-reveal', step })}
          />
          <AwardsStage
            competition={competition}
            rows={finalRows}
            host={host}
            busy={busy}
            confirmed={competition.status === 'AWARDS'}
            expanded={awardsExpanded}
            onConfirm={() => send({ type: 'awards' })}
          />
        </>
      ) : null}
      {showTiebreakStage && match?.status === 'COMPLETED' && players ? (
        <details className="competition-latest-result" open>
          <summary>
            最近完成：{players[0].name} {match.totals[0]} 分・{players[1].name} {match.totals[1]} 分
          </summary>
          <History
            rounds={matchRounds(match)}
            players={players}
            onCorrectRound={
              host && canCorrectMatch(competition, match.id)
                ? (roundNumber) => openCorrection(match.id, roundNumber)
                : undefined
            }
            correctBusy={busy}
          />
        </details>
      ) : null}
      <CompletedMatches
        competition={competition}
        currentId={showMatch || showTiebreakStage ? match?.id : undefined}
        onCorrectRound={host ? openCorrection : undefined}
        correctBusy={busy}
      />
      {!showTiebreakStage ? (
        <CompletedGroupTiebreaks competition={competition} />
      ) : null}
      <RulesCard tiebreak={showTiebreakStage} />
      <ConfirmDialog
        open={Boolean(correction && correctionMatch && correctionRound)}
        title={`更正第 ${correction?.roundNumber ?? ''} 回合`}
        description="更正只能交換該回合已發出牌面的點數牌與花色牌用途，不能更換牌面。送出後分數會重新計算，可能改變勝負與後續流程；若比賽已結束，雙方必須重新確認結果。"
        confirmLabel="確定更正"
        busy={busy}
        confirmDisabled={
          !correction ||
          (!correction.swap[0] && !correction.swap[1]) ||
          correction.reason.trim().length === 0
        }
        onCancel={() => !busy && setCorrection(null)}
        onConfirm={() => void submitCorrection()}
      >
        {correction && correctionMatch && correctionRound ? (
          <div className="competition-correction" data-correction-dialog>
            {correctionMatch.players.map((playerId, index) => (
              <label className="competition-correction__row" key={playerId}>
                <input
                  type="checkbox"
                  data-correction-swap={index}
                  checked={correction.swap[index]}
                  disabled={busy}
                  onChange={(event) =>
                    setCorrection((current) =>
                      current
                        ? {
                            ...current,
                            swap: current.swap.map((value, item) =>
                              item === index ? event.target.checked : value,
                            ) as [boolean, boolean],
                          }
                        : current,
                    )
                  }
                />
                <span>
                  <b>{displayPlayer(competition, playerId).name}</b>：點數{' '}
                  {cardText(correctionRound.cards[index][correction.swap[index] ? 1 : 0])}／花色{' '}
                  {cardText(correctionRound.cards[index][correction.swap[index] ? 0 : 1])}
                  <small>勾選＝交換這位玩家的點數牌與花色牌</small>
                </span>
              </label>
            ))}
            <label className="competition-correction__reason">
              <span>更正原因（必填，會留存紀錄）</span>
              <input
                data-correction-reason
                value={correction.reason}
                disabled={busy}
                maxLength={200}
                onChange={(event) =>
                  setCorrection((current) =>
                    current ? { ...current, reason: event.target.value } : current,
                  )
                }
                placeholder="例如：點數與花色用途記錄顛倒"
              />
            </label>
          </div>
        ) : null}
      </ConfirmDialog>
    </section>
  );
}

/**
 * Compact sticky status bar for the mobile focus mode. Desktop hides it;
 * the rich panel heading below carries the same information there.
 */
function FocusStatusBar({
  competition,
  match,
  session,
  onOpenRules,
}: {
  competition: Competition;
  match: Match | null;
  session: Session;
  onOpenRules?: () => void;
}) {
  const selfInMatch = Boolean(
    session.participantId && match?.players.includes(session.participantId),
  );
  const selfLabel =
    session.role === 'host' && session.displayName !== '主持人'
      ? `${session.displayName}（主持人）`
      : session.displayName;
  const onlineRound = competition.onlineRound ?? null;
  let title: string;
  let detail: string;
  let remaining: number | null = null;
  if (match) {
    const roundNumber =
      onlineRound?.roundNumber ?? (match.status === 'COMPLETED' ? match.currentRound : match.nextRound);
    title =
      match.type === 'horse'
        ? '黑馬挑戰賽'
        : match.type === 'tiebreak'
          ? '同分加賽'
          : `${match.groupId ? groupName(match.groupId) : ''}初賽`;
    title = `${title}・第 ${roundNumber} 回合`;
    detail = match.players
      .map(
        (id, index) =>
          `${displayPlayer(competition, id).name}${id === session.participantId ? '（我）' : ''} ${match.totals[index]}`,
      )
      .join('：');
    remaining =
      onlineRound?.deckRemaining ?? Math.max(0, 52 - new Set(match.usedCards ?? []).size);
  } else if (competition.status === 'FINALIZED' || competition.status === 'AWARDS') {
    const step = awardRevealStep(competition);
    title = competition.status === 'AWARDS' ? '頒獎儀式・已確認' : '頒獎儀式';
    detail =
      step >= 3
        ? '前三名已全數揭曉'
        : `前三名揭曉中・已揭曉 ${step}/3，等待主持人揭曉第 ${3 - step} 名`;
  } else if (competition.status === 'HORSE_DRAW') {
    title = '黑馬抽牌';
    detail = '抽 A～8 定挑戰名次';
  } else if (onlineRound?.players?.length) {
    const ready = onlineRound.players.filter((id) => onlineRound.ready?.[id]).length;
    title = `同分加賽・第 ${onlineRound.roundNumber} 回合`;
    detail = `${onlineRound.players.length} 人・${ready}/${onlineRound.players.length} 已完成`;
    remaining = onlineRound.deckRemaining ?? null;
  } else {
    title = STATUS_LABELS[competition.status];
    detail = '等待主持人開始';
  }
  return (
    <div className="focus-status-bar" data-focus-status-bar role="status" aria-label="比賽狀態">
      <span className="focus-status-bar__title">{title}</span>
      <span className="focus-status-bar__detail" data-focus-status-detail>
        {detail}
      </span>
      {!selfInMatch ? (
        <span
          className="focus-status-bar__me"
          data-focus-current-user={session.displayName}
          title={`目前使用者：${selfLabel}`}
        >
          {selfLabel}
        </span>
      ) : null}
      {remaining !== null ? (
        <span className="focus-status-bar__deck" data-focus-deck-remaining={remaining}>
          剩 {remaining} 張
        </span>
      ) : null}
      {onOpenRules ? (
        <button
          aria-haspopup="dialog"
          aria-label="玩法說明"
          className="focus-status-bar__rules"
          data-open-game-rules-focus
          onClick={onOpenRules}
          type="button"
        >
          <BookOpen size={16} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

function PanelHeading({
  status,
  match,
  completed,
}: {
  status: Competition['status'];
  match?: Match | null;
  completed?: number;
}) {
  return (
    <header className="competition-panel__heading">
      <div className="competition-panel__title">
        <div className="competition-panel__mark">
          <Dices size={19} />
        </div>
        <div>
          <p className="section-eyebrow">
            <Sparkles size={13} /> DECISION 21
          </p>
          <h2>決戰 21 點</h2>
          <p>
            {status === 'TIEBREAK'
              ? '線上發牌・全員完成・同分排序'
              : '線上發牌・自行選牌・即時計分'}
          </p>
        </div>
      </div>
      <div className="competition-panel__heading-meta">
        <span className={`competition-status competition-status--${status.toLowerCase()}`}>
          <span aria-hidden="true" />
          {STATUS_LABELS[status]}
        </span>
        {status === 'PRELIMINARY' ? (
          <span className="competition-progress-pill">{completed ?? 0}/4 組完成</span>
        ) : null}
        {match?.groupId ? (
          <span className="competition-group-pill">
            <MascotSprite group={match.groupId} small /> {groupName(match.groupId)}
          </span>
        ) : null}
      </div>
    </header>
  );
}
function PanelError({ message }: { message: string }) {
  return (
    <div className="competition-error" role="alert">
      <AlertTriangle size={17} />
      <span>{message}</span>
    </div>
  );
}
function StartCard({
  host,
  busy,
  revealed,
  created,
  onStart,
}: {
  host: boolean;
  busy: boolean;
  revealed: boolean;
  created: boolean;
  onStart: () => void;
}) {
  return (
    <div className="competition-start-card">
      <div className="competition-start-card__copy">
        <span className="competition-start-card__icon">
          <Crown size={24} />
        </span>
        <div>
          <p className="section-eyebrow">ROUND TABLE REVEALED</p>
          <h3>黑熊組準備開戰</h3>
          <p>沿用剛才的分組，主持人發牌後，由雙方在自己的裝置選擇點數牌與花色牌。</p>
        </div>
      </div>
      {host ? (
        <button
          className="button button--mint"
          data-start-next={created ? true : undefined}
          data-start-competition={!created ? true : undefined}
          disabled={!revealed || busy}
          onClick={onStart}
          type="button"
        >
          {busy ? '處理中…' : !revealed ? '等待分組揭曉' : '開始黑熊組初賽'}
        </button>
      ) : (
        <p className="competition-note">
          <Clock3 size={15} />
          等待主持人啟動競賽
        </p>
      )}
    </div>
  );
}

function History({
  rounds,
  players,
  onCorrectRound,
  correctBusy = false,
}: {
  rounds: MatchRound[];
  players: [DisplayPlayer, DisplayPlayer];
  onCorrectRound?: (roundNumber: number) => void;
  correctBusy?: boolean;
}) {
  return (
    <section className="competition-history" aria-label="已公開回合紀錄">
      <div className="competition-subheading">
        <h4>已公開回合</h4>
        <span className="competition-history-count">{rounds.length} 回合</span>
      </div>
      {rounds.length ? (
        <div className="competition-history-list">
          {rounds.map((round) => (
            <article
              className="competition-history-row"
              data-round-number={round.roundNumber}
              key={round.id}
            >
              <span className="competition-history-round">R{round.roundNumber}</span>
              <div className="competition-history-main">
                <b>
                  {players[0].name} {round.totals[0]} 分・{players[1].name} {round.totals[1]} 分
                </b>
                <span>
                  {round.pointWinner === null
                    ? '點數平手，雙方 0 分'
                    : `${players[round.pointWinner].name} 點數勝出・花色 ×${round.multiplier}`}
                </span>
                <div className="competition-history-cards">
                  {players.map((player, index) => (
                    <span key={player.id}>
                      {player.name}：點數 {cardText(round.cards[index][0])}／花色{' '}
                      {cardText(round.cards[index][1])}
                    </span>
                  ))}
                </div>
                {onCorrectRound ? (
                  <button
                    className="button button--ghost competition-correct-button"
                    data-correct-round={round.roundNumber}
                    disabled={correctBusy}
                    onClick={() => onCorrectRound(round.roundNumber)}
                    type="button"
                  >
                    更正此回合（主持人）
                  </button>
                ) : null}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <p className="competition-history-empty">等待雙方完成選牌。</p>
      )}
    </section>
  );
}

function FinalRanking({
  competition,
  rows,
  horseId,
  animate,
  host,
  busy,
  expanded,
  onToggleExpanded,
  onReveal,
}: {
  competition: Competition;
  rows: { id: ParticipantId; rank: number; player: DisplayPlayer }[];
  horseId: ParticipantId;
  animate: boolean;
  host: boolean;
  busy: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
  onReveal: (step: 1 | 2 | 3) => void;
}) {
  const step = awardRevealStep(competition);
  const revealed = (rank: number) => expanded || isAwardRankRevealed(step, rank);
  return (
    <section
      className={`competition-stage competition-stage--final${animate ? ' competition-stage--final-animate' : ''}`}
    >
      <div className="competition-stage-heading">
        <div>
          <p className="section-eyebrow">
            <Medal size={13} /> FINAL RANKING
          </p>
          <h3>九人最終排名</h3>
          <p>
            {step >= 3
              ? '九人名次已確認，黑馬挑戰結果已納入排名。'
              : '第 4～9 名已公布；前三名由主持人依第 3 名、第 2 名、第 1 名逐段揭曉。'}
          </p>
        </div>
        <Trophy size={28} />
      </div>
      <div className="competition-award-reveal" data-award-reveal-step={step}>
        {step < 3 ? (
          host ? (
            <button
              className="button button--primary"
              data-award-reveal-next={step + 1}
              disabled={busy}
              onClick={() => onReveal((step + 1) as 1 | 2 | 3)}
              type="button"
            >
              {busy ? '揭曉中…' : `揭曉第 ${3 - step} 名`}
            </button>
          ) : (
            <span className="competition-note" data-award-reveal-waiting>
              <Clock3 size={14} /> 等待主持人揭曉第 {3 - step} 名
            </span>
          )
        ) : (
          <span className="competition-note" data-award-reveal-complete>
            <Check size={14} /> 前三名已全數揭曉
          </span>
        )}
        <button
          className="button button--ghost"
          data-award-expand-all
          aria-expanded={expanded}
          onClick={onToggleExpanded}
          type="button"
        >
          {expanded ? '收合完整名單' : '展開查看完整九名與獎項'}
        </button>
      </div>
      <WinnersPodium
        competition={competition}
        revealed={[revealed(1), revealed(2), revealed(3)]}
      />
      <div className="competition-final-ranking" data-final-ranking>
        {Array.from({ length: 9 }, (_, index) => rows[index] ?? null).map((row, index) => (
          <article
            className={`competition-final-row${index < 3 ? ` competition-final-row--top-${index + 1}` : ''}${row?.id === horseId ? ' is-horse' : ''}`}
            data-final-rank={index + 1}
            key={row?.id ?? `final-empty-${index}`}
          >
            <span className="competition-final-rank-number">{index + 1}</span>
            {row && !revealed(index + 1) ? (
              <span className="competition-rank-person" data-final-rank-masked>
                <b>？？？</b>
                <small>等待主持人揭曉第 {index + 1} 名</small>
              </span>
            ) : row ? (
              <>
                <span
                  className="competition-rank-avatar"
                  style={{ '--rank-color': groupColor(row.player.groupId) } as CSSProperties}
                >
                  {row.player.name.slice(0, 1)}
                </span>
                <span className="competition-rank-person">
                  <b>{row.player.name}</b>
                  <small>{row.id === horseId ? '黑馬挑戰者' : groupName(row.player.groupId)}</small>
                </span>
                {row.id === horseId ? <span className="competition-horse-chip">黑馬</span> : null}
              </>
            ) : (
              <span className="competition-rank-person competition-rank-person--empty">
                <b>等待排名同步</b>
                <small>第 {index + 1} 名</small>
              </span>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

function FinalizeCard({
  host,
  busy,
  title,
  description,
  buttonLabel,
  waitingText,
  onFinalize,
  nextTargetNotice,
}: {
  host: boolean;
  busy: boolean;
  title: string;
  description: string;
  buttonLabel: string;
  waitingText: string;
  /** Omitted while the result-acknowledgement bar owns the advance action. */
  onFinalize?: () => void;
  /** Set only for the participant the climbing horse challenges next. */
  nextTargetNotice?: { rank: number; horseName: string };
}) {
  return (
    <>
      {nextTargetNotice ? (
        <div
          className="competition-horse-next-target"
          data-horse-next-target-notice
          role="alert"
        >
          <LockKeyhole size={21} aria-hidden="true" />
          <span>
            <strong>
              你被黑馬指名挑戰第 {nextTargetNotice.rank} 名，請準備參戰！
            </strong>
            <small>
              黑馬 {nextTargetNotice.horseName} <b>VS</b> 你・主持人開始下一場後立即對決
            </small>
          </span>
        </div>
      ) : null}
    <div className="competition-finalize-card" data-horse-advance-card>
      <div>
        <ClipboardCheck size={19} />
        <div>
          <b>{title}</b>
          <span>{description}</span>
        </div>
      </div>
      {host && onFinalize ? (
        <button
          className="button button--primary"
          data-finalize-rankings
          disabled={busy}
          onClick={onFinalize}
          type="button"
        >
          {busy ? '整理中…' : buttonLabel}
        </button>
      ) : (
        <span className="competition-note">
          <Clock3 size={14} /> {waitingText}
        </span>
      )}
    </div>
    </>
  );
}
function AwardsStage({
  competition,
  rows,
  host,
  busy,
  confirmed,
  expanded,
  onConfirm,
}: {
  competition: Competition;
  rows: { id: ParticipantId; rank: number; player: DisplayPlayer }[];
  host: boolean;
  busy: boolean;
  confirmed: boolean;
  expanded: boolean;
  onConfirm: () => void;
}) {
  const revealStep = awardRevealStep(competition);
  const awards = AWARD_DEFAULTS.map((fallback) => {
    const supplied = competition.awards?.find((award) => award.rank === fallback.rank);
    const winner = supplied
      ? PARTICIPANTS.find((participant) => participant.id === supplied.participantId)?.name
      : rows.find((row) => row.rank === fallback.rank)?.player.name;
    const masked = !expanded && !isAwardRankRevealed(revealStep, fallback.rank);
    return {
      ...fallback,
      name: supplied?.name ?? fallback.name,
      amount: supplied ? supplied.amount : fallback.amount,
      description: supplied?.description ?? fallback.description,
      winner: masked ? undefined : winner,
      masked,
    };
  });
  return (
    <section className="competition-stage competition-stage--awards">
      <div className="competition-stage-heading">
        <div>
          <p className="section-eyebrow">
            <Coins size={13} /> AWARDS REVEAL
          </p>
          <h3>九項獎項對應</h3>
          <p>先完成最終排名，再依固定名次對應獎項；第一、二獎金額尚未揭曉。</p>
        </div>
        <Coins size={28} />
      </div>
      <div className="competition-awards-grid">
        {awards.map((award) => (
          <article
            className={`competition-award-card${award.rank <= 2 ? ' is-special' : ''}`}
            data-award-rank={award.rank}
            data-award-masked={award.masked || undefined}
            key={award.rank}
          >
            <span className="competition-award-rank">第 {award.rank} 名</span>
            <h4>{award.name}</h4>
            <strong>{amountText(award.amount)}</strong>
            {award.description ? <small>{award.description}</small> : null}
            <div className="competition-award-winner">
              {award.winner ? (
                <>
                  <span>{award.winner}</span>
                  <Check size={14} />
                </>
              ) : award.masked ? (
                <span>？？？・等待主持人揭曉</span>
              ) : (
                <span>等待最終得主</span>
              )}
            </div>
          </article>
        ))}
      </div>
      {host && !confirmed ? (
        <div className="competition-awards-confirm">
          <p>
            <ShieldCheck size={16} />{' '}
            {revealStep < 3
              ? '請先逐段揭曉前三名，再核對九位姓名與獎項確認頒獎結果。'
              : '請主持人核對九位姓名與獎項後確認頒獎結果。'}
          </p>
          <button
            className="button button--primary"
            data-confirm-awards
            disabled={busy || revealStep < 3}
            onClick={onConfirm}
            type="button"
          >
            {busy ? '確認中…' : revealStep < 3 ? '揭曉完成後才能確認頒獎' : '確認頒獎結果'}
          </button>
        </div>
      ) : (
        <div className="competition-readonly-note">
          <Check size={14} /> {confirmed ? '頒獎結果已由主持人確認。' : '頒獎確認由主持人完成。'}
        </div>
      )}
    </section>
  );
}

function RulesCard({ tiebreak = false }: { tiebreak?: boolean }) {
  return (
    <details className="competition-rules-card">
      <summary>
        <span>
          <Sparkles size={15} /> {tiebreak ? '同分比牌規則' : '計分方式'}
        </span>
        <span className="competition-rules-chevron">⌄</span>
      </summary>
      <div className="competition-rules-grid">
        <p>
          <b>A=1、J=11、Q=12、K=13</b>
          <span>{tiebreak ? '先比較點數牌，數值較大排前。' : '點數較高者取得得分資格。'}</span>
        </p>
        <p>
          <b>♠ ＞ ♥ ＞ ♦ ＞ ♣</b>
          <span>
            {tiebreak ? '點數相同，再比較花色牌的花色。' : '比較花色倍率：×2、×1、×0.5。'}
          </span>
        </p>
        <p>
          <b>{tiebreak ? '全員完成後一起揭牌' : '差額 × 倍率，無條件捨去'}</b>
          <span>{tiebreak ? '仍同值者再比，不改初賽積分。' : '任一方累積 ≥ 21 分即獲勝。'}</span>
        </p>
        <p>
          <b>{tiebreak ? '每人兩張・不足本輪所需張數再洗牌' : '52 張線上牌・不足四張再洗牌'}</b>
          <span>
            {tiebreak ? '主持人洗牌後，已確定的順位保留。' : '由主持人發牌與洗牌，保留累積積分。'}
          </span>
        </p>
      </div>
    </details>
  );
}

function CompletedMatches({
  competition,
  currentId,
  onCorrectRound,
  correctBusy = false,
}: {
  competition: Competition;
  currentId?: string;
  onCorrectRound?: (matchId: string, roundNumber: number) => void;
  correctBusy?: boolean;
}) {
  const completed = Object.values(competition.matches).filter(
    (match) => match.status === 'COMPLETED' && match.id !== currentId,
  );
  if (!completed.length) return null;
  return (
    <section className="competition-history competition-history--all" aria-label="已完成對決紀錄">
      <div className="competition-subheading">
        <div>
          <h4>已完成對決</h4>
          <p>跨組排行榜使用雙方最終積分；這些紀錄為唯讀。</p>
        </div>
        <ClipboardCheck size={19} />
      </div>
      <div className="competition-history-list">
        {completed.map((match) => {
          const players = match.players.map((id) => displayPlayer(competition, id)) as [
            DisplayPlayer,
            DisplayPlayer,
          ];
          const rounds = matchRounds(match);
          return (
            <article
              className="competition-completed-match"
              data-completed-match={match.id}
              key={match.id}
            >
              <div className="competition-completed-match__heading">
                <span className="competition-history-round">
                  {match.type === 'horse'
                    ? '黑馬'
                    : match.type === 'tiebreak'
                      ? '加賽'
                      : groupName(match.groupId ?? players[0].groupId)}
                </span>
                <b>
                  {players[0].name} {match.totals[0]} 分 <span>VS</span> {players[1].name}{' '}
                  {match.totals[1]} 分
                </b>
                <small>
                  {match.winner
                    ? `勝者：${displayPlayer(competition, match.winner).name}`
                    : '已完成'}
                </small>
              </div>
              <div className="competition-history-cards">
                {rounds.map((round) => (
                  <span key={round.id}>
                    R{round.roundNumber}・{cardText(round.cards[0][0])}/
                    {cardText(round.cards[0][1])}・{cardText(round.cards[1][0])}/
                    {cardText(round.cards[1][1])}
                    {onCorrectRound && canCorrectMatch(competition, match.id) ? (
                      <button
                        className="button button--ghost competition-correct-button"
                        data-correct-round={round.roundNumber}
                        data-correct-match={match.id}
                        disabled={correctBusy}
                        onClick={() => onCorrectRound(match.id, round.roundNumber)}
                        type="button"
                      >
                        更正此回合
                      </button>
                    ) : null}
                  </span>
                ))}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

export default CompetitionPanel;
