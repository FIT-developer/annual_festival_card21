import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import {
  AlertTriangle,
  Check,
  ClipboardCheck,
  Clock3,
  Coins,
  Crown,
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
  rankings as getRankings,
  type Card,
  type Competition,
  type CompetitionCommand,
  type Match,
  type MatchRound,
  type RankingEntry,
  type Suit,
} from '../../shared/competition';
import { MascotSprite } from './TableScene';
import type { GameClient } from '../services/game-client';
import OnlineMatch from './OnlineMatch';
import { OnlineHorseDraw } from './OnlineHorseDraw';
import { usePrefersReducedMotion } from './animation';

export interface CompetitionPanelProps {
  competition: Competition | null;
  event: EventSnapshot;
  session: Session;
  client: GameClient;
  onStart: () => Promise<unknown>;
  onCommand: (command: CompetitionCommand) => Promise<unknown>;
  error?: string;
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
}: CompetitionPanelProps) {
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  const [tieOrder, setTieOrder] = useState<ParticipantId[]>([]);
  const [tiePair, setTiePair] = useState<[ParticipantId, ParticipantId] | null>(null);
  const [rankAnimated, setRankAnimated] = useState(false);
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
  const rankings = competition ? getRankings(competition) : [];
  const ties = rankings.filter((entry) => entry.requiresTiebreak);
  const tiedIds = ties.map((entry) => entry.participantId);
  const completedPreliminary = competition
    ? Object.values(competition.matches).filter(
        (item) => item.type === 'preliminary' && item.status === 'COMPLETED',
      ).length
    : 0;
  const tiebreaks = competition
    ? Object.values(competition.matches).filter(
        (item) => item.type === 'tiebreak' && item.status === 'COMPLETED',
      )
    : [];
  const evidence =
    !ties.length ||
    ties.every((entry) => tiebreaks.some((item) => item.players.includes(entry.participantId)));
  const canConfirm =
    completedPreliminary === 4 &&
    !competition?.activeMatchId &&
    tieOrder.length === 8 &&
    new Set(tieOrder).size === 8 &&
    evidence;
  const finalRows = (competition?.finalRanking ?? []).map((id, index) => ({
    id,
    rank: index + 1,
    player: displayPlayer(competition!, id),
  }));

  useEffect(() => {
    setTieOrder(rankings.map((entry) => entry.participantId));
    setTiePair(ties.length >= 2 ? [ties[0].participantId, ties[1].participantId] : null);
  }, [competition?.version]);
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
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : '操作未完成，請稍後再試。');
    } finally {
      setBusy(false);
    }
  }, []);
  const send = (command: CompetitionCommand) => {
    if (host && !busy) void run(() => onCommand(command));
  };
  const nextMatch = () => send({ type: 'start-next' });
  const start = () => {
    if (host && revealed && !busy) void run(onStart);
  };
  const shownError = error || localError;

  if (!competition)
    return (
      <section className="competition-panel panel-card" aria-label="決戰 21 點競賽">
        <PanelHeading status="NOT_STARTED" />
        <StartCard host={host} busy={busy} revealed={revealed} created={false} onStart={start} />
        {shownError ? <PanelError message={shownError} /> : null}
      </section>
    );
  const showMatch =
    competition.status === 'PRELIMINARY' ||
    competition.status === 'HORSE_BATTLE' ||
    (competition.status === 'TIEBREAK' && match?.status === 'ACTIVE');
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
      {showMatch ? (
        <OnlineMatch
          competition={competition}
          session={session}
          client={client}
          onNext={nextMatch}
          busy={busy}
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
          onSchedule={() => {
            if (tiePair) send({ type: 'create-tiebreak', players: tiePair });
          }}
          onConfirm={() => {
            if (canConfirm) send({ type: 'confirm-ranking', order: tieOrder });
          }}
          canConfirm={canConfirm}
        />
      ) : null}
      {competition.status === 'HORSE_DRAW' ? (
        <OnlineHorseDraw competition={competition} session={session} client={client} />
      ) : null}
      {competition.status === 'HORSE_BATTLE' && match?.status === 'COMPLETED' ? (
        <FinalizeCard
          host={host}
          busy={busy}
          horseBattle
          onFinalize={() => send({ type: 'finalize' })}
        />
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
            onConfirm={() => send({ type: 'awards' })}
          />
        </>
      ) : null}
      {competition.status === 'TIEBREAK' && match?.status === 'COMPLETED' && players ? (
        <details className="competition-latest-result" open>
          <summary>
            最近完成：{players[0].name} {match.totals[0]} 分・{players[1].name} {match.totals[1]} 分
          </summary>
          <History rounds={matchRounds(match)} players={players} />
        </details>
      ) : null}
      <CompletedMatches
        competition={competition}
        currentId={showMatch || competition.status === 'TIEBREAK' ? match?.id : undefined}
      />
      <RulesCard />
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
          <p>線上發牌・自行選牌・即時計分</p>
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
}: {
  rounds: MatchRound[];
  players: [DisplayPlayer, DisplayPlayer];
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
          <b>52 張線上牌・不足四張再洗牌</b>
          <span>由主持人發牌與洗牌，保留累積積分。</span>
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
