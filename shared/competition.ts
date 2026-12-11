import {
  GROUPS,
  PARTICIPANTS,
  type EventSnapshot,
  type GroupId,
  type ParticipantId,
  validateAssignments,
} from './domain';

/** The four fixed preliminary groups.  The order is part of the game rules. */
export const PRELIMINARY_GROUPS = ['bear', 'carp', 'plum', 'bubble_tea'] as const;
export const MAX_COMPETITION_BYTES = 512 * 1024;
export const MAX_ROUNDS_PER_MATCH = 256;
export const MAX_MATCHES = 64;

export type CompetitionStatus =
  | 'NOT_STARTED'
  | 'PRELIMINARY'
  | 'TIEBREAK'
  | 'HORSE_DRAW'
  | 'HORSE_BATTLE'
  | 'FINALIZED'
  | 'AWARDS';

export type MatchType = 'preliminary' | 'tiebreak' | 'horse';
export type MatchStatus = 'PENDING' | 'ACTIVE' | 'COMPLETED';

/** Readable suit names plus unicode aliases accepted at the runtime boundary. */
export type Suit = 'clubs' | 'diamonds' | 'hearts' | 'spades' | '♣' | '♦' | '♥' | '♠';

export type CardRank = 'A' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K';

export interface Card {
  rank: CardRank | number;
  suit: Suit;
  /** Optional metadata is accepted for clients that label the two card slots. */
  use?: 'point' | 'suit';
}

export type CardPair = [Card, Card];
/** Input can be a plain array at the untrusted JSON boundary; runtime validation requires four. */
export type FourCards = readonly Card[] | readonly (readonly Card[])[];

export interface ScoreResult {
  cards: [CardPair, CardPair];
  pointValues: [number, number];
  points: [number, number];
  suitValues: [number, number];
  pointWinner: 0 | 1 | null;
  winner: 0 | 1 | null;
  pointDifference: number;
  basePoints: number;
  multiplier: 0.5 | 1 | 2;
  roundScores: [number, number];
  scores: [number, number];
}

export interface MatchRound {
  id: string;
  roundNumber: number;
  cards: [CardPair, CardPair];
  pointValues: [number, number];
  points: [number, number];
  suitValues: [number, number];
  pointWinner: 0 | 1 | null;
  pointDifference: number;
  basePoints: number;
  multiplier: 0.5 | 1 | 2;
  scores: [number, number];
  roundScores: [number, number];
  totals: [number, number];
  shuffleNumber: number;
  requestId?: string;
  submittedAt: number;
  correctedAt?: number;
  correctionReason?: string;
}

export interface ShuffleEvent {
  type: 'shuffle';
  at: number;
  number: number;
  reason: 'match-start' | 'remaining-under-four';
  usedBefore: number;
}

/**
 * Public result for one simultaneous group-tiebreak round.
 *
 * The private online aggregate keeps the hands and choices until every
 * participant has submitted.  Consequently `cards` is intentionally partial
 * at the JSON boundary and is only populated in a public round once the last
 * participant has completed the round.
 */
export interface GroupTiebreakRound {
  id: string;
  roundNumber: number;
  players: ParticipantId[];
  cards: Partial<Record<ParticipantId, CardPair>>;
  pointValues: Partial<Record<ParticipantId, number>>;
  suitValues: Partial<Record<ParticipantId, number>>;
  buckets: ParticipantId[][];
  revealedAt: number;
}

export interface GroupTiebreak {
  id: string;
  score: number;
  players: ParticipantId[];
  /** Ordered comparison segments; singleton buckets are locked. */
  buckets: ParticipantId[][];
  status: 'ACTIVE' | 'COMPLETED';
  nextRound: number;
  rounds: Record<string, GroupTiebreakRound>;
  usedCards: string[];
  shuffleNumber: number;
  shuffleEvents: ShuffleEvent[];
}

export interface Match {
  id: string;
  sequence: number;
  type: MatchType;
  groupId?: GroupId;
  players: [ParticipantId, ParticipantId];
  status: MatchStatus;
  /** Last recorded round number. The next legal round is currentRound + 1. */
  currentRound: number;
  nextRound: number;
  rounds: Record<string, MatchRound>;
  /** Both totals are persisted, including the total of the losing player. */
  totals: [number, number];
  scores: [number, number];
  winner: ParticipantId | null;
  loser: ParticipantId | null;
  usedCards: string[];
  shuffleNumber: number;
  shuffleEvents: ShuffleEvent[];
  /** requestId -> canonical card payload, for semantic idempotency checks. */
  requestLog: Record<string, string>;
  completedAt?: number;
  tiebreakScore?: number;
  /**
   * Public result-acknowledgement state for a completed preliminary/horse
   * match. Each of the two players records their own "知道結果了" timestamp;
   * the host may only advance once both are present (or by explicitly
   * forcing). Absent on legacy records, which stay readable.
   */
  resultAck?: Partial<Record<ParticipantId, number>>;
  /** When the host advanced past this match's result presentation. */
  resultAdvancedAt?: number;
}

export interface HorseBattle {
  rank: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  targetId: ParticipantId;
  matchId: string;
  result: 'success' | 'failure' | null;
  winnerId: ParticipantId | null;
  startedAt: number;
  completedAt?: number;
}

/**
 * Black-horse challenge state. `rank`/`targetId`/`matchId`/`result` always
 * describe the current (or most recent) battle, which keeps the historical
 * single-battle shape readable. Records created by the climb rules also
 * carry `battles`: the horse must keep challenging upward after every win
 * (no voluntary stop) until it loses or reaches rank 1. `achievedRank` is
 * the provisional rank already secured by wins; `nextRank` is the rank it
 * must challenge next after the host advances. Legacy records without
 * `battles` finalize with the old single-battle insertion.
 */
export interface HorseChallenge {
  horseId: ParticipantId;
  rank: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  targetId: ParticipantId;
  matchId: string;
  /** Public index selected from the horse's private 1..8 deck. */
  cardIndex?: number;
  result: 'success' | 'failure' | null;
  winnerId: ParticipantId | null;
  success: boolean | null;
  drawnAt: number;
  completedAt?: number;
  /** Rank originally drawn; absent on legacy records (equals `rank` then). */
  drawnRank?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  /** Every climb battle in order; absent on legacy single-battle records. */
  battles?: HorseBattle[];
  /** Provisional rank secured by wins so far, or null before the first win. */
  achievedRank?: number | null;
  /** Rank the horse must challenge next, or null when the climb is over. */
  nextRank?: number | null;
  /** True once the horse lost or reached rank 1 (host advance finalizes). */
  climbComplete?: boolean;
}

/**
 * Public state for the online black-horse card presentation.
 *
 * `rank` and `targetId` are intentionally optional.  They stay out of the
 * public projection while the card travels to the centre, flips slowly and
 * waits for the horse owner's confirmation (`DRAWN`/`FLIPPING`/`REVEALED`),
 * and become public only at `CONFIRMED`, which is also when the challenged
 * participant is notified.  The online aggregate owns the private card
 * permutation; this object contains only the small, synchronized
 * presentation timeline needed by clients.
 */
export type HorseDrawPhase = 'DRAWN' | 'FLIPPING' | 'REVEALED' | 'CONFIRMED';

export interface HorseDrawState {
  phase: HorseDrawPhase;
  cardIndex: number;
  selectedAt: number;
  revealStartedAt?: number;
  revealAt?: number;
  revealedAt?: number;
  confirmedAt?: number;
  rank?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  targetId?: ParticipantId;
  battleStartedAt?: number;
}

export interface Award {
  rank: number;
  name: string;
  amount: number | null;
  description: string;
  participantId: ParticipantId;
}

export interface CorrectionAudit {
  type: 'correction';
  at: number;
  matchId: string;
  roundNumber: number;
  reason: string;
  old: MatchRound;
  new: MatchRound;
}

export interface ActionAudit {
  type: 'ranking-confirmed' | 'horse-draw' | 'horse-climb' | 'finalized' | 'awards' | 'award-reveal';
  at: number;
  /** Award ceremony reveal step after this action (1=3rd, 2=2nd, 3=1st). */
  step?: number;
  order?: ParticipantId[];
  rank?: number;
  targetId?: ParticipantId;
  finalRanking?: ParticipantId[];
  awards?: Award[];
}

export type CompetitionAudit = CorrectionAudit | ActionAudit;

export interface RankingEntry {
  participantId: ParticipantId;
  score: number;
  groupId: GroupId;
  rank: number;
  tied: boolean;
  requiresTiebreak: boolean;
}

/** Public, non-secret summary for the current online card round. */
export interface OnlineRoundSummary {
  id: string;
  matchId: string;
  roundNumber: number;
  phase: 'SELECTING' | 'REVEALED';
  dealtAt: number;
  dealEndsAt: number;
  ready: Partial<Record<ParticipantId, true>>;
  deckRemaining: number;
  /** Present for simultaneous group rounds; legacy two-player rounds omit it. */
  players?: ParticipantId[];
}

export interface Competition {
  id: string;
  eventId: string;
  drawId: string;
  eventRound: number;
  createdAt: number;
  updatedAt: number;
  version: number;
  status: CompetitionStatus;
  assignments: Record<ParticipantId, GroupId>;
  horseId: ParticipantId;
  matches: Record<string, Match>;
  activeMatchId: string | null;
  preliminaryOrder: GroupId[];
  ranking: ParticipantId[] | null;
  horseChallenge: HorseChallenge | null;
  /** Public, synchronized black-horse presentation state, when a draw exists. */
  horseDrawState?: HorseDrawState;
  finalRanking: ParticipantId[] | null;
  awards?: Award[];
  /**
   * Host-controlled award ceremony reveal: 0 = top three still masked,
   * 1 = 3rd revealed, 2 = 2nd revealed, 3 = 1st revealed (complete).
   * Absent on legacy records, which are treated as fully revealed.
   */
  awardRevealStep?: number;
  audit: CompetitionAudit[];
  onlineRound?: OnlineRoundSummary | null;
  groupTiebreaks?: Record<string, GroupTiebreak>;
  activeTiebreakId?: string | null;
}

export interface StartNextCommand {
  type: 'start-next';
  /** Host override: advance even if a player has not acknowledged the result. */
  force?: boolean;
}
export interface SubmitRoundCommand {
  type: 'submit-round';
  matchId: string;
  roundNumber: number;
  cards: FourCards;
  requestId: string;
}
export interface CorrectRoundCommand {
  type: 'correct-round';
  matchId: string;
  roundNumber: number;
  cards: FourCards;
  reason: string;
}
export interface ReshuffleCommand {
  type: 'reshuffle';
  matchId: string;
}
export interface CreateTiebreakCommand {
  type: 'create-tiebreak';
  players: [ParticipantId, ParticipantId];
}
export interface StartGroupTiebreakCommand {
  type: 'start-group-tiebreak';
  score: number;
}
export interface ConfirmRankingCommand {
  type: 'confirm-ranking';
  order: ParticipantId[];
}
export interface HorseDrawCommand {
  type: 'horse-draw';
  rank: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
}
export interface FinalizeCommand {
  type: 'finalize';
  /** Host override: advance even if a player has not acknowledged the result. */
  force?: boolean;
}
export interface AwardsCommand {
  type: 'awards';
}
export interface AwardRevealCommand {
  type: 'award-reveal';
  /** Next ceremony step: 1 reveals 3rd, 2 reveals 2nd, 3 reveals 1st. */
  step: 1 | 2 | 3;
}

export type CompetitionCommand =
  | StartNextCommand
  | SubmitRoundCommand
  | CorrectRoundCommand
  | ReshuffleCommand
  | CreateTiebreakCommand
  | StartGroupTiebreakCommand
  | ConfirmRankingCommand
  | HorseDrawCommand
  | FinalizeCommand
  | AwardsCommand
  | AwardRevealCommand;

export type CompetitionErrorCode =
  | 'INVALID_COMMAND'
  | 'UNKNOWN_COMMAND'
  | 'DRAW_REQUIRED'
  | 'INVALID_ASSIGNMENTS'
  | 'INVALID_STATE'
  | 'MATCH_NOT_FOUND'
  | 'MATCH_ACTIVE'
  | 'NO_ACTIVE_MATCH'
  | 'ROUND_CONFLICT'
  | 'DUPLICATE_REQUEST'
  | 'DUPLICATE_REQUEST_CONFLICT'
  | 'INVALID_ROUND'
  | 'INVALID_CARDS'
  | 'CARD_ALREADY_USED'
  | 'RESHUFFLE_NOT_ALLOWED'
  | 'RESHUFFLE_REQUIRED'
  | 'MATCH_COMPLETE'
  | 'MATCH_ROUND_LIMIT'
  | 'PREMATURE_END'
  | 'DOWNSTREAM_EXISTS'
  | 'MAX_MATCHES'
  | 'NOT_TIED'
  | 'TIEBREAK_REQUIRED'
  | 'TIEBREAK_CONFLICT'
  | 'RANKING_INVALID'
  | 'HORSE_DRAW_INVALID'
  | 'HORSE_ALREADY_DRAWN'
  | 'HORSE_BATTLE_INCOMPLETE'
  | 'FINAL_RANKING_INVALID'
  | 'RESULT_ACK_REQUIRED'
  | 'AWARDS_ALREADY_ISSUED'
  | 'DOCUMENT_TOO_LARGE';

export class CompetitionError extends Error {
  readonly code: CompetitionErrorCode;
  constructor(code: CompetitionErrorCode, message: string) {
    super(message);
    this.name = 'CompetitionError';
    this.code = code;
  }
}

const SUIT_VALUE: Record<'clubs' | 'diamonds' | 'hearts' | 'spades', number> = {
  clubs: 1,
  diamonds: 2,
  hearts: 3,
  spades: 4,
};

const RANK_VALUE: Record<CardRank, number> = {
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

const SUIT_ALIASES: Record<string, 'clubs' | 'diamonds' | 'hearts' | 'spades'> = {
  clubs: 'clubs',
  club: 'clubs',
  c: 'clubs',
  '♣': 'clubs',
  梅花: 'clubs',
  diamonds: 'diamonds',
  diamond: 'diamonds',
  d: 'diamonds',
  '♦': 'diamonds',
  方塊: 'diamonds',
  hearts: 'hearts',
  heart: 'hearts',
  h: 'hearts',
  '♥': 'hearts',
  紅心: 'hearts',
  spades: 'spades',
  spade: 'spades',
  s: 'spades',
  '♠': 'spades',
  黑桃: 'spades',
};

function fail(code: CompetitionErrorCode, message: string): never {
  throw new CompetitionError(code, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function participant(value: unknown): value is ParticipantId {
  return PARTICIPANTS.some((entry) => entry.id === value);
}

function normalizeSuit(value: unknown): 'clubs' | 'diamonds' | 'hearts' | 'spades' {
  if (typeof value !== 'string') fail('INVALID_CARDS', '每張牌都必須有有效花色。');
  const lower = value.toLowerCase();
  const suit = Object.hasOwn(SUIT_ALIASES, lower)
    ? SUIT_ALIASES[lower]
    : Object.hasOwn(SUIT_ALIASES, value)
      ? SUIT_ALIASES[value]
      : undefined;
  if (suit !== 'clubs' && suit !== 'diamonds' && suit !== 'hearts' && suit !== 'spades')
    fail('INVALID_CARDS', `未知花色：${value}。`);
  return suit;
}

function normalizeRank(value: unknown): CardRank {
  const rankOrder: CardRank[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 13)
    return rankOrder[value - 1];
  if (typeof value !== 'string') fail('INVALID_CARDS', '每張牌都必須有有效點數。');
  const rank = value.toUpperCase();
  if (!Object.hasOwn(RANK_VALUE, rank)) fail('INVALID_CARDS', `未知點數：${value}。`);
  return rank as CardRank;
}

function normalizeCard(value: unknown): Card {
  if (!isRecord(value)) fail('INVALID_CARDS', '牌面格式錯誤。');
  const use = value.use;
  if (use !== undefined && use !== 'point' && use !== 'suit')
    fail('INVALID_CARDS', '牌的用途格式錯誤。');
  return {
    rank: normalizeRank(value.rank),
    suit: normalizeSuit(value.suit),
    ...(use ? { use } : {}),
  };
}

function cardKey(card: Card): string {
  return `${normalizeRank(card.rank)}:${normalizeSuit(card.suit)}`;
}

function cardPair(value: unknown): CardPair {
  if (!Array.isArray(value) || value.length !== 2) fail('INVALID_CARDS', '每位玩家必須有兩張牌。');
  return [normalizeCard(value[0]), normalizeCard(value[1])];
}

/** Convert either [[p0,p0s],[p1,p1s]] or [p0,p0s,p1,p1s] to pair slots. */
export function normalizeCards(value: unknown): [CardPair, CardPair] {
  if (!Array.isArray(value)) fail('INVALID_CARDS', '每回合必須輸入四張牌。');
  if (value.length === 2 && value.every((entry) => Array.isArray(entry)))
    return [cardPair(value[0]), cardPair(value[1])];
  if (value.length === 4) return [cardPair([value[0], value[1]]), cardPair([value[2], value[3]])];
  fail('INVALID_CARDS', '每回合必須以兩組各兩張牌輸入。');
}

function validateSlotUses(cards: [CardPair, CardPair]): void {
  for (const pair of cards) {
    if (pair[0].use === 'suit' || pair[1].use === 'point')
      fail('INVALID_CARDS', '每位玩家的第一張牌必須是點數牌、第二張牌必須是花色牌。');
  }
}

function validateDistinctCards(cards: [CardPair, CardPair]): void {
  const keys = cards.flat().map(cardKey);
  if (new Set(keys).size !== 4) fail('INVALID_CARDS', '同一回合的四張牌必須是四張不同實體牌。');
}

function pointCard(pair: CardPair): Card {
  return pair.find((card) => card.use === 'point') ?? pair[0];
}
function suitCard(pair: CardPair): Card {
  return pair.find((card) => card.use === 'suit') ?? pair[1];
}
function rankValue(value: CardRank | number): number {
  return RANK_VALUE[normalizeRank(value)];
}

/** Purely score one four-card round. No participant state is read or changed. */
export function scoreCards(value: FourCards | unknown): ScoreResult {
  const cards = normalizeCards(value);
  validateSlotUses(cards);
  validateDistinctCards(cards);
  const pointValues: [number, number] = [
    rankValue(pointCard(cards[0]).rank),
    rankValue(pointCard(cards[1]).rank),
  ];
  const suitValues: [number, number] = [
    SUIT_VALUE[normalizeSuit(suitCard(cards[0]).suit)],
    SUIT_VALUE[normalizeSuit(suitCard(cards[1]).suit)],
  ];
  const pointWinner: 0 | 1 | null =
    pointValues[0] === pointValues[1] ? null : pointValues[0] > pointValues[1] ? 0 : 1;
  const pointDifference = Math.abs(pointValues[0] - pointValues[1]);
  let multiplier: 0.5 | 1 | 2 = 1;
  if (pointWinner !== null) {
    const comparison = suitValues[pointWinner] - suitValues[1 - pointWinner];
    multiplier = comparison > 0 ? 2 : comparison < 0 ? 0.5 : 1;
  }
  const winningScore = pointWinner === null ? 0 : Math.floor(pointDifference * multiplier);
  const roundScores: [number, number] =
    pointWinner === null ? [0, 0] : pointWinner === 0 ? [winningScore, 0] : [0, winningScore];
  return {
    cards,
    pointValues,
    points: [...pointValues] as [number, number],
    suitValues,
    pointWinner,
    winner: pointWinner,
    pointDifference,
    basePoints: pointDifference,
    multiplier,
    roundScores,
    scores: [...roundScores] as [number, number],
  };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}
function nowValue(now: number | undefined): number {
  return now ?? Date.now();
}
function emptyTotals(): [number, number] {
  return [0, 0];
}
function canonicalCardPayload(cards: [CardPair, CardPair]): string {
  return JSON.stringify(
    cards.map((pair) =>
      pair.map((card) => ({ rank: normalizeRank(card.rank), suit: normalizeSuit(card.suit) })),
    ),
  );
}

function requestPayload(roundNumber: number, cards: [CardPair, CardPair]): string {
  return JSON.stringify({ roundNumber, cards: canonicalCardPayload(cards) });
}

function decodeRequestPayload(value: string): { roundNumber: number | null; cards: string } {
  try {
    const parsed = JSON.parse(value) as { roundNumber?: unknown; cards?: unknown };
    if (typeof parsed.cards === 'string')
      return {
        roundNumber: Number.isInteger(parsed.roundNumber) ? (parsed.roundNumber as number) : null,
        cards: parsed.cards,
      };
  } catch {
    /* Legacy documents stored only the cards payload. */
  }
  return { roundNumber: null, cards: value };
}
function matchIdForGroup(group: GroupId): string {
  return `preliminary:${group}`;
}

function makeShuffleEvent(
  number: number,
  at: number,
  reason: ShuffleEvent['reason'],
  usedBefore: number,
): ShuffleEvent {
  return { type: 'shuffle', at, number, reason, usedBefore };
}

function makeMatch(
  id: string,
  type: MatchType,
  players: [ParticipantId, ParticipantId],
  at: number,
  groupId?: GroupId,
  tiebreakScore?: number,
  sequence = 0,
): Match {
  return {
    id,
    sequence,
    type,
    ...(groupId ? { groupId } : {}),
    players,
    status: 'ACTIVE',
    currentRound: 0,
    nextRound: 1,
    rounds: {},
    totals: emptyTotals(),
    scores: emptyTotals(),
    winner: null,
    loser: null,
    usedCards: [],
    shuffleNumber: 0,
    shuffleEvents: [makeShuffleEvent(0, at, 'match-start', 0)],
    requestLog: {},
    ...(tiebreakScore === undefined ? {} : { tiebreakScore }),
  };
}

function bytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function assertBounds(competition: Competition): void {
  const matches = Object.values(competition.matches ?? {});
  if (matches.length > MAX_MATCHES)
    fail('MAX_MATCHES', `單一競賽最多只能有 ${MAX_MATCHES} 場比賽。`);
  for (const match of matches) {
    if (Object.keys(match.rounds ?? {}).length > MAX_ROUNDS_PER_MATCH)
      fail('MATCH_ROUND_LIMIT', `比賽 ${match.id} 最多只能有 ${MAX_ROUNDS_PER_MATCH} 回合。`);
  }
  if (bytes(competition) > MAX_COMPETITION_BYTES)
    fail('DOCUMENT_TOO_LARGE', `競賽資料不可超過 ${MAX_COMPETITION_BYTES} bytes。`);
}

function bump(competition: Competition): Competition {
  competition.version += 1;
  assertBounds(competition);
  return competition;
}

function findMatch(competition: Competition, matchId: string): Match {
  const match = competition.matches[matchId];
  if (!match) fail('MATCH_NOT_FOUND', `找不到比賽 ${matchId}。`);
  return match;
}

function prelimMatches(competition: Competition): Match[] {
  return PRELIMINARY_GROUPS.map((group) => competition.matches[matchIdForGroup(group)]).filter(
    Boolean,
  );
}

function completedPrelimMatches(competition: Competition): Match[] {
  return prelimMatches(competition).filter((match) => match.status === 'COMPLETED');
}

function allPrelimComplete(competition: Competition): boolean {
  return PRELIMINARY_GROUPS.every(
    (group) => competition.matches[matchIdForGroup(group)]?.status === 'COMPLETED',
  );
}

/** Whether all four preliminary groups have finished (tiebreak may begin). */
export function isPreliminaryComplete(competition: Competition): boolean {
  return allPrelimComplete(competition);
}

/** How many of the match's two players have acknowledged the result. */
export function resultAckCount(match: Match): number {
  return match.players.filter((id) => typeof match.resultAck?.[id] === 'number').length;
}

export function resultFullyAcknowledged(match: Match): boolean {
  return resultAckCount(match) === match.players.length;
}

/**
 * The completed preliminary/horse match whose result presentation is still
 * waiting for both players to acknowledge and the host to advance, if any.
 * A match stops being pending once the host advances past it
 * (`resultAdvancedAt`) or once downstream play has clearly moved on (legacy
 * records created before acknowledgement existed).
 */
export function pendingResultMatch(competition: Competition): Match | null {
  const candidates = Object.values(competition.matches)
    .filter(
      (match) =>
        (match.type === 'preliminary' || match.type === 'horse') &&
        match.status === 'COMPLETED' &&
        !match.resultAdvancedAt,
    )
    .sort((a, b) => b.sequence - a.sequence);
  const latest = candidates[0];
  if (!latest) return null;
  if (competition.activeMatchId && competition.activeMatchId !== latest.id) return null;
  if (latest.type === 'preliminary') {
    // A later preliminary group already exists: the host moved on.
    const laterPrelim = prelimMatches(competition).some(
      (match) => match.sequence > latest.sequence,
    );
    if (laterPrelim) return null;
    // Legacy records flip straight to TIEBREAK/HORSE_DRAW after group four;
    // only the new flow (still PRELIMINARY) waits for acknowledgement.
    if (allPrelimComplete(competition) && competition.status !== 'PRELIMINARY') return null;
    if (competition.ranking || competition.horseChallenge) return null;
  } else if (competition.status === 'FINALIZED' || competition.status === 'AWARDS') {
    return null;
  }
  return latest;
}

/**
 * Record one player's own result acknowledgement. Idempotent: a repeat
 * acknowledgement returns the competition unchanged (no version bump).
 */
export function acknowledgeMatchResult(
  input: Competition,
  participantId: ParticipantId,
  matchId: string,
  at: number,
): Competition {
  const competition = normalizeCompetition(input);
  if (!competition) fail('INVALID_STATE', '競賽資料不存在。');
  const match = competition.matches[matchId];
  if (!match) fail('MATCH_NOT_FOUND', `找不到比賽 ${matchId}。`);
  if (match.type !== 'preliminary' && match.type !== 'horse')
    fail('INVALID_STATE', '這場比賽不需要結果確認。');
  if (match.status !== 'COMPLETED')
    fail('INVALID_STATE', '比賽尚未結束，不能確認結果。');
  if (!match.players.includes(participantId))
    fail('INVALID_STATE', '只有本場兩位玩家可以確認結果。');
  if (typeof match.resultAck?.[participantId] === 'number') return competition;
  match.resultAck = { ...(match.resultAck ?? {}), [participantId]: at };
  return bump(competition);
}

function assertResultAcknowledged(
  competition: Competition,
  match: Match | null,
  force: boolean | undefined,
): void {
  if (!match || force || resultFullyAcknowledged(match)) return;
  fail(
    'RESULT_ACK_REQUIRED',
    `等待雙方確認結果（${resultAckCount(match)}/2），主持人可強制推進。`,
  );
}

function scoreMap(competition: Competition): Map<ParticipantId, number> {
  const scores = new Map<ParticipantId, number>();
  for (const participantData of PARTICIPANTS)
    if (participantData.id !== competition.horseId) scores.set(participantData.id, 0);
  for (const match of completedPrelimMatches(competition)) {
    scores.set(match.players[0], match.totals[0]);
    scores.set(match.players[1], match.totals[1]);
  }
  return scores;
}

/**
 * Return all eight preliminary players ordered by score, retaining ties in
 * place. Ties only count once all four preliminary groups have finished:
 * before that, unplayed participants sit on a placeholder 0 and equal
 * scores among finished groups are not yet tiebreak groups.
 */
export function rankings(competition: Competition): RankingEntry[] {
  const ordered = [...scoreMap(competition).entries()].sort((a, b) => b[1] - a[1]);
  const prelimComplete = allPrelimComplete(competition);
  const result: RankingEntry[] = [];
  for (let index = 0; index < ordered.length; index += 1) {
    const [participantId, score] = ordered[index];
    const previous = ordered[index - 1]?.[1];
    const next = ordered[index + 1]?.[1];
    const tied = prelimComplete && (previous === score || next === score);
    const rank = index === 0 || previous !== score ? index + 1 : result[index - 1].rank;
    result.push({
      participantId,
      score,
      groupId: competition.assignments[participantId],
      rank,
      tied,
      requiresTiebreak: tied,
    });
  }
  return result;
}

/** Convenience helper for consumers that only need score-sorted IDs. */
export function rankingOrder(competition: Competition): ParticipantId[] {
  return rankings(competition).map((entry) => entry.participantId);
}

function participantsForGroup(
  competition: Competition,
  group: GroupId,
): [ParticipantId, ParticipantId] {
  const players = PARTICIPANTS.map((entry) => entry.id).filter(
    (id) => competition.assignments[id] === group,
  );
  if (players.length !== 2) fail('INVALID_ASSIGNMENTS', `組別 ${group} 必須恰有兩位參賽者。`);
  return [players[0], players[1]];
}

function ensureNoActiveMatch(competition: Competition): void {
  if (competition.activeMatchId)
    fail('MATCH_ACTIVE', `比賽 ${competition.activeMatchId} 尚未結束。`);
}

function makeRound(
  roundNumber: number,
  cards: [CardPair, CardPair],
  score: ScoreResult,
  totals: [number, number],
  at: number,
  shuffleNumber: number,
  requestId?: string,
): MatchRound {
  return {
    id: String(roundNumber),
    roundNumber,
    cards,
    pointValues: score.pointValues,
    points: [...score.pointValues] as [number, number],
    suitValues: score.suitValues,
    pointWinner: score.pointWinner,
    pointDifference: score.pointDifference,
    basePoints: score.basePoints,
    multiplier: score.multiplier,
    scores: score.roundScores,
    roundScores: [...score.roundScores] as [number, number],
    totals,
    shuffleNumber,
    ...(requestId ? { requestId } : {}),
    submittedAt: at,
  };
}

function setMatchCompletion(match: Match, at: number): void {
  const winnerIndex: 0 | 1 | null =
    match.totals[0] >= 21 && match.totals[1] >= 21
      ? null
      : match.totals[0] >= 21
        ? 0
        : match.totals[1] >= 21
          ? 1
          : null;
  if (winnerIndex === null) {
    match.status = 'ACTIVE';
    match.winner = null;
    match.loser = null;
    delete match.completedAt;
    delete match.resultAck;
    delete match.resultAdvancedAt;
    return;
  }
  match.status = 'COMPLETED';
  match.winner = match.players[winnerIndex];
  match.loser = match.players[1 - winnerIndex];
  match.completedAt = at;
  if (match.type === 'preliminary' || match.type === 'horse') {
    // Enter the result-acknowledgement presentation. Existing
    // acknowledgements survive a correction that keeps the match completed
    // only when applyCorrection explicitly resets them.
    match.resultAck = match.resultAck ?? {};
    delete match.resultAdvancedAt;
  }
}

/**
 * Derived climb progress for presentation and host-advance decisions.
 * Legacy single-battle records (no `battles`) report `legacy: true` and are
 * always complete once their one battle has a result, so they finalize with
 * the historical insertion instead of suddenly climbing under new rules.
 */
export interface HorseClimbState {
  legacy: boolean;
  battles: HorseBattle[];
  wins: number;
  drawnRank: number;
  /** Provisional rank secured by wins; null before the first win. */
  achievedRank: number | null;
  /** Rank that must be challenged next; null when no climb remains. */
  nextRank: number | null;
  nextTargetId: ParticipantId | null;
  /** True when the host advance should confirm the final ranking. */
  complete: boolean;
  /** Final horse rank once complete; null while the climb continues. */
  finalRank: number | null;
}

export function horseClimbState(competition: Competition): HorseClimbState | null {
  const challenge = competition.horseChallenge;
  if (!challenge) return null;
  const battles = challenge.battles ?? [];
  const legacy = !challenge.battles;
  const wins = battles.filter((battle) => battle.result === 'success').length;
  const achievedRank = legacy
    ? challenge.success
      ? challenge.rank
      : null
    : (challenge.achievedRank ?? null);
  const nextRank = legacy ? null : (challenge.nextRank ?? null);
  const complete = legacy
    ? challenge.result !== null
    : Boolean(challenge.climbComplete);
  const finalRank = !complete
    ? null
    : achievedRank !== null
      ? achievedRank
      : challenge.rank + 1;
  return {
    legacy,
    battles,
    wins,
    drawnRank: challenge.drawnRank ?? challenge.rank,
    achievedRank,
    nextRank,
    nextTargetId:
      nextRank !== null ? (competition.ranking?.[nextRank - 1] ?? null) : null,
    complete,
    finalRank,
  };
}

/** Recompute climb fields from the battle list after a result or correction. */
function syncHorseClimb(competition: Competition): void {
  const challenge = competition.horseChallenge;
  if (!challenge?.battles) return;
  const battles = challenge.battles;
  const lastWin = [...battles].reverse().find((battle) => battle.result === 'success');
  challenge.achievedRank = lastWin ? lastWin.rank : null;
  const latest = battles[battles.length - 1];
  if (latest?.result === 'success' && latest.rank > 1) {
    challenge.nextRank = latest.rank - 1;
    challenge.climbComplete = false;
  } else if (latest?.result) {
    challenge.nextRank = null;
    challenge.climbComplete = true;
  } else {
    challenge.nextRank = null;
    challenge.climbComplete = false;
  }
}

/** Record the current horse match outcome into the challenge and climb. */
function recordHorseOutcome(competition: Competition, match: Match, at: number): void {
  const challenge = competition.horseChallenge;
  if (!challenge) return;
  if (match.status !== 'COMPLETED' || !match.winner) {
    challenge.result = null;
    challenge.success = null;
    challenge.winnerId = null;
    delete challenge.completedAt;
    const battle = challenge.battles?.find((entry) => entry.matchId === match.id);
    if (battle) {
      battle.result = null;
      battle.winnerId = null;
      delete battle.completedAt;
    }
    syncHorseClimb(competition);
    return;
  }
  const success = match.winner === challenge.horseId;
  challenge.result = success ? 'success' : 'failure';
  challenge.success = success;
  challenge.winnerId = match.winner;
  challenge.completedAt = at;
  const battle = challenge.battles?.find((entry) => entry.matchId === match.id);
  if (battle) {
    battle.result = success ? 'success' : 'failure';
    battle.winnerId = match.winner;
    battle.completedAt = at;
  }
  syncHorseClimb(competition);
}

function updateCompetitionAfterMatch(competition: Competition, match: Match, at: number): void {
  if (match.status === 'ACTIVE') {
    if (match.type === 'horse') recordHorseOutcome(competition, match, at);
    competition.activeMatchId = match.id;
    competition.status =
      match.type === 'preliminary'
        ? 'PRELIMINARY'
        : match.type === 'horse'
          ? 'HORSE_BATTLE'
          : 'TIEBREAK';
    return;
  }
  competition.activeMatchId = null;
  if (match.type === 'preliminary')
    // Stay in PRELIMINARY even after group four: the result presentation
    // (both players acknowledge, then the host advances) owns the screen
    // until applyStartNext flips the competition to TIEBREAK.
    competition.status = 'PRELIMINARY';
  else if (match.type === 'tiebreak') competition.status = 'TIEBREAK';
  else {
    competition.status = 'HORSE_BATTLE';
    recordHorseOutcome(competition, match, at);
  }
}

function applyStartNext(
  competition: Competition,
  command: StartNextCommand,
  at: number,
): Competition {
  if (competition.status !== 'NOT_STARTED' && competition.status !== 'PRELIMINARY')
    fail('INVALID_STATE', '目前狀態不能開始下一組初賽。');
  ensureNoActiveMatch(competition);
  const pending = pendingResultMatch(competition);
  assertResultAcknowledged(competition, pending, command.force);
  if (pending) pending.resultAdvancedAt = at;
  const nextGroup = PRELIMINARY_GROUPS.find(
    (group) => !competition.matches[matchIdForGroup(group)],
  );
  if (!nextGroup) {
    if (allPrelimComplete(competition)) {
      competition.status = 'TIEBREAK';
      return bump(competition);
    }
    fail('INVALID_STATE', '初賽順序或比賽資料不完整。');
  }
  const group = nextGroup as GroupId;
  const id = matchIdForGroup(group);
  if (Object.keys(competition.matches).length >= MAX_MATCHES)
    fail('MAX_MATCHES', `單一競賽最多只能有 ${MAX_MATCHES} 場比賽。`);
  const sequence =
    Math.max(0, ...Object.values(competition.matches).map((match) => match.sequence || 0)) + 1;
  competition.matches[id] = makeMatch(
    id,
    'preliminary',
    participantsForGroup(competition, group),
    at,
    group,
    undefined,
    sequence,
  );
  competition.activeMatchId = id;
  competition.status = 'PRELIMINARY';
  return bump(competition);
}

function assertCardAvailability(match: Match, cards: [CardPair, CardPair]): void {
  validateDistinctCards(cards);
  const used = new Set(match.usedCards);
  for (const card of cards.flat())
    if (used.has(cardKey(card)))
      fail('CARD_ALREADY_USED', `牌 ${cardKey(card)} 已在本輪洗牌後使用。`);
  if (52 - used.size < 4) fail('RESHUFFLE_REQUIRED', '剩餘牌數不足四張，請先執行明確洗牌。');
}

function applySubmitRound(
  competition: Competition,
  command: SubmitRoundCommand,
  at: number,
): Competition {
  const match = findMatch(competition, command.matchId);
  // Idempotency is checked before active/status/version-like guards. A host
  // retry may arrive after the terminal round or after the next match starts.
  const cards = normalizeCards(command.cards);
  const payload = canonicalCardPayload(cards);
  const existingPayload = match.requestLog[command.requestId];
  if (existingPayload !== undefined) {
    const existing = decodeRequestPayload(existingPayload);
    if (
      existing.cards === payload &&
      (existing.roundNumber === null || existing.roundNumber === command.roundNumber)
    )
      return clone(competition);
    fail('DUPLICATE_REQUEST_CONFLICT', `requestId ${command.requestId} 已經用於另一組牌。`);
  }
  if (competition.activeMatchId !== match.id)
    fail('NO_ACTIVE_MATCH', `比賽 ${match.id} 目前不是活動中的比賽。`);
  if (match.status === 'COMPLETED') fail('MATCH_COMPLETE', '已完成的比賽不能再提交回合。');
  if (match.status !== 'ACTIVE') fail('INVALID_STATE', '比賽尚未進入可計分狀態。');
  if (!Number.isInteger(command.roundNumber) || command.roundNumber < 1)
    fail('INVALID_ROUND', '回合編號必須是正整數。');
  const existingRound = match.rounds[String(command.roundNumber)];
  if (existingRound) {
    if (
      existingRound.requestId === command.requestId &&
      canonicalCardPayload(existingRound.cards) === payload
    )
      return clone(competition);
    fail('ROUND_CONFLICT', `回合 ${command.roundNumber} 已經提交。`);
  }
  if (command.roundNumber !== match.nextRound)
    fail('ROUND_CONFLICT', `下一個可提交回合是 ${match.nextRound}。`);
  if (Object.keys(match.rounds).length >= MAX_ROUNDS_PER_MATCH)
    fail('MATCH_ROUND_LIMIT', `比賽最多只能有 ${MAX_ROUNDS_PER_MATCH} 回合。`);
  assertCardAvailability(match, cards);
  const scored = scoreCards(cards);
  const totals: [number, number] = [
    match.totals[0] + scored.roundScores[0],
    match.totals[1] + scored.roundScores[1],
  ];
  const round = makeRound(
    command.roundNumber,
    cards,
    scored,
    totals,
    at,
    match.shuffleNumber,
    command.requestId,
  );
  match.rounds[round.id] = round;
  match.currentRound = command.roundNumber;
  match.nextRound = command.roundNumber + 1;
  match.totals = totals;
  match.scores = [...totals] as [number, number];
  match.usedCards = [...match.usedCards, ...cards.flat().map(cardKey)];
  match.requestLog[command.requestId] = requestPayload(command.roundNumber, cards);
  setMatchCompletion(match, at);
  updateCompetitionAfterMatch(competition, match, at);
  return bump(competition);
}

function latestMatchId(competition: Competition): string | null {
  const latest = Object.values(competition.matches).sort(
    (a, b) => (b.sequence || 0) - (a.sequence || 0),
  )[0];
  return latest?.id ?? null;
}

function assertCorrectionTarget(
  competition: Competition,
  match: Match,
  roundNumber: number,
): MatchRound {
  const isHorseCorrection =
    match.type === 'horse' && competition.status === 'HORSE_BATTLE' && !!competition.horseChallenge;
  if (
    competition.finalRanking ||
    competition.status === 'FINALIZED' ||
    competition.status === 'AWARDS' ||
    (!isHorseCorrection && (competition.ranking || competition.horseChallenge))
  )
    fail('DOWNSTREAM_EXISTS', '排名或黑馬流程已開始，不能更正上游比賽。');
  if (latestMatchId(competition) !== match.id)
    fail('DOWNSTREAM_EXISTS', '只能更正尚未開始下一場比賽的最新一場比賽。');
  if (competition.activeMatchId && competition.activeMatchId !== match.id)
    fail('DOWNSTREAM_EXISTS', '目前已有另一場比賽進行中，不能更正這場比賽。');
  const round = match.rounds[String(roundNumber)];
  if (!round) fail('INVALID_ROUND', `找不到回合 ${roundNumber}。`);
  return round;
}

/**
 * Whether the host may still correct a round of this match. Mirrors
 * assertCorrectionTarget: only the latest match, and only before any
 * downstream ranking / horse / finalized state depends on its result
 * (the latest horse battle itself may be corrected while it is live).
 */
export function canCorrectMatch(competition: Competition, matchId: string): boolean {
  const match = competition.matches[matchId];
  if (!match || !Object.keys(match.rounds).length) return false;
  const isHorseCorrection =
    match.type === 'horse' && competition.status === 'HORSE_BATTLE' && !!competition.horseChallenge;
  if (
    competition.finalRanking ||
    competition.status === 'FINALIZED' ||
    competition.status === 'AWARDS' ||
    (!isHorseCorrection && (competition.ranking || competition.horseChallenge))
  )
    return false;
  if (latestMatchId(competition) !== match.id) return false;
  if (competition.activeMatchId && competition.activeMatchId !== match.id) return false;
  return true;
}

function recalculateMatch(
  match: Match,
  replacementRound: number,
  replacementCards: [CardPair, CardPair],
  at: number,
  reason: string,
): { old: MatchRound; newRound: MatchRound } {
  const old = clone(match.rounds[String(replacementRound)]);
  const roundNumbers = Object.keys(match.rounds)
    .map(Number)
    .sort((a, b) => a - b);
  const usedByShuffle = new Map<number, Set<string>>();
  let totals: [number, number] = [0, 0];
  let replacement: MatchRound | null = null;
  for (const number of roundNumbers) {
    const source = match.rounds[String(number)];
    const cards = number === replacementRound ? replacementCards : source.cards;
    validateDistinctCards(cards);
    const used = usedByShuffle.get(source.shuffleNumber) ?? new Set<string>();
    for (const card of cards.flat()) {
      const key = cardKey(card);
      if (used.has(key)) fail('CARD_ALREADY_USED', `牌 ${key} 在同一輪洗牌後重複使用。`);
      used.add(key);
    }
    usedByShuffle.set(source.shuffleNumber, used);
    const score = scoreCards(cards);
    totals = [totals[0] + score.roundScores[0], totals[1] + score.roundScores[1]];
    if (number < roundNumbers[roundNumbers.length - 1] && (totals[0] >= 21 || totals[1] >= 21))
      fail('PREMATURE_END', '更正後比賽會在後續已保存回合之前結束，不能保留那些回合。');
    const rebuilt = makeRound(
      number,
      cards,
      score,
      totals,
      source.submittedAt,
      source.shuffleNumber,
      source.requestId,
    );
    if (number === replacementRound) {
      rebuilt.correctedAt = at;
      rebuilt.correctionReason = reason;
      replacement = rebuilt;
    } else if (source.correctedAt !== undefined) {
      rebuilt.correctedAt = source.correctedAt;
      rebuilt.correctionReason = source.correctionReason;
    }
    match.rounds[String(number)] = rebuilt;
  }
  if (!replacement) fail('INVALID_ROUND', `找不到回合 ${replacementRound}。`);
  match.totals = totals;
  match.scores = [...totals] as [number, number];
  match.usedCards = [...(usedByShuffle.get(match.shuffleNumber) ?? new Set<string>())];
  setMatchCompletion(match, at);
  return { old, newRound: replacement };
}

function applyCorrection(
  competition: Competition,
  command: CorrectRoundCommand,
  at: number,
): Competition {
  const match = findMatch(competition, command.matchId);
  const old = assertCorrectionTarget(competition, match, command.roundNumber);
  const cards = normalizeCards(command.cards);
  const candidate = clone(competition);
  const candidateMatch = candidate.matches[match.id];
  const result = recalculateMatch(candidateMatch, command.roundNumber, cards, at, command.reason);
  candidate.audit.push({
    type: 'correction',
    at,
    matchId: match.id,
    roundNumber: command.roundNumber,
    reason: command.reason,
    old,
    new: result.newRound,
  });
  // The corrected battle's outcome is re-derived below by
  // updateCompetitionAfterMatch (including climb progress), so a correction
  // that flips a win to a loss ends the climb at the previously secured
  // rank instead of leaving stale next-rank state behind.
  // A corrected result is a new result: both players acknowledge again.
  if (candidateMatch.status === 'COMPLETED') candidateMatch.resultAck = {};
  delete candidateMatch.resultAdvancedAt;
  updateCompetitionAfterMatch(candidate, candidateMatch, at);
  return bump(candidate);
}

function applyReshuffle(
  competition: Competition,
  command: ReshuffleCommand,
  at: number,
): Competition {
  const group = competition.groupTiebreaks?.[command.matchId];
  if (group) {
    if (competition.activeTiebreakId !== group.id)
      fail('NO_ACTIVE_MATCH', `同分加賽 ${group.id} 目前不是活動中的比賽。`);
    if (group.status === 'COMPLETED') fail('MATCH_COMPLETE', '已完成的同分加賽不能洗牌。');
    const players = groupTiebreakDealPlayers(group);
    if (players.length < 2) fail('MATCH_COMPLETE', '同分加賽已沒有需要比較的群組。');
    const remaining = 52 - new Set(group.usedCards).size;
    if (remaining >= players.length * 2)
      fail('RESHUFFLE_NOT_ALLOWED', '剩餘牌數仍足夠目前同分群發牌，不能重新洗牌。');
    group.shuffleNumber += 1;
    group.usedCards = [];
    group.shuffleEvents.push(
      makeShuffleEvent(group.shuffleNumber, at, 'remaining-under-four', 52 - remaining),
    );
    return bump(competition);
  }
  const match = findMatch(competition, command.matchId);
  if (competition.activeMatchId !== match.id)
    fail('NO_ACTIVE_MATCH', `比賽 ${match.id} 目前不是活動中的比賽。`);
  if (match.status === 'COMPLETED') fail('MATCH_COMPLETE', '已完成的比賽不能洗牌。');
  const remaining = 52 - new Set(match.usedCards).size;
  if (remaining >= 4) fail('RESHUFFLE_NOT_ALLOWED', '剩餘四張以上牌卡時不能重新洗牌。');
  match.shuffleNumber += 1;
  match.usedCards = [];
  match.shuffleEvents.push(
    makeShuffleEvent(match.shuffleNumber, at, 'remaining-under-four', 52 - remaining),
  );
  return bump(competition);
}

function tiedGroups(competition: Competition): Map<number, ParticipantId[]> {
  const grouped = new Map<number, ParticipantId[]>();
  // Tiebreak groups only exist once all four preliminary groups finished.
  if (!allPrelimComplete(competition)) return grouped;
  for (const entry of rankings(competition))
    grouped.set(entry.score, [...(grouped.get(entry.score) ?? []), entry.participantId]);
  return grouped;
}

function groupIdForScore(score: number): string {
  return `tiebreak-group:${score}`;
}

function groupMap(competition: Competition): Record<string, GroupTiebreak> {
  if (!competition.groupTiebreaks) competition.groupTiebreaks = {};
  return competition.groupTiebreaks;
}

/** Return the first still-tied bucket's players for a group deal. */
export function groupTiebreakDealPlayers(group: GroupTiebreak): ParticipantId[] {
  if (!group || group.status !== 'ACTIVE') return [];
  const bucket = group.buckets.find((entry) => entry.length > 1);
  return bucket ? [...bucket] : [];
}

function exactGroupBuckets(group: GroupTiebreak, expected: ParticipantId[]): boolean {
  if (!Array.isArray(group.buckets) || group.buckets.some((bucket) => bucket.length < 1))
    return false;
  const flattened = group.buckets.flat();
  return (
    flattened.length === expected.length &&
    new Set(flattened).size === expected.length &&
    expected.every((id) => flattened.includes(id))
  );
}

function cloneGroupBuckets(buckets: ParticipantId[][]): ParticipantId[][] {
  return buckets.map((bucket) => [...bucket]);
}

function groupCardValues(pair: CardPair): { point: number; suit: number; cards: CardPair } {
  const normalized: CardPair = cardPair(pair);
  validateSlotUses([normalized, normalized]);
  return {
    point: rankValue(pointCard(normalized).rank),
    suit: SUIT_VALUE[normalizeSuit(suitCard(normalized).suit)],
    cards: normalized,
  };
}

function groupRoundPayload(
  players: ParticipantId[],
  cards: Partial<Record<ParticipantId, CardPair>>,
): {
  cards: Record<ParticipantId, CardPair>;
  pointValues: Record<ParticipantId, number>;
  suitValues: Record<ParticipantId, number>;
  usedCards: string[];
} {
  const normalizedCards = {} as Record<ParticipantId, CardPair>;
  const pointValues = {} as Record<ParticipantId, number>;
  const suitValues = {} as Record<ParticipantId, number>;
  const used = new Set<string>();
  if (!cards || typeof cards !== 'object' || Array.isArray(cards))
    fail('INVALID_CARDS', '同分加賽牌面格式錯誤。');
  for (const id of Object.keys(cards))
    if (!players.includes(id as ParticipantId)) fail('INVALID_CARDS', `未知的同分加賽參賽者 ${id}。`);
  for (const id of players) {
    const rawPair = cards[id];
    if (!rawPair) fail('INVALID_CARDS', `參賽者 ${id} 缺少兩張牌。`);
    const value = groupCardValues(rawPair);
    normalizedCards[id] = value.cards;
    pointValues[id] = value.point;
    suitValues[id] = value.suit;
    for (const card of value.cards) {
      const key = cardKey(card);
      if (used.has(key)) fail('INVALID_CARDS', `同分加賽中牌 ${key} 重複。`);
      used.add(key);
    }
  }
  return { cards: normalizedCards, pointValues, suitValues, usedCards: [...used] };
}

function partitionGroupBucket(
  bucket: ParticipantId[],
  pointValues: Record<ParticipantId, number>,
  suitValues: Record<ParticipantId, number>,
): ParticipantId[][] {
  const sorted = [...bucket].sort(
    (first, second) =>
      pointValues[second] - pointValues[first] || suitValues[second] - suitValues[first],
  );
  const result: ParticipantId[][] = [];
  for (const id of sorted) {
    const last = result.at(-1);
    if (
      last &&
      pointValues[last[0]] === pointValues[id] &&
      suitValues[last[0]] === suitValues[id]
    )
      last.push(id);
    else result.push([id]);
  }
  return result;
}

function applyGroupTiebreakRound(
  competition: Competition,
  groupId: string,
  roundNumber: number,
  cards: Partial<Record<ParticipantId, CardPair>>,
  at: number,
): Competition {
  const group = competition.groupTiebreaks?.[groupId];
  if (!group) fail('MATCH_NOT_FOUND', `找不到同分加賽 ${groupId}。`);
  if (competition.activeTiebreakId !== group.id)
    fail('NO_ACTIVE_MATCH', '同分加賽目前不是活動中的比賽。');
  if (group.status === 'COMPLETED') fail('MATCH_COMPLETE', '已完成的同分加賽不能再提交回合。');
  if (!Number.isInteger(roundNumber) || roundNumber < 1)
    fail('INVALID_ROUND', '回合編號必須是正整數。');
  if (roundNumber !== group.nextRound)
    fail('ROUND_CONFLICT', `下一個可提交回合是 ${group.nextRound}。`);
  const players = groupTiebreakDealPlayers(group);
  if (players.length < 2) fail('MATCH_COMPLETE', '同分加賽已沒有需要比較的群組。');
  const payload = groupRoundPayload(players, cards);
  const priorUsed = new Set(group.usedCards);
  for (const key of payload.usedCards)
    if (priorUsed.has(key)) fail('CARD_ALREADY_USED', `牌 ${key} 已在本輪洗牌後使用。`);
  const bucketIndex = group.buckets.findIndex(
    (bucket) =>
      bucket.length > 1 &&
      bucket.length === players.length &&
      bucket.every((id) => players.includes(id)),
  );
  if (bucketIndex < 0 || !exactGroupBuckets(group, group.players))
    fail('INVALID_STATE', '同分加賽分桶資料錯誤。');
  const split = partitionGroupBucket(players, payload.pointValues, payload.suitValues);
  group.buckets.splice(bucketIndex, 1, ...split);
  const round: GroupTiebreakRound = {
    id: String(roundNumber),
    roundNumber,
    players: [...players],
    cards: payload.cards,
    pointValues: payload.pointValues,
    suitValues: payload.suitValues,
    // A round records only the bucket that actually played.  The group's
    // `buckets` field carries the complete fixed/locked ordering across
    // rounds, so history remains compact and normalizable when later rounds
    // compare a smaller tied subset.
    buckets: cloneGroupBuckets(split),
    revealedAt: at,
  };
  group.rounds[round.id] = round;
  group.nextRound = roundNumber + 1;
  group.usedCards = [...group.usedCards, ...payload.usedCards];
  if (group.buckets.every((bucket) => bucket.length === 1)) {
    group.status = 'COMPLETED';
    if (competition.activeTiebreakId === group.id) competition.activeTiebreakId = null;
  }
  competition.activeMatchId = null;
  competition.status = 'TIEBREAK';
  return bump(competition);
}

/** Record a fully revealed simultaneous group round in the shared reducer. */
export function recordGroupTiebreakRound(
  input: Competition,
  groupId: string,
  roundNumber: number,
  cards: Partial<Record<ParticipantId, CardPair>>,
  at = Date.now(),
): Competition {
  const competition = normalizeCompetition(input);
  if (!competition) fail('INVALID_STATE', '競賽資料不存在。');
  return applyGroupTiebreakRound(competition, groupId, roundNumber, cards, nowValue(at));
}

function legacyPairResolution(
  competition: Competition,
  players: ParticipantId[],
): ParticipantId[] | null {
  if (players.length !== 2) return null;
  const [first, second] = players;
  const evidence = Object.values(competition.matches).find(
    (match) =>
      match.type === 'tiebreak' &&
      match.status === 'COMPLETED' &&
      match.players.includes(first) &&
      match.players.includes(second) &&
      !!match.winner,
  );
  return evidence?.winner && evidence.loser ? [evidence.winner, evidence.loser] : null;
}

/** Resolve preliminary score order using completed group buckets where they exist. */
export function resolvedRankingOrder(competition: Competition): ParticipantId[] {
  const result: ParticipantId[] = [];
  for (const [score, players] of tiedGroups(competition)) {
    if (players.length < 2) {
      result.push(...players);
      continue;
    }
    const group = competition.groupTiebreaks?.[groupIdForScore(score)];
    if (group && exactGroupBuckets(group, players)) {
      result.push(...group.buckets.flat());
      continue;
    }
    result.push(...(legacyPairResolution(competition, players) ?? players));
  }
  return result;
}

function applyCreateTiebreak(
  competition: Competition,
  command: CreateTiebreakCommand,
  at: number,
): Competition {
  if (competition.status !== 'TIEBREAK' || !allPrelimComplete(competition))
    fail('INVALID_STATE', '目前不能建立同分加賽。');
  ensureNoActiveMatch(competition);
  if (competition.activeTiebreakId)
    fail('MATCH_ACTIVE', `同分加賽 ${competition.activeTiebreakId} 尚未結束。`);
  const [first, second] = command.players;
  if (
    !participant(first) ||
    !participant(second) ||
    first === competition.horseId ||
    second === competition.horseId ||
    first === second
  )
    fail('TIEBREAK_CONFLICT', '同分加賽必須選擇兩位不同的初賽參賽者。');
  const scoreById = new Map(
    rankings(competition).map((entry) => [entry.participantId, entry.score]),
  );
  if (scoreById.get(first) !== scoreById.get(second))
    fail('NOT_TIED', '同分加賽只能安排在同分群內。');
  const alreadyPlayed = Object.values(competition.matches).some(
    (match) =>
      match.type === 'tiebreak' && match.players.includes(first) && match.players.includes(second),
  );
  if (alreadyPlayed) fail('TIEBREAK_CONFLICT', '這兩位參賽者已經完成或正在進行同分加賽。');
  if (Object.keys(competition.matches).length >= MAX_MATCHES)
    fail('MAX_MATCHES', `單一競賽最多只能有 ${MAX_MATCHES} 場比賽。`);
  const id = `tiebreak:${Object.values(competition.matches).filter((match) => match.type === 'tiebreak').length + 1}`;
  const sequence =
    Math.max(0, ...Object.values(competition.matches).map((match) => match.sequence || 0)) + 1;
  competition.matches[id] = makeMatch(
    id,
    'tiebreak',
    [first, second],
    at,
    undefined,
    scoreById.get(first),
    sequence,
  );
  competition.activeMatchId = id;
  competition.status = 'TIEBREAK';
  return bump(competition);
}

function applyStartGroupTiebreak(
  competition: Competition,
  command: StartGroupTiebreakCommand,
  at: number,
): Competition {
  if (competition.status !== 'TIEBREAK' || !allPrelimComplete(competition))
    fail('INVALID_STATE', '四組初賽尚未全部完成。');
  ensureNoActiveMatch(competition);
  if (competition.activeTiebreakId)
    fail('MATCH_ACTIVE', `同分加賽 ${competition.activeTiebreakId} 尚未結束。`);
  if (!Number.isInteger(command.score) || command.score < 0)
    fail('INVALID_COMMAND', '同分加賽分數必須是非負整數。');
  const players = tiedGroups(competition).get(command.score);
  if (!players || players.length < 2)
    fail('NOT_TIED', '只有初賽完整同分群才能開始全員同分加賽。');
  const id = groupIdForScore(command.score);
  const existing = competition.groupTiebreaks?.[id];
  if (existing) fail('TIEBREAK_CONFLICT', `同分加賽 ${id} 已經建立。`);
  const group: GroupTiebreak = {
    id,
    score: command.score,
    players: [...players],
    buckets: [[...players]],
    status: 'ACTIVE',
    nextRound: 1,
    rounds: {},
    usedCards: [],
    shuffleNumber: 0,
    shuffleEvents: [makeShuffleEvent(0, at, 'match-start', 0)],
  };
  groupMap(competition)[id] = group;
  competition.activeTiebreakId = id;
  competition.activeMatchId = null;
  competition.status = 'TIEBREAK';
  return bump(competition);
}

function assertRankingOrder(competition: Competition, order: ParticipantId[]): void {
  const expected = new Set(
    PARTICIPANTS.map((entry) => entry.id).filter((id) => id !== competition.horseId),
  );
  if (order.length !== 8 || new Set(order).size !== 8 || order.some((id) => !expected.has(id)))
    fail('RANKING_INVALID', '初賽排名必須恰好包含八位非黑馬參賽者，且不得重複。');
  const entries = rankings(competition);
  const scoreById = new Map(entries.map((entry) => [entry.participantId, entry.score]));
  for (let index = 1; index < order.length; index += 1)
    if ((scoreById.get(order[index - 1]) ?? -1) < (scoreById.get(order[index]) ?? -1))
      fail('RANKING_INVALID', '排名必須依初賽積分由高至低。');
  const groups = tiedGroups(competition);
  const completed = Object.values(competition.matches).filter(
    (match) => match.type === 'tiebreak' && match.status === 'COMPLETED',
  );
  for (const [score, group] of groups.entries()) {
    if (group.length < 2) continue;
    const groupTiebreak = competition.groupTiebreaks?.[groupIdForScore(score)];
    if (groupTiebreak) {
      if (
        groupTiebreak.status !== 'COMPLETED' ||
        groupTiebreak.buckets.some((bucket) => bucket.length !== 1) ||
        !exactGroupBuckets(groupTiebreak, group)
      )
        fail('TIEBREAK_REQUIRED', '同分群的全員加賽尚未完成。');
      const expected = groupTiebreak.buckets.flat();
      const positions = group.map((id) => order.indexOf(id));
      const start = Math.min(...positions);
      if (
        start < 0 ||
        positions.some((position) => position < start || position >= start + group.length) ||
        !expected.every((id, index) => order[start + index] === id)
      )
        fail('TIEBREAK_CONFLICT', '確認排名與已完成的全員同分加賽結果矛盾。');
      continue;
    }
    if (group.length === 2) {
      const [a, b] = group;
      const evidence = completed.find(
        (match) => match.players.includes(a) && match.players.includes(b),
      );
      if (!evidence || !evidence.winner)
        fail('TIEBREAK_REQUIRED', '兩人同分群必須先完成一場加賽，且由勝者排在前面。');
      if (order.indexOf(evidence.winner) > order.indexOf(evidence.loser!))
        fail('TIEBREAK_CONFLICT', '確認排名與已完成的同分加賽結果矛盾。');
    } else {
      // A new multi-way tie cannot be satisfied by a collection of legacy
      // pair matches.  Historical records remain readable, but confirmation
      // of an unlocked competition must use one completed group result.
      fail('TIEBREAK_REQUIRED', '三人以上同分群必須完成全員同分加賽。');
    }
  }
}

/** Whether the competition has enough completed evidence to confirm ranking. */
export function canConfirmRanking(competition: Competition): boolean {
  try {
    if (
      competition.status !== 'TIEBREAK' ||
      !allPrelimComplete(competition) ||
      !!competition.activeMatchId ||
      !!competition.activeTiebreakId
    )
      return false;
    assertRankingOrder(competition, resolvedRankingOrder(competition));
    return true;
  } catch {
    return false;
  }
}

function applyConfirmRanking(
  competition: Competition,
  command: ConfirmRankingCommand,
  at: number,
): Competition {
  if (competition.status !== 'TIEBREAK' || !allPrelimComplete(competition))
    fail('INVALID_STATE', '四組初賽尚未全部完成。');
  ensureNoActiveMatch(competition);
  if (competition.activeTiebreakId)
    fail('TIEBREAK_REQUIRED', '目前仍有活動中的全員同分加賽。');
  assertRankingOrder(competition, command.order);
  competition.ranking = [...command.order];
  competition.audit.push({ type: 'ranking-confirmed', at, order: [...command.order] });
  competition.status = 'HORSE_DRAW';
  // A revealed online round belongs to the pre-ranking stage.  Clear its
  // public summary when ranking advances so stale stage data cannot be read
  // by a participant after the transition.
  competition.onlineRound = null;
  return bump(competition);
}

function applyHorseDraw(
  competition: Competition,
  command: HorseDrawCommand,
  at: number,
): Competition {
  if (
    competition.status !== 'HORSE_DRAW' ||
    !competition.ranking ||
    competition.ranking.length !== 8
  )
    fail('INVALID_STATE', '尚未完成八人排名，不能抽取黑馬挑戰名次。');
  if (competition.horseChallenge) fail('HORSE_ALREADY_DRAWN', '黑馬挑戰名次只能抽取一次。');
  const targetId = competition.ranking[command.rank - 1];
  if (!targetId) fail('HORSE_DRAW_INVALID', '挑戰名次必須介於第 1 至第 8 名。');
  if (Object.keys(competition.matches).length >= MAX_MATCHES)
    fail('MAX_MATCHES', `單一競賽最多只能有 ${MAX_MATCHES} 場比賽。`);
  const matchId = 'horse';
  const sequence =
    Math.max(0, ...Object.values(competition.matches).map((match) => match.sequence || 0)) + 1;
  competition.matches[matchId] = makeMatch(
    matchId,
    'horse',
    [competition.horseId, targetId],
    at,
    undefined,
    undefined,
    sequence,
  );
  competition.horseChallenge = {
    horseId: competition.horseId,
    rank: command.rank,
    targetId,
    matchId,
    result: null,
    winnerId: null,
    success: null,
    drawnAt: at,
    drawnRank: command.rank,
    battles: [
      {
        rank: command.rank,
        targetId,
        matchId,
        result: null,
        winnerId: null,
        startedAt: at,
      },
    ],
    achievedRank: null,
    nextRank: null,
    climbComplete: false,
  };
  competition.audit.push({ type: 'horse-draw', at, rank: command.rank, targetId });
  competition.activeMatchId = matchId;
  competition.status = 'HORSE_BATTLE';
  return bump(competition);
}

/**
 * Host advance after a completed horse battle. While the climb continues
 * (the horse won and has not reached rank 1) this creates the next battle
 * against the rank above — the horse may not stop voluntarily — and the
 * next challenged participant sees the new match in the public state.
 * Only a loss, reaching rank 1, or a legacy single-battle record confirms
 * the final ranking here.
 */
function applyFinalize(
  competition: Competition,
  command: FinalizeCommand,
  at: number,
): Competition {
  if (
    competition.status !== 'HORSE_BATTLE' ||
    !competition.ranking ||
    !competition.horseChallenge ||
    competition.activeMatchId ||
    !competition.horseChallenge.result
  )
    fail('HORSE_BATTLE_INCOMPLETE', '黑馬對決尚未完成。');
  const pending = pendingResultMatch(competition);
  assertResultAcknowledged(competition, pending, command.force);
  if (pending) pending.resultAdvancedAt = at;
  const { horseChallenge } = competition;
  const climb = horseClimbState(competition)!;

  if (!climb.complete && climb.nextRank !== null && climb.nextTargetId) {
    if (Object.keys(competition.matches).length >= MAX_MATCHES)
      fail('MAX_MATCHES', `單一競賽最多只能有 ${MAX_MATCHES} 場比賽。`);
    const nextRank = climb.nextRank as HorseChallenge['rank'];
    const matchId = `horse:${nextRank}`;
    if (competition.matches[matchId])
      fail('INVALID_STATE', `黑馬挑戰第 ${nextRank} 名的比賽已經存在。`);
    const sequence =
      Math.max(0, ...Object.values(competition.matches).map((match) => match.sequence || 0)) + 1;
    competition.matches[matchId] = makeMatch(
      matchId,
      'horse',
      [horseChallenge.horseId, climb.nextTargetId],
      at,
      undefined,
      undefined,
      sequence,
    );
    horseChallenge.rank = nextRank;
    horseChallenge.targetId = climb.nextTargetId;
    horseChallenge.matchId = matchId;
    horseChallenge.result = null;
    horseChallenge.winnerId = null;
    horseChallenge.success = null;
    delete horseChallenge.completedAt;
    horseChallenge.battles = [
      ...(horseChallenge.battles ?? []),
      {
        rank: nextRank,
        targetId: climb.nextTargetId,
        matchId,
        result: null,
        winnerId: null,
        startedAt: at,
      },
    ];
    horseChallenge.nextRank = null;
    horseChallenge.climbComplete = false;
    competition.audit.push({
      type: 'horse-climb',
      at,
      rank: nextRank,
      targetId: climb.nextTargetId,
    });
    competition.activeMatchId = matchId;
    competition.status = 'HORSE_BATTLE';
    competition.onlineRound = null;
    return bump(competition);
  }

  const finalRanking = [...competition.ranking];
  if (climb.achievedRank !== null) {
    // Insert at the highest rank the horse actually won: every player it
    // beat (and everyone below) shifts down one slot. This also covers a
    // mid-climb loss, which keeps the last secured rank.
    finalRanking.splice(climb.achievedRank - 1, 0, horseChallenge.horseId);
  } else {
    const targetIndex = finalRanking.indexOf(horseChallenge.targetId);
    if (targetIndex < 0) fail('FINAL_RANKING_INVALID', '找不到黑馬挑戰對象的原排名。');
    // A failed first challenge goes immediately below the challenged rank.
    // This keeps the target in place and shifts every lower-ranked
    // finalist down one slot; rank 8 naturally remains the ninth position.
    finalRanking.splice(targetIndex + 1, 0, horseChallenge.horseId);
  }
  if (new Set(finalRanking).size !== 9)
    fail('FINAL_RANKING_INVALID', '最終排名必須包含九位不同參賽者。');
  competition.finalRanking = finalRanking;
  competition.awardRevealStep = 0;
  competition.audit.push({ type: 'finalized', at, finalRanking: [...finalRanking] });
  competition.status = 'FINALIZED';
  return bump(competition);
}

const AWARD_SPECS: Omit<Award, 'participantId'>[] = [
  { rank: 1, name: '森福德的祕寶', amount: null, description: '神秘獎項' },
  { rank: 2, name: 'BB 幫你刷', amount: null, description: '金額未揭曉' },
  { rank: 3, name: '現金獎', amount: 10000, description: 'NT$10,000' },
  { rank: 4, name: '現金獎', amount: 8800, description: 'NT$8,800' },
  { rank: 5, name: '現金獎', amount: 8600, description: 'NT$8,600' },
  { rank: 6, name: '現金獎', amount: 8000, description: 'NT$8,000' },
  { rank: 7, name: '現金獎', amount: 6800, description: 'NT$6,800' },
  { rank: 8, name: '現金獎', amount: 6600, description: 'NT$6,600' },
  { rank: 9, name: '現金獎', amount: 6000, description: 'NT$6,000' },
];

/** Ceremony reveal step; legacy finalized records count as fully revealed. */
export function awardRevealStep(competition: Competition): number {
  const step = competition.awardRevealStep;
  if (typeof step === 'number' && Number.isInteger(step)) return Math.min(3, Math.max(0, step));
  return competition.finalRanking ? 3 : 0;
}

/** Whether a final rank is publicly revealed at the given ceremony step. */
export function isAwardRankRevealed(step: number, rank: number): boolean {
  if (rank > 3) return true;
  return step >= 4 - rank;
}

function applyAwardReveal(
  competition: Competition,
  command: AwardRevealCommand,
  at: number,
): Competition {
  if (competition.status !== 'FINALIZED' || !competition.finalRanking)
    fail('INVALID_STATE', '尚未進入最終排名，不能揭曉前三名。');
  const current = awardRevealStep(competition);
  if (command.step !== current + 1)
    fail('INVALID_STATE', '前三名必須依第 3 名、第 2 名、第 1 名的順序逐段揭曉。');
  competition.awardRevealStep = command.step;
  competition.audit.push({ type: 'award-reveal', at, step: command.step });
  return bump(competition);
}

function applyAwards(competition: Competition, at: number): Competition {
  if (
    competition.status !== 'FINALIZED' ||
    !competition.finalRanking ||
    competition.finalRanking.length !== 9
  )
    fail('INVALID_STATE', '尚未完成九人最終排名，不能配發獎項。');
  if (competition.awards) fail('AWARDS_ALREADY_ISSUED', '獎項已經配發。');
  if (awardRevealStep(competition) < 3)
    fail('INVALID_STATE', '請先逐段揭曉前三名，再確認頒獎結果。');
  competition.awardRevealStep = 3;
  competition.awards = AWARD_SPECS.map((spec, index) => ({
    ...spec,
    participantId: competition.finalRanking![index],
  }));
  competition.audit.push({ type: 'awards', at, awards: clone(competition.awards) });
  competition.status = 'AWARDS';
  return bump(competition);
}

function isCommandType(value: unknown): value is CompetitionCommand['type'] {
  return (
    value === 'start-next' ||
    value === 'submit-round' ||
    value === 'correct-round' ||
    value === 'reshuffle' ||
    value === 'create-tiebreak' ||
    value === 'start-group-tiebreak' ||
    value === 'confirm-ranking' ||
    value === 'horse-draw' ||
    value === 'finalize' ||
    value === 'awards' ||
    value === 'award-reveal'
  );
}

function commandObject(value: unknown): Record<string, unknown> {
  if (!isRecord(value) || !isCommandType(value.type))
    fail('UNKNOWN_COMMAND', '未知或缺少競賽指令類型。');
  return value;
}

function validMatchId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 160;
}

/** Runtime boundary parser. Backend envelopes must call this before the reducer. */
export function parseCompetitionCommand(value: unknown): CompetitionCommand {
  const command = commandObject(value);
  switch (command.type) {
    case 'start-next':
    case 'finalize':
      if (command.force !== undefined && typeof command.force !== 'boolean')
        fail('INVALID_COMMAND', '強制推進欄位錯誤。');
      return {
        type: command.type,
        ...(command.force === true ? { force: true } : {}),
      } as CompetitionCommand;
    case 'awards':
      return { type: command.type } as CompetitionCommand;
    case 'award-reveal':
      if (command.step !== 1 && command.step !== 2 && command.step !== 3)
        fail('INVALID_COMMAND', '揭曉步驟必須是 1、2 或 3。');
      return { type: 'award-reveal', step: command.step };
    case 'submit-round':
      if (
        !validMatchId(command.matchId) ||
        !Number.isInteger(command.roundNumber) ||
        (command.roundNumber as number) < 1 ||
        typeof command.requestId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,100}$/.test(command.requestId) ||
        command.requestId === '__proto__' ||
        command.requestId === 'constructor' ||
        command.requestId === 'prototype'
      )
        fail('INVALID_COMMAND', '提交回合指令欄位錯誤。');
      normalizeCards(command.cards);
      return {
        type: 'submit-round',
        matchId: command.matchId as string,
        roundNumber: command.roundNumber as number,
        cards: command.cards as FourCards,
        requestId: command.requestId as string,
      };
    case 'correct-round':
      if (
        !validMatchId(command.matchId) ||
        !Number.isInteger(command.roundNumber) ||
        (command.roundNumber as number) < 1 ||
        typeof command.reason !== 'string' ||
        command.reason.trim().length === 0 ||
        command.reason.length > 1000
      )
        fail('INVALID_COMMAND', '更正回合指令欄位錯誤。');
      normalizeCards(command.cards);
      return {
        type: 'correct-round',
        matchId: command.matchId as string,
        roundNumber: command.roundNumber as number,
        cards: command.cards as FourCards,
        reason: command.reason as string,
      };
    case 'reshuffle':
      if (!validMatchId(command.matchId)) fail('INVALID_COMMAND', '洗牌指令缺少 matchId。');
      return { type: 'reshuffle', matchId: command.matchId };
    case 'create-tiebreak':
      if (
        !Array.isArray(command.players) ||
        command.players.length !== 2 ||
        !participant(command.players[0]) ||
        !participant(command.players[1])
      )
        fail('INVALID_COMMAND', '同分加賽必須指定兩位已知參賽者。');
      return {
        type: 'create-tiebreak',
        players: [command.players[0], command.players[1]] as [ParticipantId, ParticipantId],
      };
    case 'start-group-tiebreak':
      if (!Number.isInteger(command.score) || (command.score as number) < 0)
        fail('INVALID_COMMAND', '同分加賽分數必須是非負整數。');
      return { type: 'start-group-tiebreak', score: command.score as number };
    case 'confirm-ranking':
      if (
        !Array.isArray(command.order) ||
        command.order.length !== 8 ||
        command.order.some((id) => !participant(id))
      )
        fail('INVALID_COMMAND', '確認排名必須包含八位已知參賽者。');
      return { type: 'confirm-ranking', order: [...command.order] as ParticipantId[] };
    case 'horse-draw':
      if (
        !Number.isInteger(command.rank) ||
        (command.rank as number) < 1 ||
        (command.rank as number) > 8
      )
        fail('INVALID_COMMAND', '黑馬挑戰名次必須介於 1 至 8。');
      return { type: 'horse-draw', rank: command.rank as HorseDrawCommand['rank'] };
  }
  fail('INVALID_COMMAND', '無法解析競賽指令。');
}

function normalizeRound(raw: unknown): MatchRound | null {
  if (!isRecord(raw)) return null;
  const roundNumber = Number(raw.roundNumber ?? raw.id);
  if (!Number.isInteger(roundNumber) || roundNumber < 1) return null;
  const cards = (() => {
    try {
      return normalizeCards(raw.cards);
    } catch {
      return null;
    }
  })();
  if (!cards) return null;
  const score = scoreCards(cards);
  const totals =
    Array.isArray(raw.totals) && raw.totals.length === 2
      ? ([Number(raw.totals[0]) || 0, Number(raw.totals[1]) || 0] as [number, number])
      : ([...score.roundScores] as [number, number]);
  return {
    id: String(raw.id ?? roundNumber),
    roundNumber,
    cards,
    pointValues: score.pointValues,
    points: [...score.pointValues] as [number, number],
    suitValues: score.suitValues,
    pointWinner: score.pointWinner,
    pointDifference: score.pointDifference,
    basePoints: score.basePoints,
    multiplier: score.multiplier,
    scores:
      Array.isArray(raw.scores) && raw.scores.length === 2
        ? ([Number(raw.scores[0]) || 0, Number(raw.scores[1]) || 0] as [number, number])
        : score.roundScores,
    roundScores: score.roundScores,
    totals,
    shuffleNumber: Number(raw.shuffleNumber) || 0,
    ...(typeof raw.requestId === 'string' ? { requestId: raw.requestId } : {}),
    submittedAt: Number(raw.submittedAt) || 0,
    ...(Number.isFinite(Number(raw.correctedAt)) ? { correctedAt: Number(raw.correctedAt) } : {}),
    ...(typeof raw.correctionReason === 'string' ? { correctionReason: raw.correctionReason } : {}),
  };
}

function normalizeMatch(id: string, raw: unknown): Match | null {
  const value = isRecord(raw) ? raw : {};
  const rounds: Record<string, MatchRound> = {};
  const rawRounds = value.rounds;
  if (isRecord(rawRounds))
    for (const [key, item] of Object.entries(rawRounds)) {
      const round = normalizeRound(item);
      if (!round) return null;
      rounds[String(round.roundNumber || key)] = round;
    }
  else if (Array.isArray(rawRounds))
    for (const [index, item] of rawRounds.entries()) {
      // Firebase represents dense one-based keys as an array with a null at 0.
      if (index === 0 && item == null) continue;
      const round = normalizeRound(item);
      if (!round || round.roundNumber !== index) return null;
      rounds[String(round.roundNumber)] = round;
    }
  if (
    !(
      Array.isArray(value.players) &&
      value.players.length === 2 &&
      participant(value.players[0]) &&
      participant(value.players[1])
    )
  )
    return null;
  const players = [value.players[0], value.players[1]] as [ParticipantId, ParticipantId];
  const totals: [number, number] =
    Array.isArray(value.totals) && value.totals.length === 2
      ? [Number(value.totals[0]) || 0, Number(value.totals[1]) || 0]
      : Array.isArray(value.scores) && value.scores.length === 2
        ? [Number(value.scores[0]) || 0, Number(value.scores[1]) || 0]
        : [0, 0];
  const status =
    value.status === 'COMPLETED' || value.status === 'ACTIVE' || value.status === 'PENDING'
      ? value.status
      : Object.keys(rounds).length
        ? 'ACTIVE'
        : 'PENDING';
  const usedCards = Array.isArray(value.usedCards)
    ? value.usedCards.filter((key): key is string => typeof key === 'string')
    : [];
  const shuffleEvents = Array.isArray(value.shuffleEvents)
    ? value.shuffleEvents
        .filter(isRecord)
        .map((event, index) => ({
          type: 'shuffle' as const,
          at: Number(event.at) || 0,
          number: Number(event.number) || index,
          reason:
            event.reason === 'remaining-under-four'
              ? ('remaining-under-four' as const)
              : ('match-start' as const),
          usedBefore: Number(event.usedBefore) || 0,
        }))
    : [];
  const currentRound =
    Number(value.currentRound) ||
    Object.keys(rounds)
      .map(Number)
      .sort((a, b) => b - a)[0] ||
    0;
  return {
    id,
    sequence: Number(value.sequence) || 0,
    type: value.type === 'tiebreak' || value.type === 'horse' ? value.type : 'preliminary',
    ...(value.groupId && GROUPS.some((group) => group.id === value.groupId)
      ? { groupId: value.groupId as GroupId }
      : {}),
    players,
    status,
    currentRound,
    nextRound: Number(value.nextRound) || currentRound + 1,
    rounds,
    totals,
    scores: [...totals] as [number, number],
    winner: participant(value.winner) ? value.winner : null,
    loser: participant(value.loser) ? value.loser : null,
    usedCards,
    shuffleNumber: Number(value.shuffleNumber) || 0,
    shuffleEvents,
    requestLog:
      isRecord(value.requestLog) || Array.isArray(value.requestLog)
        ? Object.fromEntries(
            Object.entries(value.requestLog).filter(
              (entry): entry is [string, string] => typeof entry[1] === 'string',
            ),
          )
        : {},
    ...(Number.isFinite(Number(value.completedAt))
      ? { completedAt: Number(value.completedAt) }
      : {}),
    ...(Number.isFinite(Number(value.tiebreakScore))
      ? { tiebreakScore: Number(value.tiebreakScore) }
      : {}),
    ...(isRecord(value.resultAck)
      ? {
          resultAck: Object.fromEntries(
            Object.entries(value.resultAck).filter(
              (entry): entry is [ParticipantId, number] =>
                players.includes(entry[0] as ParticipantId) &&
                typeof entry[1] === 'number' &&
                Number.isFinite(entry[1]),
            ),
          ) as Partial<Record<ParticipantId, number>>,
        }
      : {}),
    ...(Number.isFinite(Number(value.resultAdvancedAt))
      ? { resultAdvancedAt: Number(value.resultAdvancedAt) }
      : {}),
  };
}

function normalizeParticipantList(value: unknown, minimum = 1): ParticipantId[] | null {
  if (!Array.isArray(value)) return null;
  const result = value.filter((entry): entry is ParticipantId => participant(entry));
  if (result.length !== value.length || result.length < minimum || new Set(result).size !== result.length)
    return null;
  return result;
}

function normalizeGroupRound(raw: unknown): GroupTiebreakRound | null {
  if (!isRecord(raw)) return null;
  const roundNumber = Number(raw.roundNumber ?? raw.id);
  if (!Number.isInteger(roundNumber) || roundNumber < 1) return null;
  const players = normalizeParticipantList(raw.players, 2);
  if (!players || players.length > 8) return null;
  const cards: Partial<Record<ParticipantId, CardPair>> = {};
  const cardKeys = new Set<string>();
  if (raw.cards !== undefined && raw.cards !== null && !isRecord(raw.cards)) return null;
  if (isRecord(raw.cards)) {
    for (const [id, value] of Object.entries(raw.cards)) {
      if (!players.includes(id as ParticipantId)) continue;
      try {
        const pair = cardPair(value);
        validateSlotUses([pair, pair]);
        for (const card of pair) {
          const key = cardKey(card);
          if (cardKeys.has(key)) return null;
          cardKeys.add(key);
        }
        cards[id as ParticipantId] = pair;
      } catch {
        return null;
      }
    }
  }
  const numericValues = (
    rawValue: unknown,
    minimum: number,
    maximum: number,
  ): Partial<Record<ParticipantId, number>> | null => {
    if (rawValue === undefined || rawValue === null) return {};
    if (!isRecord(rawValue)) return null;
    const result: Partial<Record<ParticipantId, number>> = {};
    for (const [id, value] of Object.entries(rawValue)) {
      if (!players.includes(id as ParticipantId)) continue;
      const number = Number(value);
      if (!Number.isInteger(number) || number < minimum || number > maximum) return null;
      result[id as ParticipantId] = number;
    }
    return result;
  };
  const pointValues = numericValues(raw.pointValues, 1, 13);
  const suitValues = numericValues(raw.suitValues, 1, 4);
  if (!pointValues || !suitValues) return null;
  if (!Array.isArray(raw.buckets)) return null;
  const buckets: ParticipantId[][] = [];
  const seen = new Set<ParticipantId>();
  for (const rawBucket of raw.buckets) {
    const bucket = normalizeParticipantList(rawBucket, 1);
    if (!bucket || bucket.some((id) => seen.has(id))) return null;
    bucket.forEach((id) => seen.add(id));
    buckets.push(bucket);
  }
  if (seen.size !== players.length || players.some((id) => !seen.has(id))) return null;
  const revealedAt = Number(raw.revealedAt);
  if (!Number.isFinite(revealedAt)) return null;
  return {
    id: typeof raw.id === 'string' ? raw.id : String(roundNumber),
    roundNumber,
    players,
    cards,
    pointValues,
    suitValues,
    buckets,
    revealedAt,
  };
}

function normalizeGroupTiebreak(id: string, raw: unknown): GroupTiebreak | null {
  if (!isRecord(raw)) return null;
  const score = Number(raw.score);
  const players = normalizeParticipantList(raw.players, 2);
  if (!Number.isInteger(score) || score < 0 || !players || players.length > 8) return null;
  if (!Array.isArray(raw.buckets)) return null;
  const buckets: ParticipantId[][] = [];
  const seen = new Set<ParticipantId>();
  for (const rawBucket of raw.buckets) {
    const bucket = normalizeParticipantList(rawBucket, 1);
    if (!bucket || bucket.some((entry) => !players.includes(entry) || seen.has(entry))) return null;
    bucket.forEach((entry) => seen.add(entry));
    buckets.push(bucket);
  }
  if (seen.size !== players.length) return null;
  const rounds: Record<string, GroupTiebreakRound> = {};
  const rawRounds = raw.rounds;
  const roundEntries = isRecord(rawRounds)
    ? Object.entries(rawRounds)
    : Array.isArray(rawRounds)
      ? rawRounds.flatMap((entry, index) => (entry == null ? [] : [[String(index), entry] as [string, unknown]]))
      : [];
  for (const [key, value] of roundEntries) {
    const round = normalizeGroupRound(value);
    if (!round || !round.players.every((entry) => players.includes(entry))) return null;
    rounds[String(round.roundNumber || key)] = round;
  }
  const status = raw.status === 'COMPLETED' || raw.status === 'ACTIVE' ? raw.status : null;
  if (!status) return null;
  const nextRound = Number(raw.nextRound);
  const shuffleNumber = Number(raw.shuffleNumber);
  if (!Number.isInteger(nextRound) || nextRound < 1 || !Number.isInteger(shuffleNumber) || shuffleNumber < 0)
    return null;
  const usedCards = Array.isArray(raw.usedCards)
    ? raw.usedCards.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const shuffleEvents = Array.isArray(raw.shuffleEvents)
    ? raw.shuffleEvents.filter(isRecord).map((event, index) => ({
        type: 'shuffle' as const,
        at: Number(event.at) || 0,
        number: Number(event.number) || index,
        reason:
          event.reason === 'remaining-under-four'
            ? ('remaining-under-four' as const)
            : ('match-start' as const),
        usedBefore: Number(event.usedBefore) || 0,
      }))
    : [];
  return {
    id,
    score,
    players,
    buckets,
    status,
    nextRound,
    rounds,
    usedCards,
    shuffleNumber,
    shuffleEvents,
  };
}

function normalizeHorseBattle(raw: unknown): HorseBattle | null {
  if (!isRecord(raw)) return null;
  const targetId = participant(raw.targetId) ? raw.targetId : null;
  const rank = Number(raw.rank);
  if (
    !targetId ||
    !Number.isInteger(rank) ||
    rank < 1 ||
    rank > 8 ||
    typeof raw.matchId !== 'string' ||
    !raw.matchId
  )
    return null;
  return {
    rank: rank as HorseBattle['rank'],
    targetId,
    matchId: raw.matchId,
    result: raw.result === 'success' || raw.result === 'failure' ? raw.result : null,
    winnerId: participant(raw.winnerId) ? raw.winnerId : null,
    startedAt: Number(raw.startedAt) || 0,
    ...(Number.isFinite(Number(raw.completedAt)) && raw.completedAt !== undefined && raw.completedAt !== null
      ? { completedAt: Number(raw.completedAt) }
      : {}),
  };
}

function normalizeHorseChallenge(raw: Record<string, unknown>): HorseChallenge | null {
  const horseId = participant(raw.horseId) ? raw.horseId : null;
  const targetId = participant(raw.targetId) ? raw.targetId : null;
  const rank = Number(raw.rank);
  if (
    !horseId ||
    !targetId ||
    !Number.isInteger(rank) ||
    rank < 1 ||
    rank > 8 ||
    typeof raw.matchId !== 'string'
  )
    return null;
  // RTDB drops nulls, so a stored climb record may lose achievedRank /
  // nextRank while they are null; their presence is restored from `battles`.
  const rawBattles = Array.isArray(raw.battles)
    ? raw.battles
    : isRecord(raw.battles)
      ? Object.entries(raw.battles)
          .sort(([a], [b]) => Number(a) - Number(b))
          .map(([, value]) => value)
      : null;
  const battles = rawBattles
    ? rawBattles.flatMap((value) => {
        const battle = normalizeHorseBattle(value);
        return battle ? [battle] : [];
      })
    : null;
  if (rawBattles && (!battles || battles.length !== rawBattles.length || battles.length === 0))
    return null;
  const drawnRank = Number(raw.drawnRank);
  const achievedRank = Number(raw.achievedRank);
  const nextRank = Number(raw.nextRank);
  return {
    horseId,
    rank: rank as HorseChallenge['rank'],
    targetId,
    matchId: raw.matchId,
    ...(Number.isInteger(raw.cardIndex) && Number(raw.cardIndex) >= 0 && Number(raw.cardIndex) <= 7
      ? { cardIndex: Number(raw.cardIndex) }
      : {}),
    result: raw.result === 'success' || raw.result === 'failure' ? raw.result : null,
    winnerId: participant(raw.winnerId) ? raw.winnerId : null,
    success: typeof raw.success === 'boolean' ? raw.success : null,
    drawnAt: Number(raw.drawnAt) || 0,
    ...(Number.isFinite(Number(raw.completedAt)) && raw.completedAt !== undefined && raw.completedAt !== null
      ? { completedAt: Number(raw.completedAt) }
      : {}),
    ...(battles
      ? {
          drawnRank: (Number.isInteger(drawnRank) && drawnRank >= 1 && drawnRank <= 8
            ? drawnRank
            : battles[0].rank) as HorseChallenge['rank'],
          battles,
          achievedRank:
            Number.isInteger(achievedRank) && achievedRank >= 1 && achievedRank <= 8
              ? achievedRank
              : null,
          nextRank:
            Number.isInteger(nextRank) && nextRank >= 1 && nextRank <= 8 ? nextRank : null,
          climbComplete: raw.climbComplete === true,
        }
      : {}),
  };
}

function normalizeHorseDrawState(raw: unknown): HorseDrawState | null {
  if (!isRecord(raw)) return null;
  const rawPhase = raw.phase;
  if (rawPhase !== 'DRAWN' && rawPhase !== 'FLIPPING' && rawPhase !== 'REVEALED' && rawPhase !== 'CONFIRMED') return null;
  const cardIndex = Number(raw.cardIndex);
  const selectedAt = Number(raw.selectedAt);
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex > 7 || !Number.isFinite(selectedAt))
    return null;

  const optionalTime = (key: string): number | undefined => {
    if (raw[key] === undefined || raw[key] === null) return undefined;
    const value = Number(raw[key]);
    return Number.isFinite(value) ? value : undefined;
  };
  const revealStartedAt = optionalTime('revealStartedAt');
  const revealAt = optionalTime('revealAt');
  const revealedAt = optionalTime('revealedAt');
  const confirmedAt = optionalTime('confirmedAt');
  const battleStartedAt = optionalTime('battleStartedAt');
  const rankValue = raw.rank === undefined || raw.rank === null ? undefined : Number(raw.rank);
  const rank =
    rankValue === undefined
      ? undefined
      : Number.isInteger(rankValue) && rankValue >= 1 && rankValue <= 8
        ? (rankValue as HorseDrawState['rank'])
        : null;
  const targetId = raw.targetId === undefined || raw.targetId === null
    ? undefined
    : participant(raw.targetId)
      ? raw.targetId
      : null;
  if (rank === null || targetId === null) return null;
  if ((rank === undefined) !== (targetId === undefined)) return null;
  if ((revealStartedAt === undefined) !== (revealAt === undefined)) return null;
  if (revealStartedAt !== undefined && revealAt !== undefined &&
      (revealAt < revealStartedAt || revealStartedAt < selectedAt)) return null;

  // Legacy records published rank/targetId from FLIPPING onwards and let the
  // host start straight from REVEALED.  A legacy battle that already started
  // is treated as confirmed; a legacy REVEALED record that has not started
  // becomes "awaiting the horse's confirmation" and its outcome is stripped
  // from the public shape until the owner confirms.
  const phase: HorseDrawPhase =
    battleStartedAt !== undefined && rawPhase === 'REVEALED' ? 'CONFIRMED' : rawPhase;
  const effectiveConfirmedAt =
    confirmedAt ?? (phase === 'CONFIRMED' ? battleStartedAt ?? revealedAt : undefined);

  if (phase === 'DRAWN' && (revealedAt !== undefined || confirmedAt !== undefined || battleStartedAt !== undefined)) return null;
  if (phase !== 'DRAWN' && (revealStartedAt === undefined || revealAt === undefined)) return null;
  if (phase === 'FLIPPING' && (revealedAt !== undefined || confirmedAt !== undefined || battleStartedAt !== undefined)) return null;
  if ((phase === 'REVEALED' || phase === 'CONFIRMED') && revealedAt === undefined) return null;
  if (phase === 'REVEALED' && (confirmedAt !== undefined || battleStartedAt !== undefined)) return null;
  if (phase === 'CONFIRMED' && (effectiveConfirmedAt === undefined || rank === undefined || targetId === undefined)) return null;
  if (battleStartedAt !== undefined && phase !== 'CONFIRMED') return null;

  const publishOutcome = phase === 'CONFIRMED';
  return {
    phase,
    cardIndex,
    selectedAt,
    ...(revealStartedAt === undefined ? {} : { revealStartedAt }),
    ...(revealAt === undefined ? {} : { revealAt }),
    ...(revealedAt === undefined ? {} : { revealedAt }),
    ...(effectiveConfirmedAt === undefined ? {} : { confirmedAt: effectiveConfirmedAt }),
    ...(publishOutcome && rank !== undefined ? { rank } : {}),
    ...(publishOutcome && targetId !== undefined ? { targetId } : {}),
    ...(battleStartedAt === undefined ? {} : { battleStartedAt }),
  };
}

function normalizeOnlineRoundSummary(raw: unknown): OnlineRoundSummary | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id : '';
  const matchId = typeof raw.matchId === 'string' ? raw.matchId : '';
  const roundNumber = Number(raw.roundNumber);
  const dealtAt = Number(raw.dealtAt);
  const dealEndsAt = Number(raw.dealEndsAt);
  const deckRemaining = Number(raw.deckRemaining);
  if (
    !/^[A-Za-z0-9:_-]{1,200}$/.test(id) ||
    !/^[A-Za-z0-9:_-]{1,160}$/.test(matchId) ||
    !Number.isInteger(roundNumber) ||
    roundNumber < 1 ||
    !Number.isFinite(dealtAt) ||
    !Number.isFinite(dealEndsAt) ||
    dealEndsAt < dealtAt ||
    !Number.isInteger(deckRemaining) ||
    deckRemaining < 0 ||
    deckRemaining > 52 ||
    (raw.phase !== 'SELECTING' && raw.phase !== 'REVEALED')
  )
    return null;
  const ready: Partial<Record<ParticipantId, true>> = {};
  if (isRecord(raw.ready))
    for (const [idValue, readyValue] of Object.entries(raw.ready))
      if (participant(idValue) && readyValue === true) ready[idValue] = true;
  const players =
    raw.players === undefined
      ? undefined
      : Array.isArray(raw.players) &&
          raw.players.every(participant) &&
          raw.players.length >= 2 &&
          raw.players.length <= 8 &&
          new Set(raw.players).size === raw.players.length
        ? ([...raw.players] as ParticipantId[])
        : null;
  if (players === null) return null;
  return {
    id,
    matchId,
    roundNumber,
    phase: raw.phase,
    dealtAt,
    dealEndsAt,
    ready,
    deckRemaining,
    ...(players ? { players } : {}),
  };
}

function isAward(value: unknown): value is Award {
  return (
    isRecord(value) &&
    Number.isInteger(value.rank) &&
    typeof value.name === 'string' &&
    (value.amount === null || value.amount === undefined || typeof value.amount === 'number') &&
    typeof value.description === 'string' &&
    participant(value.participantId)
  );
}

function normalizeAward(value: unknown): Award | null {
  if (!isAward(value)) return null;
  return {
    rank: value.rank,
    name: value.name,
    amount: value.amount ?? null,
    description: value.description,
    participantId: value.participantId,
  };
}

function isCorrectionAudit(value: unknown): value is CorrectionAudit {
  return (
    isRecord(value) &&
    value.type === 'correction' &&
    Number.isFinite(Number(value.at)) &&
    typeof value.matchId === 'string' &&
    Number.isInteger(value.roundNumber) &&
    typeof value.reason === 'string' &&
    !!normalizeRound(value.old) &&
    !!normalizeRound(value.new)
  );
}

function isActionAudit(value: unknown): value is ActionAudit {
  return (
    isRecord(value) &&
    (value.type === 'ranking-confirmed' ||
      value.type === 'horse-draw' ||
      value.type === 'horse-climb' ||
      value.type === 'finalized' ||
      value.type === 'awards' ||
      value.type === 'award-reveal') &&
    Number.isFinite(Number(value.at))
  );
}

/**
 * Restore a competition document after an RTDB JSON round-trip. RTDB drops
 * nulls and empty maps/arrays, so lifecycle fields and nested maps are filled.
 */
export function normalizeCompetition(raw: unknown): Competition | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) fail('INVALID_STATE', '競賽資料格式錯誤。');
  if (!validateAssignments(raw.assignments))
    fail('INVALID_ASSIGNMENTS', '競賽分組資料不完整或不合法。');
  const assignments = raw.assignments as Record<ParticipantId, GroupId>;
  const matches: Record<string, Match> = {};
  if (isRecord(raw.matches))
    for (const [id, match] of Object.entries(raw.matches)) {
      if (!/^[A-Za-z0-9:_-]{1,160}$/.test(id))
        fail('INVALID_STATE', `競賽比賽識別碼 ${id} 不合法。`);
      const normalized = normalizeMatch(id, match);
      if (!normalized) fail('INVALID_STATE', `競賽比賽 ${id} 的資料格式錯誤。`);
      matches[id] = normalized;
    }
  const horseId = participant(raw.horseId)
    ? raw.horseId
    : PARTICIPANTS.find((entry) => assignments[entry.id] === 'dark_horse')?.id;
  if (!horseId) fail('INVALID_ASSIGNMENTS', '競賽資料缺少黑馬身份。');
  const statuses: CompetitionStatus[] = [
    'NOT_STARTED',
    'PRELIMINARY',
    'TIEBREAK',
    'HORSE_DRAW',
    'HORSE_BATTLE',
    'FINALIZED',
    'AWARDS',
  ];
  const status = statuses.includes(raw.status as CompetitionStatus)
    ? (raw.status as CompetitionStatus)
    : 'NOT_STARTED';
  const awards = Array.isArray(raw.awards)
    ? raw.awards.flatMap((value) => {
        const award = normalizeAward(value);
        return award ? [award] : [];
      })
    : undefined;
  const groupTiebreaks: Record<string, GroupTiebreak> = {};
  const rawGroups = raw.groupTiebreaks;
  const groupEntries = isRecord(rawGroups)
    ? Object.entries(rawGroups)
    : Array.isArray(rawGroups)
      ? rawGroups.flatMap((entry, index) => (entry == null ? [] : [[String(index), entry] as [string, unknown]]))
      : [];
  for (const [id, value] of groupEntries) {
    if (
      !/^[A-Za-z0-9:_-]{1,160}$/.test(id) ||
      id === '__proto__' ||
      id === 'constructor' ||
      id === 'prototype'
    )
      fail('INVALID_STATE', `同分加賽識別碼 ${id} 不合法。`);
    const group = normalizeGroupTiebreak(id, value);
    if (!group) fail('INVALID_STATE', `同分加賽 ${id} 的資料格式錯誤。`);
    groupTiebreaks[id] = group;
  }
  const activeTiebreakId =
    typeof raw.activeTiebreakId === 'string' && raw.activeTiebreakId
      ? raw.activeTiebreakId
      : null;
  if (activeTiebreakId && !groupTiebreaks[activeTiebreakId])
    fail('INVALID_STATE', '活動中的同分加賽不存在。');
  if (activeTiebreakId && groupTiebreaks[activeTiebreakId].status !== 'ACTIVE')
    fail('INVALID_STATE', '已完成的同分加賽不能標示為活動中。');
  const horseDrawState =
    raw.horseDrawState === undefined || raw.horseDrawState === null
      ? undefined
      : normalizeHorseDrawState(raw.horseDrawState);
  if (raw.horseDrawState !== undefined && raw.horseDrawState !== null && !horseDrawState)
    fail('INVALID_STATE', '黑馬抽牌展示狀態格式錯誤。');
  const normalized: Competition = {
    id: typeof raw.id === 'string' ? raw.id : '',
    eventId: typeof raw.eventId === 'string' ? raw.eventId : '',
    drawId: typeof raw.drawId === 'string' ? raw.drawId : typeof raw.id === 'string' ? raw.id : '',
    eventRound: Number(raw.eventRound) || 0,
    createdAt: Number(raw.createdAt) || 0,
    updatedAt: Number(raw.updatedAt) || Number(raw.createdAt) || 0,
    version: Number.isInteger(raw.version) && Number(raw.version) >= 0 ? Number(raw.version) : 0,
    status,
    assignments: assignments as Record<ParticipantId, GroupId>,
    horseId,
    matches,
    activeMatchId:
      typeof raw.activeMatchId === 'string' && raw.activeMatchId ? raw.activeMatchId : null,
    preliminaryOrder:
      Array.isArray(raw.preliminaryOrder) &&
      raw.preliminaryOrder.length === PRELIMINARY_GROUPS.length &&
      new Set(raw.preliminaryOrder).size === PRELIMINARY_GROUPS.length &&
      raw.preliminaryOrder.every((group) =>
        PRELIMINARY_GROUPS.includes(group as (typeof PRELIMINARY_GROUPS)[number]),
      )
        ? ([...raw.preliminaryOrder] as GroupId[])
        : [...PRELIMINARY_GROUPS],
    ranking:
      Array.isArray(raw.ranking) && raw.ranking.length ? raw.ranking.filter(participant) : null,
    horseChallenge: isRecord(raw.horseChallenge)
      ? normalizeHorseChallenge(raw.horseChallenge)
      : null,
    ...(horseDrawState ? { horseDrawState } : {}),
    finalRanking:
      Array.isArray(raw.finalRanking) && raw.finalRanking.length
        ? raw.finalRanking.filter(participant)
        : null,
    ...(awards && awards.length ? { awards } : {}),
    ...(Number.isInteger(raw.awardRevealStep) &&
    Number(raw.awardRevealStep) >= 0 &&
    Number(raw.awardRevealStep) <= 3
      ? { awardRevealStep: Number(raw.awardRevealStep) }
      : {}),
    groupTiebreaks,
    activeTiebreakId,
    audit: Array.isArray(raw.audit)
      ? raw.audit.filter(
          (value): value is CompetitionAudit => isCorrectionAudit(value) || isActionAudit(value),
        )
      : [],
    onlineRound: normalizeOnlineRoundSummary(raw.onlineRound),
  };
  assertBounds(normalized);
  return normalized;
}

/** Create the independent competition document for one revealed draw. */
export function createCompetition(event: EventSnapshot, now = Date.now()): Competition {
  if (!event?.draw) fail('DRAW_REQUIRED', '必須先完成分菜，才能建立競賽。');
  if (!validateAssignments(event.draw.assignments))
    fail('INVALID_ASSIGNMENTS', '分菜結果不是四組各兩人及一位黑馬。');
  const horseId = PARTICIPANTS.find(
    (entry) => event.draw!.assignments[entry.id] === 'dark_horse',
  )?.id;
  if (!horseId) fail('INVALID_ASSIGNMENTS', '分菜結果缺少黑馬。');
  const competition: Competition = {
    id: event.draw.id,
    eventId: event.id,
    drawId: event.draw.id,
    eventRound: event.round,
    createdAt: now,
    updatedAt: now,
    version: 0,
    status: 'NOT_STARTED',
    assignments: clone(event.draw.assignments),
    horseId,
    matches: {},
    activeMatchId: null,
    preliminaryOrder: [...PRELIMINARY_GROUPS],
    ranking: null,
    horseChallenge: null,
    finalRanking: null,
    groupTiebreaks: {},
    activeTiebreakId: null,
    audit: [],
    onlineRound: null,
  };
  assertBounds(competition);
  return competition;
}

/** Pure state transition. The backend is responsible for auth and CAS. */
export function applyCompetitionCommand(
  input: Competition,
  rawCommand: CompetitionCommand,
  now = Date.now(),
): Competition {
  const command = parseCompetitionCommand(rawCommand);
  const competition = normalizeCompetition(input);
  if (!competition) fail('INVALID_STATE', '競賽資料不存在。');
  const at = nowValue(now);
  const beforeVersion = competition.version;
  let result: Competition;
  switch (command.type) {
    case 'start-next':
      result = applyStartNext(competition, command, at);
      break;
    case 'submit-round':
      result = applySubmitRound(competition, command, at);
      break;
    case 'correct-round':
      result = applyCorrection(competition, command, at);
      break;
    case 'reshuffle':
      result = applyReshuffle(competition, command, at);
      break;
    case 'create-tiebreak':
      result = applyCreateTiebreak(competition, command, at);
      break;
    case 'start-group-tiebreak':
      result = applyStartGroupTiebreak(competition, command, at);
      break;
    case 'confirm-ranking':
      result = applyConfirmRanking(competition, command, at);
      break;
    case 'horse-draw':
      result = applyHorseDraw(competition, command, at);
      break;
    case 'finalize':
      result = applyFinalize(competition, command, at);
      break;
    case 'awards':
      result = applyAwards(competition, at);
      break;
    case 'award-reveal':
      result = applyAwardReveal(competition, command, at);
      break;
  }
  if (result.version !== beforeVersion) result.updatedAt = at;
  return result;
}
