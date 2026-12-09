import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  AlertTriangle,
  Check,
  ClipboardCheck,
  Clock3,
  Coins,
  Crown,
  Dices,
  FilePenLine,
  LockKeyhole,
  Medal,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trophy,
  UsersRound,
} from 'lucide-react';
import type { EventSnapshot, GroupId, ParticipantId, Session } from '../../shared/domain';
import { PARTICIPANTS } from '../../shared/domain';
import {
  rankings as getRankings,
  scoreCards,
  type Card,
  type CardPair,
  type Competition,
  type CompetitionCommand,
  type Match,
  type MatchRound,
  type RankingEntry,
  type Suit,
  type FourCards,
} from '../../shared/competition';
import { MascotSprite } from './TableScene';
import { Modal } from './Modal';
import { usePrefersReducedMotion } from './animation';

export interface CompetitionPanelProps {
  competition: Competition | null;
  event: EventSnapshot;
  session: Session;
  onStart: () => Promise<unknown>;
  onCommand: (command: CompetitionCommand) => Promise<unknown>;
  error?: string;
}

type CardRole = 'point' | 'suit';
interface DisplayPlayer {
  id: ParticipantId;
  name: string;
  groupId: GroupId;
}
interface DraftCard {
  rank: Card['rank'] | '';
  suit: Suit | '';
  role: CardRole;
}
interface Draft {
  cards: [DraftCard, DraftCard];
}
type Drafts = Partial<Record<ParticipantId, Draft>>;
interface Preview {
  valid: boolean;
  error?: string;
  score: ReturnType<typeof scoreCards>;
  cards?: FourCards;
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
const RANK_OPTIONS: Card['rank'][] = [
  'A',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  'J',
  'Q',
  'K',
];
const HORSE_RANKS = ['A', '2', '3', '4', '5', '6', '7', '8'] as const;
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
  HORSE_DRAW: '黑馬實體抽牌',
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
function emptyDraft(): Draft {
  return {
    cards: [
      { rank: '', suit: '', role: 'point' },
      { rank: '', suit: '', role: 'suit' },
    ],
  };
}
function cardKey(card: DraftCard) {
  return `${card.rank}:${card.suit}`;
}
function roleCard(draft: Draft, role: CardRole) {
  return draft.cards.find((card) => card.role === role) ?? draft.cards[role === 'point' ? 0 : 1];
}
function validRank(value: DraftCard['rank']): value is Card['rank'] {
  return value !== '';
}
function validSuit(value: DraftCard['suit']): value is Suit {
  return value !== '';
}
function toPhysicalCard(card: DraftCard, role: CardRole): Card | null {
  return validRank(card.rank) && validSuit(card.suit)
    ? { rank: card.rank, suit: card.suit, use: role }
    : null;
}
function cardText(card: Card | undefined) {
  return card
    ? `${SUIT_OPTIONS.find((item) => item.value === card.suit)?.short ?? card.suit} ${card.rank}`
    : '尚未記錄';
}
function amountText(amount: number | null) {
  return amount === null ? '金額未揭曉' : `NT$${amount.toLocaleString('zh-TW')}`;
}
function command(
  type: CompetitionCommand['type'],
  payload: Omit<CompetitionCommand, 'type'> = {} as Omit<CompetitionCommand, 'type'>,
): CompetitionCommand {
  return { type, ...payload } as CompetitionCommand;
}
function newRequestId() {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `competition-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
function blankScore() {
  return scoreCards([
    [
      { rank: 'A', suit: 'clubs', use: 'point' },
      { rank: '2', suit: 'clubs', use: 'suit' },
    ],
    [
      { rank: '3', suit: 'diamonds', use: 'point' },
      { rank: '4', suit: 'diamonds', use: 'suit' },
    ],
  ]);
}

function previewCards(players: [DisplayPlayer, DisplayPlayer], drafts: Drafts): Preview {
  const pairs: [CardPair, CardPair] | null = (() => {
    const result: CardPair[] = [];
    for (const player of players) {
      const draft = drafts[player.id] ?? emptyDraft();
      const point = roleCard(draft, 'point');
      const suit = roleCard(draft, 'suit');
      const pointCard = toPhysicalCard(point, 'point');
      const suitCard = toPhysicalCard(suit, 'suit');
      if (!pointCard || !suitCard) return null;
      result.push([pointCard, suitCard]);
    }
    return result.length === 2 ? [result[0], result[1]] : null;
  })();
  if (!pairs)
    return { valid: false, error: '請為兩位參賽者填入各兩張實體牌。', score: blankScore() };
  if (new Set(pairs.flat().map((card) => `${card.rank}:${card.suit}`)).size !== 4)
    return { valid: false, error: '同一回合的四張牌必須是四張不同實體牌。', score: blankScore() };
  try {
    return { valid: true, score: scoreCards(pairs), cards: pairs };
  } catch {
    return { valid: false, error: '牌面格式尚未完整。', score: blankScore() };
  }
}

export function CompetitionPanel({
  competition,
  event,
  session,
  onStart,
  onCommand,
  error,
}: CompetitionPanelProps) {
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  const [drafts, setDrafts] = useState<Drafts>({} as Drafts);
  const [correctionDrafts, setCorrectionDrafts] = useState<Drafts>({} as Drafts);
  const [correction, setCorrection] = useState<MatchRound | null>(null);
  const [correctionReason, setCorrectionReason] = useState('');
  const correctionVersion = useRef<number | null>(null);
  const correctionStale = Boolean(correction && correctionVersion.current !== competition?.version);
  const [tieOrder, setTieOrder] = useState<ParticipantId[]>([]);
  const [tiePair, setTiePair] = useState<[ParticipantId, ParticipantId] | null>(null);
  const [horseRank, setHorseRank] = useState('');
  const [rankAnimated, setRankAnimated] = useState(false);
  const submitRequestId = useRef<string | null>(null);
  const reducedMotion = usePrefersReducedMotion();
  const host = session.role === 'host';
  const revealed = event.phase === 'REVEALED';
  const match = competition ? (activeMatch(competition) ?? latestMatch(competition)) : null;
  const players = match
    ? ([
        displayPlayer(competition!, match.players[0]),
        displayPlayer(competition!, match.players[1]),
      ] as [DisplayPlayer, DisplayPlayer])
    : null;
  const rankings = competition ? getRankings(competition) : [];
  const ties = rankings.filter((entry) => entry.requiresTiebreak);
  const tiedIds = useMemo(() => ties.map((entry) => entry.participantId), [competition?.version]);
  const finalIds = competition?.finalRanking ?? competition?.ranking ?? [];
  const horseChallenge = competition?.horseChallenge;
  const finalRows = finalIds
    .map((id, index) => ({
      id,
      rank: index + 1,
      player: competition ? displayPlayer(competition, id) : null,
    }))
    .filter((item): item is { id: ParticipantId; rank: number; player: DisplayPlayer } =>
      Boolean(item.player),
    );
  const completedPreliminary = competition
    ? Object.values(competition.matches).filter(
        (item) => item.type === 'preliminary' && item.status === 'COMPLETED',
      ).length
    : 0;
  const tiebreakMatches = competition
    ? Object.values(competition.matches).filter(
        (item) => item.type === 'tiebreak' && item.status === 'COMPLETED',
      )
    : [];
  const tiebreakEvidence =
    ties.length === 0 ||
    ties.every((entry) =>
      tiebreakMatches.some((item) => item.players.includes(entry.participantId)),
    );
  const canLockRanking =
    completedPreliminary === 4 &&
    !competition?.activeMatchId &&
    rankings.length === 8 &&
    tieOrder.length === 8 &&
    new Set(tieOrder).size === 8 &&
    tiebreakEvidence;
  const preview = players ? previewCards(players, drafts) : null;
  const rounds = match ? matchRounds(match) : [];
  const remaining = match ? 52 - new Set(match.usedCards).size : undefined;

  useEffect(() => {
    if (!match || !players) {
      setDrafts({} as Drafts);
      return;
    }
    setDrafts({ [players[0].id]: emptyDraft(), [players[1].id]: emptyDraft() } as Drafts);
    setCorrectionDrafts({ [players[0].id]: emptyDraft(), [players[1].id]: emptyDraft() } as Drafts);
    submitRequestId.current = null;
    setCorrection(null);
    setCorrectionReason('');
  }, [match?.id, match?.nextRound]);
  useEffect(() => {
    setTieOrder(rankings.map((entry) => entry.participantId));
    setTiePair(ties.length >= 2 ? [ties[0].participantId, ties[1].participantId] : null);
  }, [competition?.version, ties.length]);
  useEffect(() => {
    if (!competition || (competition.status !== 'FINALIZED' && competition.status !== 'AWARDS')) {
      setRankAnimated(false);
      return;
    }
    setRankAnimated(false);
    const timer = window.setTimeout(() => setRankAnimated(true), 20);
    return () => window.clearTimeout(timer);
  }, [competition?.status, competition?.finalRanking?.join('|')]);

  const run = useCallback(async (operation: () => Promise<unknown>) => {
    setBusy(true);
    setLocalError('');
    try {
      await operation();
    } catch (operationError) {
      setLocalError(
        operationError instanceof Error ? operationError.message : '操作沒有完成，請稍後再試。',
      );
    } finally {
      setBusy(false);
    }
  }, []);
  const updateCard = (id: ParticipantId, index: 0 | 1, key: 'rank' | 'suit', value: string) => {
    submitRequestId.current = null;
    setDrafts((previous) => {
      const current = previous[id] ?? emptyDraft();
      const cards = current.cards.map((card, cardIndex) =>
        cardIndex === index ? { ...card, [key]: value } : card,
      ) as [DraftCard, DraftCard];
      return { ...previous, [id]: { ...current, cards } };
    });
  };
  const updateRole = (id: ParticipantId, index: 0 | 1, role: CardRole) => {
    submitRequestId.current = null;
    setDrafts((previous) => {
      const current = previous[id] ?? emptyDraft();
      const cards = current.cards.map((card, cardIndex) =>
        cardIndex === index
          ? { ...card, role }
          : { ...card, role: role === 'point' ? 'suit' : 'point' },
      ) as [DraftCard, DraftCard];
      return { ...previous, [id]: { ...current, cards } };
    });
  };
  const updateCorrectionCard = (
    id: ParticipantId,
    index: 0 | 1,
    key: 'rank' | 'suit',
    value: string,
  ) =>
    setCorrectionDrafts((previous) => {
      const current = previous[id] ?? emptyDraft();
      const cards = current.cards.map((card, cardIndex) =>
        cardIndex === index ? { ...card, [key]: value } : card,
      ) as [DraftCard, DraftCard];
      return { ...previous, [id]: { ...current, cards } } as Drafts;
    });
  const updateCorrectionRole = (id: ParticipantId, index: 0 | 1, role: CardRole) =>
    setCorrectionDrafts((previous) => {
      const current = previous[id] ?? emptyDraft();
      const cards = current.cards.map((card, cardIndex) =>
        cardIndex === index
          ? { ...card, role }
          : { ...card, role: role === 'point' ? 'suit' : 'point' },
      ) as [DraftCard, DraftCard];
      return { ...previous, [id]: { ...current, cards } } as Drafts;
    });
  const openCorrection = (round: MatchRound) => {
    if (!players) return;
    setLocalError('');
    correctionVersion.current = competition?.version ?? null;
    setCorrection(round);
    setCorrectionReason('');
    setCorrectionDrafts({
      [players[0].id]: {
        cards: round.cards[0].map((card, index) => ({
          rank: card.rank,
          suit: card.suit,
          role: card.use ?? (index === 0 ? 'point' : 'suit'),
        })) as [DraftCard, DraftCard],
      },
      [players[1].id]: {
        cards: round.cards[1].map((card, index) => ({
          rank: card.rank,
          suit: card.suit,
          role: card.use ?? (index === 0 ? 'point' : 'suit'),
        })) as [DraftCard, DraftCard],
      },
    } as Drafts);
  };
  const send = (nextCommand: CompetitionCommand) => run(() => onCommand(nextCommand));
  const start = () => {
    if (host && revealed && !busy) void run(onStart);
  };
  const nextMatch = () => {
    if (host && !busy) void send(command('start-next'));
  };
  const submit = () => {
    if (
      !match ||
      !players ||
      !preview?.valid ||
      !preview.cards ||
      !host ||
      busy ||
      match.status === 'COMPLETED'
    )
      return;
    const id = submitRequestId.current ?? newRequestId();
    submitRequestId.current = id;
    void send(
      command('submit-round', {
        matchId: match.id,
        roundNumber: match.nextRound,
        cards: preview.cards,
        requestId: id,
      }),
    );
  };
  const correct = () => {
    if (!match || !players || !correction || !correctionReason.trim() || !host || busy) return;
    if (correctionStale) {
      setLocalError('比賽紀錄已更新，請重新開啟更正。');
      return;
    }
    const correctionPreview = previewCards(players, correctionDrafts);
    if (!correctionPreview.valid || !correctionPreview.cards) {
      setLocalError(correctionPreview.error ?? '請修正更正回合的牌面後再送出。');
      return;
    }
    void run(async () => {
      await onCommand(
        command('correct-round', {
          matchId: match.id,
          roundNumber: correction.roundNumber,
          cards: correctionPreview.cards,
          reason: correctionReason.trim(),
        }),
      );
      setDrafts({ [players[0].id]: emptyDraft(), [players[1].id]: emptyDraft() } as Drafts);
      submitRequestId.current = null;
      setCorrection(null);
      setCorrectionReason('');
    });
  };
  const reshuffle = () => {
    if (match && host && !busy && remaining !== undefined && remaining < 4)
      void send(command('reshuffle', { matchId: match.id }));
  };
  const scheduleTie = () => {
    if (host && tiePair && tiePair[0] !== tiePair[1])
      void send(command('create-tiebreak', { players: tiePair }));
  };
  const confirmRanking = () => {
    if (host && canLockRanking) void send(command('confirm-ranking', { order: tieOrder }));
  };
  const confirmHorse = () => {
    if (!host || busy || horseChallenge || !horseRank) return;
    const rank = HORSE_RANKS.indexOf(horseRank as (typeof HORSE_RANKS)[number]) + 1;
    if (rank >= 1 && rank <= 8) void send(command('horse-draw', { rank }));
  };
  const finalize = () => {
    if (host && !busy) void send(command('finalize'));
  };
  const confirmAwards = () => {
    if (host && !busy) void send(command('awards'));
  };
  const shownError = error || localError;

  if (!competition)
    return (
      <section className="competition-panel panel-card" aria-label="決戰 21 點競賽">
        <PanelHeading status="NOT_STARTED" />
        <div className="competition-empty">
          <div className="competition-empty__icon">
            <Dices size={30} />
          </div>
          <h3>分組揭曉後，決戰 21 點就開桌</h3>
          <p>主持人完成分菜揭曉後，這裡會接續四組實體撲克牌對決。</p>
          {!revealed ? (
            <p className="competition-note">
              <LockKeyhole size={15} /> 請先完成圓桌分菜。
            </p>
          ) : null}
        </div>
        <StartCard host={host} busy={busy} revealed={revealed} created={false} onStart={start} />
        {shownError ? <PanelError message={shownError} /> : null}
      </section>
    );
  return (
    <section
      className="competition-panel panel-card"
      data-competition-status={competition.status}
      aria-label="決戰 21 點競賽"
    >
      <PanelHeading status={competition.status} match={match} completed={completedPreliminary} />
      {shownError ? <PanelError message={shownError} /> : null}
      {competition.status === 'NOT_STARTED' ? (
        <StartCard host={host} busy={busy} revealed={revealed} created onStart={nextMatch} />
      ) : null}
      {competition.status === 'PRELIMINARY' || competition.status === 'HORSE_BATTLE' ? (
        <MatchStage
          match={match}
          host={host}
          busy={busy}
          players={players}
          drafts={drafts}
          preview={preview}
          remaining={remaining}
          onCard={updateCard}
          onRole={updateRole}
          onSubmit={submit}
          onReshuffle={reshuffle}
          rounds={rounds}
          onCorrect={openCorrection}
          onNext={nextMatch}
          horse={horseChallenge ?? null}
          competition={competition}
        />
      ) : null}
      {competition.status === 'TIEBREAK' && match?.status === 'ACTIVE' ? (
        <MatchStage
          match={match}
          host={host}
          busy={busy}
          players={players}
          drafts={drafts}
          preview={preview}
          remaining={remaining}
          onCard={updateCard}
          onRole={updateRole}
          onSubmit={submit}
          onReshuffle={reshuffle}
          rounds={rounds}
          onCorrect={openCorrection}
          onNext={nextMatch}
          horse={horseChallenge ?? null}
          competition={competition}
        />
      ) : null}
      {competition.status === 'TIEBREAK' && match?.status !== 'ACTIVE' ? (
        <TiebreakStage
          competition={competition}
          rankings={rankings}
          tiedIds={tiedIds}
          tieOrder={tieOrder}
          tiePair={tiePair}
          host={host}
          busy={busy}
          onPair={setTiePair}
          onOrder={setTieOrder}
          onSchedule={scheduleTie}
          onConfirm={confirmRanking}
          canConfirm={canLockRanking}
        />
      ) : null}
      {competition.status === 'HORSE_DRAW' ? (
        <>
          <HorseDrawRanking competition={competition} selected={horseRank} />
          <HorseDrawStage
            competition={competition}
            selected={horseRank}
            host={host}
            busy={busy}
            drawn={Boolean(horseChallenge)}
            onSelect={setHorseRank}
            onConfirm={confirmHorse}
          />
        </>
      ) : null}
      {competition.status === 'HORSE_BATTLE' ? (
        <HorseChallengeSummary competition={competition} />
      ) : null}
      {competition.status === 'HORSE_BATTLE' && match?.status === 'COMPLETED' ? (
        <FinalizeCard host={host} busy={busy} horseBattle onFinalize={finalize} />
      ) : null}
      {competition.status === 'FINALIZED' || competition.status === 'AWARDS' ? (
        <>
          <FinalRanking
            rows={finalRows}
            horseId={competition.horseId}
            animate={rankAnimated && !reducedMotion}
          />
          <AwardsStage
            competition={competition}
            rows={finalRows}
            host={host}
            busy={busy}
            confirmed={competition.status === 'AWARDS'}
            onConfirm={confirmAwards}
          />
        </>
      ) : null}
      {competition.status === 'TIEBREAK' && match?.status === 'COMPLETED' && players ? (
        <details className="competition-latest-result" open>
          <summary>
            最近完成：{players[0].name} {match.totals[0]} 分・{players[1].name} {match.totals[1]} 分
          </summary>
          <History
            rounds={rounds}
            players={players}
            host={host && !competition.ranking}
            busy={busy}
            onCorrect={openCorrection}
          />
        </details>
      ) : null}
      <CompletedMatches
        competition={competition}
        currentId={
          ['PRELIMINARY', 'TIEBREAK', 'HORSE_BATTLE'].includes(competition.status)
            ? match?.id
            : undefined
        }
      />
      <RulesCard />
      <Modal
        open={Boolean(correction)}
        onClose={() => !busy && setCorrection(null)}
        size="large"
        title="更正已保存回合"
        eyebrow="主持人稽核"
      >
        <div className="competition-correction-modal">
          <div className="competition-correction-modal__notice">
            <AlertTriangle size={18} />
            <span>更正會由後端重新計算積分，並留下稽核紀錄。請填寫原因。</span>
          </div>
          {localError ? <PanelError message={localError} /> : null}
          {correctionStale && !busy ? (
            <p role="alert" data-stale-correction>
              其他裝置已更新比賽紀錄，請關閉視窗後重新開啟更正。
            </p>
          ) : null}
          <p className="competition-correction-modal__round">
            第 {correction?.roundNumber ?? '—'} 回合
          </p>
          {players ? (
            <div className="competition-correction-cards">
              {players.map((player) => (
                <PlayerEntry
                  key={player.id}
                  player={player}
                  draft={correctionDrafts[player.id] ?? emptyDraft()}
                  host
                  busy={busy}
                  onCard={updateCorrectionCard}
                  onRole={updateCorrectionRole}
                />
              ))}
            </div>
          ) : null}
          <label
            className="competition-field competition-field--wide"
            htmlFor="competition-correction-reason"
          >
            <span>
              更正原因 <b aria-hidden="true">＊</b>
            </span>
            <textarea
              id="competition-correction-reason"
              data-correction-reason
              disabled={busy}
              maxLength={1000}
              value={correctionReason}
              onChange={(event) => setCorrectionReason(event.target.value)}
              placeholder="例如：翻牌時將紅心 8 誤記成紅心 9"
              rows={4}
            />
          </label>
          <div className="modal__actions">
            <button
              className="button button--ghost"
              disabled={busy}
              onClick={() => setCorrection(null)}
              type="button"
            >
              取消
            </button>
            <button
              className="button button--primary"
              data-confirm-correction
              disabled={busy || !correctionReason.trim() || correctionStale}
              onClick={correct}
              type="button"
            >
              {busy ? '送出中…' : '送出更正'}
            </button>
          </div>
        </div>
      </Modal>
    </section>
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
          <p>實體牌面輸入・自動計分・即時同步</p>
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
          <h3>{created ? '本輪競賽已建立' : '四組初賽已準備好'}</h3>
          <p>
            {created
              ? '競賽資料已建立，主持人可開始第一組黑熊組對決。'
              : '建立後將鎖定本輪分組。每組從 0 分開始，由主持人記錄現場翻開的實體牌。'}
          </p>
        </div>
      </div>
      {host ? (
        <button
          className="button button--primary"
          data-start-next={created ? true : undefined}
          data-start-competition={!created ? true : undefined}
          disabled={!revealed || busy}
          onClick={onStart}
          type="button"
        >
          {busy
            ? '處理中…'
            : !revealed
              ? '等待分組揭曉'
              : created
                ? '開始黑熊組初賽'
                : '建立本輪競賽'}
        </button>
      ) : (
        <p className="competition-note">
          <Clock3 size={15} /> 等待主持人啟動競賽
        </p>
      )}
      {!revealed ? (
        <p className="competition-lock-note">
          <LockKeyhole size={14} /> 分組結果揭曉後，主持人才能開始初賽。
        </p>
      ) : null}
    </div>
  );
}

interface MatchStageProps {
  match: Match | null;
  host: boolean;
  busy: boolean;
  players: [DisplayPlayer, DisplayPlayer] | null;
  drafts: Drafts;
  preview: Preview | null;
  remaining?: number;
  onCard: (id: ParticipantId, index: 0 | 1, key: 'rank' | 'suit', value: string) => void;
  onRole: (id: ParticipantId, index: 0 | 1, role: CardRole) => void;
  onSubmit: () => void;
  onReshuffle: () => void;
  rounds: MatchRound[];
  onCorrect: (round: MatchRound) => void;
  onNext: () => void;
  horse: Competition['horseChallenge'];
  competition: Competition;
}
function MatchStage({
  match,
  host,
  busy,
  players,
  drafts,
  preview,
  remaining,
  onCard,
  onRole,
  onSubmit,
  onReshuffle,
  rounds,
  onCorrect,
  onNext,
  horse,
  competition,
}: MatchStageProps) {
  if (!match || !players || !preview)
    return (
      <div className="competition-empty competition-empty--compact">
        <UsersRound size={25} />
        <p>等待目前對決帶入兩位參賽者。</p>
      </div>
    );
  const isHorse = match.type === 'horse';
  const isTiebreak = match.type === 'tiebreak';
  const done = match.status === 'COMPLETED';
  const inputHost = host && !done;
  const target = isHorse && horse ? displayPlayer(competition, horse.targetId) : null;
  const title = isHorse
    ? '黑馬挑戰賽'
    : isTiebreak
      ? '同分加賽'
      : `${groupName(match.groupId ?? players[0].groupId)}・實體牌對決`;
  return (
    <div className="competition-stage competition-stage--match">
      {isHorse ? (
        <div className="competition-horse-banner">
          <MascotSprite group="dark_horse" />
          <span>
            <b>{players[0].name}</b> 挑戰 <b>{target?.name ?? '指定名次'}</b>・雙方從 0 分開始
          </span>
        </div>
      ) : null}
      <div className="competition-match-heading">
        <div>
          <p className="section-eyebrow">
            <UsersRound size={13} />{' '}
            {isHorse ? 'FINAL CHALLENGE' : isTiebreak ? 'TIEBREAK MATCH' : 'PHYSICAL CARD MATCH'}
          </p>
          <h3>{title}</h3>
          <p>
            第 {done ? match.currentRound : match.nextRound} 回合・任一方累積達到或超過 21 分即結束
          </p>
        </div>
        <span className="competition-round-badge">
          ROUND {done ? match.currentRound : match.nextRound}
        </span>
      </div>
      <div className="competition-scoreboard" aria-label="雙方累積積分">
        {players.map((player, index) => (
          <ScoreCard
            key={player.id}
            player={player}
            score={match.totals[index]}
            side={index ? 'second' : 'first'}
          />
        ))}
      </div>
      <div className="competition-round-workspace">
        <div className="competition-card-entry">
          <div className="competition-subheading">
            <div>
              <h4>{inputHost ? '輸入本回合實體牌' : '本回合實體牌'}</h4>
              <p>
                {inputHost
                  ? '每位參賽者各兩張牌；每張牌只能指定一種用途。'
                  : '由主持人翻牌後輸入，參賽者僅能查看。'}
              </p>
            </div>
            <span className="competition-physical-tag">
              <ShieldCheck size={14} /> 實體牌
            </span>
          </div>
          <div className="competition-player-cards">
            {players.map((player) => (
              <PlayerEntry
                key={player.id}
                player={player}
                draft={drafts[player.id] ?? emptyDraft()}
                host={inputHost}
                busy={busy}
                onCard={onCard}
                onRole={onRole}
              />
            ))}
          </div>
          {inputHost ? (
            <PreviewCard match={match} preview={preview} busy={busy} onSubmit={onSubmit} />
          ) : (
            <div className="competition-readonly-note">
              <LockKeyhole size={15} />{' '}
              {done
                ? '這場對決已完成，以下牌面與積分為唯讀紀錄。'
                : '參賽者畫面為唯讀，請看主持人確認後的回合結果。'}
            </div>
          )}
        </div>
        <div className="competition-deck-card panel-card">
          <div className="competition-subheading">
            <div>
              <h4>實體牌堆</h4>
              <p>每回合使用四張不同牌</p>
            </div>
            <Dices size={21} />
          </div>
          <div className="competition-deck-count">
            <b>{remaining === undefined ? '—' : remaining}</b>
            <span>張剩餘</span>
          </div>
          {remaining !== undefined && remaining < 4 ? (
            <button
              className="button button--ghost button--full"
              data-reshuffle-deck
              disabled={!inputHost || busy}
              onClick={onReshuffle}
              type="button"
            >
              <RefreshCw size={16} /> 主持人確認重新洗牌
            </button>
          ) : (
            <p className="competition-deck-note">
              {remaining === undefined
                ? '等待牌堆狀態同步。'
                : `剩餘 ${remaining} 張，至少四張才可進行下一回合。`}
            </p>
          )}
          {!host ? (
            <p className="competition-deck-note">
              <LockKeyhole size={13} /> 僅主持人可記錄洗牌事件
            </p>
          ) : null}
        </div>
      </div>
      <History
        rounds={rounds}
        players={players}
        host={host && !competition.finalRanking && (!competition.ranking || isHorse)}
        busy={busy}
        onCorrect={onCorrect}
      />
      {done ? (
        <div className="competition-complete-note">
          <Check size={17} /> 這場對決已鎖定
        </div>
      ) : null}
      {done && host && competition.status === 'PRELIMINARY' ? (
        <button
          className="button button--primary competition-next-match"
          data-start-next
          onClick={onNext}
          disabled={busy}
          type="button"
        >
          {busy ? '切換中…' : '開始下一組初賽'}
        </button>
      ) : null}
    </div>
  );
}
function ScoreCard({
  player,
  score,
  side,
}: {
  player: DisplayPlayer;
  score: number;
  side: 'first' | 'second';
}) {
  const progress = Math.min(100, (score / 21) * 100);
  return (
    <article className={`competition-score-card competition-score-card--${side}`}>
      <div className="competition-score-card__person">
        <span
          className="competition-player-avatar"
          style={{ '--player-color': groupColor(player.groupId) } as CSSProperties}
        >
          {player.name.slice(0, 1)}
        </span>
        <div>
          <b>{player.name}</b>
          <small>{groupName(player.groupId)}</small>
        </div>
      </div>
      <div className="competition-score-card__score">
        <strong>{score}</strong>
        <span>/ 21</span>
      </div>
      <div className="competition-score-track" aria-label={`${player.name} 21 分進度`}>
        <span style={{ width: `${progress}%` }} />
      </div>
      <p>{score >= 21 ? '已達標，對決結束' : `距離 21 分還差 ${Math.max(0, 21 - score)} 分`}</p>
    </article>
  );
}
function PlayerEntry({
  player,
  draft,
  host,
  busy,
  onCard,
  onRole,
}: {
  player: DisplayPlayer;
  draft: Draft;
  host: boolean;
  busy: boolean;
  onCard: MatchStageProps['onCard'];
  onRole: MatchStageProps['onRole'];
}) {
  return (
    <fieldset
      className="competition-player-entry"
      data-card-player={player.id}
      disabled={!host || busy}
    >
      <legend>
        <span className="competition-player-entry__avatar">{player.name.slice(0, 1)}</span>
        <span>{player.name}</span>
        <small>兩張實體牌</small>
      </legend>
      {draft.cards.map((card, index) => (
        <div
          className="competition-physical-card"
          data-card-slot={`${player.id}-${index + 1}`}
          key={`${player.id}-${index}`}
        >
          <div className="competition-physical-card__heading">
            <b>第 {index + 1} 張</b>
            <span className="competition-card-kind">
              {card.role === 'point' ? '點數牌' : '花色牌'}
            </span>
          </div>
          <div className="competition-select-row">
            <label>
              <span>牌面</span>
              <select
                aria-label={`${player.name} 第${index + 1}張牌面`}
                data-card-rank={player.id}
                value={card.rank}
                onChange={(event) => onCard(player.id, index as 0 | 1, 'rank', event.target.value)}
              >
                <option value="">選牌面</option>
                {RANK_OPTIONS.map((rank) => (
                  <option key={String(rank)} value={String(rank)}>
                    {rank}
                    {rank === 'A' || ['J', 'Q', 'K'].includes(String(rank))
                      ? `（${rank === 'A' ? 1 : rank === 'J' ? 11 : rank === 'Q' ? 12 : 13}）`
                      : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>花色</span>
              <select
                aria-label={`${player.name} 第${index + 1}張花色`}
                data-card-suit={player.id}
                value={card.suit}
                onChange={(event) => onCard(player.id, index as 0 | 1, 'suit', event.target.value)}
              >
                <option value="">選花色</option>
                {SUIT_OPTIONS.map((suit) => (
                  <option key={suit.value} value={suit.value}>
                    {suit.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div
            className="competition-role-picker"
            role="group"
            aria-label={`${player.name} 第${index + 1}張牌用途`}
          >
            <span>用途</span>
            <button
              aria-pressed={card.role === 'point'}
              className={card.role === 'point' ? 'is-selected' : ''}
              data-card-role={`${player.id}-${index + 1}-point`}
              onClick={() => onRole(player.id, index as 0 | 1, 'point')}
              type="button"
            >
              點數牌
            </button>
            <button
              aria-pressed={card.role === 'suit'}
              className={card.role === 'suit' ? 'is-selected' : ''}
              data-card-role={`${player.id}-${index + 1}-suit`}
              onClick={() => onRole(player.id, index as 0 | 1, 'suit')}
              type="button"
            >
              花色牌
            </button>
          </div>
        </div>
      ))}
    </fieldset>
  );
}
function PreviewCard({
  match,
  preview,
  busy,
  onSubmit,
}: {
  match: Match;
  preview: Preview;
  busy: boolean;
  onSubmit: () => void;
}) {
  const winnerIndex = preview.score.pointWinner;
  const winnerName =
    winnerIndex === null
      ? undefined
      : PARTICIPANTS.find((participant) => participant.id === match.players[winnerIndex])?.name;
  return (
    <div
      className={`competition-round-preview${preview.valid ? ' is-ready' : ''}`}
      data-round-preview
      aria-live="polite"
    >
      <div className="competition-round-preview__heading">
        <span>
          <ClipboardCheck size={17} /> 本回合計分預覽
        </span>
        <small>尚未保存</small>
      </div>
      {preview.valid ? (
        <div className="competition-round-preview__result">
          <div>
            <b>
              {winnerName
                ? `${winnerName} 取得 ${preview.score.roundScores[winnerIndex ?? 0]} 分`
                : '點數平手・雙方 0 分'}
            </b>
            <span>
              點數差 {preview.score.pointDifference}・花色倍率 ×{preview.score.multiplier}
            </span>
          </div>
          <strong>+{Math.max(...preview.score.roundScores)}</strong>
        </div>
      ) : (
        <p className="competition-validation">
          <AlertTriangle size={15} /> {preview.error}
        </p>
      )}
      <button
        className="button button--primary button--full"
        data-confirm-round
        disabled={!preview.valid || busy}
        onClick={onSubmit}
        type="button"
      >
        {busy ? '保存中…' : `確認第 ${match.nextRound} 回合計分`}
      </button>
    </div>
  );
}
function History({
  rounds,
  players,
  host,
  busy = false,
  onCorrect,
}: {
  rounds: MatchRound[];
  players: [DisplayPlayer, DisplayPlayer];
  host: boolean;
  busy?: boolean;
  onCorrect: (round: MatchRound) => void;
}) {
  return (
    <section className="competition-history" aria-label="已保存回合紀錄">
      <div className="competition-subheading">
        <div>
          <h4>已保存回合</h4>
          <p>每回合牌面與積分均可追溯</p>
        </div>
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
                    ? '點數平手・雙方 0 分，不計花色倍率'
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
                {round.correctionReason ? (
                  <small className="competition-history-correction">
                    已更正：{round.correctionReason}
                  </small>
                ) : null}
              </div>
              {host ? (
                <button
                  aria-label={`更正第 ${round.roundNumber} 回合`}
                  className="icon-button competition-history-edit"
                  disabled={busy}
                  data-correct-round={round.roundNumber}
                  onClick={() => onCorrect(round)}
                  type="button"
                >
                  <FilePenLine size={17} />
                </button>
              ) : null}
            </article>
          ))}
        </div>
      ) : (
        <div className="competition-history-empty">
          <Clock3 size={16} /> 尚未保存回合，等待主持人翻牌。
        </div>
      )}
    </section>
  );
}

function HorseDrawStage({
  competition,
  selected,
  host,
  busy,
  drawn,
  onSelect,
  onConfirm,
}: {
  competition: Competition;
  selected: string;
  host: boolean;
  busy: boolean;
  drawn: boolean;
  onSelect: (value: string) => void;
  onConfirm: () => void;
}) {
  const horseName =
    PARTICIPANTS.find((participant) => participant.id === competition.horseId)?.name ?? '黑馬';
  return (
    <section className="competition-stage competition-stage--horse-draw">
      <div className="competition-stage-heading">
        <div>
          <p className="section-eyebrow">
            <Sparkles size={13} /> PHYSICAL HORSE DRAW
          </p>
          <h3>黑馬抽取挑戰名次</h3>
          <p>現場使用同一花色的 A～8 實體牌；網站只記錄主持人確認的結果。</p>
        </div>
        <MascotSprite group="dark_horse" />
      </div>
      <div className="competition-horse-draw-layout">
        <div className="competition-horse-card">
          <MascotSprite group="dark_horse" />
          <b>{horseName}</b>
          <span>唯一一次挑戰機會</span>
        </div>
        <div className="competition-horse-rank-picker">
          <div className="competition-horse-rank-grid">
            {HORSE_RANKS.map((rank, index) => (
              <button
                aria-pressed={selected === rank}
                className={`${selected === rank ? 'is-selected ' : ''}${drawn ? 'is-locked' : ''}`}
                data-horse-rank-card={rank}
                disabled={!host || busy || drawn}
                key={rank}
                onClick={() => onSelect(rank)}
                type="button"
              >
                <b>{rank}</b>
                <small>第 {index + 1} 名</small>
              </button>
            ))}
          </div>
          <div className="competition-horse-draw-confirm">
            <label>
              <span>主持人記錄實體抽中牌面</span>
              <select
                aria-label="實體抽中挑戰名次"
                data-horse-rank-select
                disabled={!host || busy || drawn}
                value={selected}
                onChange={(event) => onSelect(event.target.value)}
              >
                <option value="">請選 A～8</option>
                {HORSE_RANKS.map((rank, index) => (
                  <option key={rank} value={rank}>
                    {rank}・挑戰第 {index + 1} 名
                  </option>
                ))}
              </select>
            </label>
            <button
              className="button button--primary"
              data-confirm-horse-draw
              disabled={!host || busy || drawn || !selected}
              onClick={onConfirm}
              type="button"
            >
              {drawn ? (
                <>
                  <Check size={15} /> 實體抽牌已鎖定
                </>
              ) : busy ? (
                '確認中…'
              ) : (
                '確認實體抽牌'
              )}
            </button>
          </div>
          {drawn ? (
            <p className="competition-resolved-note">
              <Check size={16} /> 黑馬挑戰名次已確認，不能重新抽牌。
            </p>
          ) : (
            <p className="competition-note">
              <LockKeyhole size={14} /> 必須由主持人明確確認一次，不能由系統代抽。
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
function FinalRanking({
  rows,
  horseId,
  animate,
}: {
  rows: { id: ParticipantId; rank: number; player: DisplayPlayer }[];
  horseId: ParticipantId;
  animate: boolean;
}) {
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
          <p>九人名次已確認，黑馬挑戰結果已納入排名。</p>
        </div>
        <Trophy size={28} />
      </div>
      <div className="competition-final-ranking" data-final-ranking>
        {Array.from({ length: 9 }, (_, index) => rows[index] ?? null).map((row, index) => (
          <article
            className={`competition-final-row${row?.id === horseId ? ' is-horse' : ''}`}
            data-final-rank={index + 1}
            key={row?.id ?? `final-empty-${index}`}
          >
            <span className="competition-final-rank-number">{index + 1}</span>
            {row ? (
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
  horseBattle,
  onFinalize,
}: {
  host: boolean;
  busy: boolean;
  horseBattle?: boolean;
  onFinalize: () => void;
}) {
  return (
    <div className="competition-finalize-card">
      <div>
        <ClipboardCheck size={19} />
        <div>
          <b>{horseBattle ? '黑馬挑戰已完成' : '八人排名已完成'}</b>
          <span>
            {horseBattle
              ? '確認後將進入九人最終排名與固定獎項對應。'
              : '確認後將進入九人最終排名與固定獎項對應。'}
          </span>
        </div>
      </div>
      {host ? (
        <button
          className="button button--primary"
          data-finalize-rankings
          disabled={busy}
          onClick={onFinalize}
          type="button"
        >
          {busy ? '整理中…' : '確認最終排名'}
        </button>
      ) : (
        <span className="competition-note">
          <Clock3 size={14} /> 等待主持人確認
        </span>
      )}
    </div>
  );
}
function AwardsStage({
  competition,
  rows,
  host,
  busy,
  confirmed,
  onConfirm,
}: {
  competition: Competition;
  rows: { id: ParticipantId; rank: number; player: DisplayPlayer }[];
  host: boolean;
  busy: boolean;
  confirmed: boolean;
  onConfirm: () => void;
}) {
  const awards = AWARD_DEFAULTS.map((fallback) => {
    const supplied = competition.awards?.find((award) => award.rank === fallback.rank);
    const winner = supplied
      ? PARTICIPANTS.find((participant) => participant.id === supplied.participantId)?.name
      : rows.find((row) => row.rank === fallback.rank)?.player.name;
    return {
      ...fallback,
      name: supplied?.name ?? fallback.name,
      amount: supplied ? supplied.amount : fallback.amount,
      description: supplied?.description ?? fallback.description,
      winner,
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
            <ShieldCheck size={16} /> 請主持人核對九位姓名與獎項後確認頒獎結果。
          </p>
          <button
            className="button button--primary"
            data-confirm-awards
            disabled={busy}
            onClick={onConfirm}
            type="button"
          >
            {busy ? '確認中…' : '確認頒獎結果'}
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

function RulesCard() {
  return (
    <details className="competition-rules-card">
      <summary>
        <span>
          <Sparkles size={15} /> 計分方式
        </span>
        <span className="competition-rules-chevron">⌄</span>
      </summary>
      <div className="competition-rules-grid">
        <p>
          <b>A=1、J=11、Q=12、K=13</b>
          <span>點數較高者取得得分資格。</span>
        </p>
        <p>
          <b>♠ ＞ ♥ ＞ ♦ ＞ ♣</b>
          <span>比較花色倍率：×2、×1、×0.5。</span>
        </p>
        <p>
          <b>差額 × 倍率，無條件捨去</b>
          <span>任一方累積 ≥ 21 分即獲勝。</span>
        </p>
        <p>
          <b>四張實體牌・不足四張才洗牌</b>
          <span>網站不代抽牌，只記錄現場翻牌。</span>
        </p>
      </div>
    </details>
  );
}

function CompletedMatches({
  competition,
  currentId,
}: {
  competition: Competition;
  currentId?: string;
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
function TiebreakStage({
  competition,
  rankings,
  tiedIds,
  tieOrder,
  tiePair,
  host,
  busy,
  onPair,
  onOrder,
  onSchedule,
  onConfirm,
  canConfirm,
}: {
  competition: Competition;
  rankings: RankingEntry[];
  tiedIds: ParticipantId[];
  tieOrder: ParticipantId[];
  tiePair: [ParticipantId, ParticipantId] | null;
  host: boolean;
  busy: boolean;
  onPair: (value: [ParticipantId, ParticipantId] | null) => void;
  onOrder: (value: ParticipantId[]) => void;
  onSchedule: () => void;
  onConfirm: () => void;
  canConfirm: boolean;
}) {
  const tied = rankings.filter((entry) => tiedIds.includes(entry.participantId));
  const scoreById = new Map(rankings.map((entry) => [entry.participantId, entry.score]));
  const selectedA = tiePair?.[0] ?? tied[0]?.participantId;
  const selectedScore = selectedA ? scoreById.get(selectedA) : undefined;
  const opponents = tied.filter(
    (entry) => entry.score === selectedScore && entry.participantId !== selectedA,
  );
  const selectedB = tiePair?.[1];
  const validPair = Boolean(
    selectedA && selectedB && opponents.some((entry) => entry.participantId === selectedB),
  );
  const name = (id: ParticipantId) => displayPlayer(competition, id).name;
  const played = (id: ParticipantId) =>
    Object.values(competition.matches).some(
      (match) =>
        match.type === 'tiebreak' && match.status === 'COMPLETED' && match.players.includes(id),
    );
  return (
    <section className="competition-stage competition-stage--ranking">
      <div className="competition-stage-heading">
        <div>
          <p className="section-eyebrow">
            <Trophy size={13} /> CROSS-GROUP LEADERBOARD
          </p>
          <h3>八人積分排行榜</h3>
          <p>依初賽個人積分排序；同分群由主持人安排加賽並確認順序。</p>
        </div>
        <span className="competition-readonly-pill">
          <UsersRound size={14} /> 全員可查看
        </span>
      </div>
      <div className="competition-leaderboard" role="table" aria-label="八人積分排行榜">
        {rankings.map((entry) => (
          <div className="competition-leaderboard-row" key={entry.participantId} role="row">
            <span className="competition-rank-number">{entry.rank}</span>
            <span
              className="competition-rank-avatar"
              style={{ '--rank-color': groupColor(entry.groupId) } as CSSProperties}
            >
              {name(entry.participantId).slice(0, 1)}
            </span>
            <span className="competition-rank-person">
              <b>{name(entry.participantId)}</b>
              <small>{groupName(entry.groupId)}</small>
            </span>
            <strong className="competition-rank-score">
              {entry.score}
              <small>分</small>
            </strong>
            <span className="competition-rank-state">
              {entry.tied
                ? played(entry.participantId)
                  ? '已加賽・待確認'
                  : '同分待加賽'
                : '待確認'}
            </span>
          </div>
        ))}
      </div>
      {tied.length ? (
        <div className="competition-tiebreaks">
          <div className="competition-subheading">
            <div>
              <h4>主持人安排同分加賽</h4>
              <p>可選擇任何同分群。三人以上的賽程及完整名次由主持人依現場結果確認。</p>
            </div>
            <ShieldCheck size={19} />
          </div>
          {host ? (
            <article className="competition-tiebreak-card" data-tiebreak-score={selectedScore}>
              <div className="competition-tiebreak-pair">
                <label>
                  <span>對戰者 A</span>
                  <select
                    data-tiebreak-player-a
                    disabled={busy}
                    value={selectedA ?? ''}
                    onChange={(event) => {
                      const first = event.target.value as ParticipantId;
                      const next = tied.find(
                        (entry) =>
                          entry.participantId !== first && entry.score === scoreById.get(first),
                      );
                      if (next) onPair([first, next.participantId]);
                    }}
                  >
                    {tied.map((entry) => (
                      <option key={entry.participantId} value={entry.participantId}>
                        {name(entry.participantId)}・{entry.score} 分
                      </option>
                    ))}
                  </select>
                </label>
                <span className="competition-vs">VS</span>
                <label>
                  <span>對戰者 B</span>
                  <select
                    data-tiebreak-player-b
                    disabled={busy}
                    value={selectedB ?? ''}
                    onChange={(event) => {
                      if (selectedA) onPair([selectedA, event.target.value as ParticipantId]);
                    }}
                  >
                    {opponents.map((entry) => (
                      <option key={entry.participantId} value={entry.participantId}>
                        {name(entry.participantId)}・{entry.score} 分
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <button
                className="button button--ghost"
                data-schedule-tiebreak
                disabled={busy || !validPair}
                onClick={onSchedule}
                type="button"
              >
                <Dices size={15} /> 安排這場加賽
              </button>
            </article>
          ) : (
            <p className="competition-readonly-note">等待主持人安排加賽並確認名次。</p>
          )}
        </div>
      ) : (
        <p className="competition-resolved-note">
          <Check size={16} /> 八人積分皆不同，核對後即可確認排名。
        </p>
      )}
      {host ? (
        <div className="competition-tiebreak-order">
          <h4>確認八人完整名次</h4>
          <p>只可調整同分者的順序；確認後將鎖定排名，進入黑馬抽牌。</p>
          {tieOrder.map((id, index) => (
            <label key={index}>
              <span>第 {index + 1} 名</span>
              <select
                data-ranking-order={index + 1}
                disabled={busy}
                value={id}
                onChange={(event) => {
                  const next = [...tieOrder];
                  const other = next.indexOf(event.target.value as ParticipantId);
                  if (other < 0) return;
                  [next[index], next[other]] = [next[other], next[index]];
                  onOrder(next);
                }}
              >
                {rankings
                  .filter((entry) => entry.score === scoreById.get(id))
                  .map((entry) => (
                    <option key={entry.participantId} value={entry.participantId}>
                      {name(entry.participantId)}
                    </option>
                  ))}
              </select>
            </label>
          ))}
          <button
            className="button button--primary"
            data-confirm-ranking
            disabled={busy || !canConfirm}
            onClick={onConfirm}
            type="button"
          >
            <Check size={15} /> 鎖定八人排名
          </button>
          {!canConfirm ? (
            <p className="competition-note">請先完成所有同分者的必要加賽，再確認名次。</p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function HorseDrawRanking({
  competition,
  selected,
}: {
  competition: Competition;
  selected: string;
}) {
  const ranking = competition.ranking ?? [];
  const targetId = selected
    ? ranking[HORSE_RANKS.indexOf(selected as (typeof HORSE_RANKS)[number])]
    : undefined;
  const targetName = targetId
    ? PARTICIPANTS.find((participant) => participant.id === targetId)?.name
    : undefined;
  return (
    <div className="competition-horse-ranking-board" data-horse-ranking-board>
      <div>
        <p className="section-eyebrow">
          <Trophy size={13} /> LOCKED RANK NAMES
        </p>
        <h4>黑馬抽牌前的第 1～8 名</h4>
        <p>抽到的實體牌只會對應這份已確認排名。</p>
      </div>
      <div className="competition-horse-ranking-list">
        {Array.from({ length: 8 }, (_, index) => {
          const id = ranking[index];
          const name = id
            ? (PARTICIPANTS.find((participant) => participant.id === id)?.name ?? id)
            : '等待排名';
          return (
            <span
              className={selected === HORSE_RANKS[index] ? 'is-selected' : ''}
              data-horse-ranking-rank={index + 1}
              key={id ?? index}
            >
              <b>{HORSE_RANKS[index]}</b>
              <small>第 {index + 1} 名</small>
              <strong>{name}</strong>
            </span>
          );
        })}
      </div>
      {selected ? (
        <div className="competition-horse-target-preview" data-horse-target-preview>
          <Sparkles size={15} /> 抽中 <b>{selected}</b>，挑戰第{' '}
          {HORSE_RANKS.indexOf(selected as (typeof HORSE_RANKS)[number]) + 1} 名：
          <strong>{targetName ?? '等待排名同步'}</strong>
        </div>
      ) : (
        <p className="competition-note">
          <LockKeyhole size={14} /> 選擇實體牌面後，這裡會顯示指定挑戰者。
        </p>
      )}
    </div>
  );
}

function HorseChallengeSummary({ competition }: { competition: Competition }) {
  const challenge = competition.horseChallenge;
  if (!challenge) return null;
  const targetName =
    PARTICIPANTS.find((participant) => participant.id === challenge.targetId)?.name ??
    challenge.targetId;
  return (
    <div className="competition-horse-challenge-summary">
      <MascotSprite group="dark_horse" />
      <span>
        實體抽中第 <b>{challenge.rank} 名</b>・黑馬挑戰 <strong>{targetName}</strong>
      </span>
    </div>
  );
}
