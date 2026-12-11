import {
  acknowledgeMatchResult as acknowledgeCompetitionResult,
  applyCompetitionCommand,
  groupTiebreakDealPlayers,
  normalizeCards,
  normalizeCompetition,
  recordGroupTiebreakRound,
  type Card,
  type Competition,
  type CompetitionCommand,
  type CardPair,
  type GroupTiebreak,
  type HorseDrawPhase,
  type HorseDrawState,
} from './competition';
import { isParticipantId, type ParticipantId, type Session } from './domain';

/**
 * The deal animation is deliberately described as data.  Clients can render
 * it against their own clock without the private aggregate having to publish
 * a stream of animation updates.
 */
export const DEAL_LEAD_MS = 400;
export const DEAL_CARD_MS = 450;
export const DEAL_DURATION_MS = 1800;
/** Minimum time the selected horse card stays in the extracted state. */
export const HORSE_PICK_DELAY_MS = 1000;
/** Duration of the synchronized 180-degree horse-card flip. */
export const HORSE_REVEAL_DURATION_MS = 2400;
export const MAX_ONLINE_GAME_BYTES = 1024 * 1024;
export const MAX_ONLINE_LEDGER_ENTRIES = 4096;

export interface OwnHand {
  roundId: string;
  matchId: string;
  roundNumber: number;
  cards: [Card, Card];
  visibleAt: [number, number];
  dealEndsAt: number;
  confirmed: boolean;
  pointIndex: 0 | 1 | null;
}
export interface OnlineRound {
  id: string;
  matchId: string;
  roundNumber: number;
  dealtAt: number;
  dealEndsAt: number;
  /** Simultaneous group round players; legacy two-player rounds may omit it. */
  players?: ParticipantId[];
  hands: Partial<Record<ParticipantId, [Card, Card]>>;
  choices: Partial<Record<ParticipantId, 0 | 1>>;
}

export interface OnlineDeck {
  cards: Card[];
  shuffleNumber: number;
}

/** Private horse presentation timeline; rank/target never leave this aggregate
 * until the owner confirms the flipped card. */
export interface OnlineHorsePresentation {
  phase: HorseDrawPhase;
  cardIndex: number;
  selectedAt: number;
  revealStartedAt?: number;
  revealAt?: number;
  revealedAt?: number;
  confirmedAt?: number;
  rank?: HorseDrawState['rank'];
  targetId?: ParticipantId;
  battleStartedAt?: number;
}

/** Private outcome returned only to the horse owner before confirmation. */
export interface HorseOutcome {
  rank: NonNullable<HorseDrawState['rank']>;
  targetId: ParticipantId;
  revealStartedAt?: number;
  revealAt?: number;
  confirmedAt?: number;
}

/** Private replay/idempotency record for the owner's card selection. */
export interface OnlineHorseDraw {
  requestId: string;
  cardIndex: number;
  /** Optional for pre-presentation legacy records. */
  selectedAt?: number;
  revealStartedAt?: number;
  revealAt?: number;
  revealedAt?: number;
  confirmedAt?: number;
}

export interface OnlineGame {
  schemaVersion: 1;
  competition: Competition;
  decks: Record<string, OnlineDeck>;
  round: OnlineRound | null;
  /** requestId -> the round it dealt; retained for replay idempotency. */
  dealRequests: Record<string, { matchId: string; roundNumber: number; roundId: string }>;
  /** roundId -> the requestId that first dealt that round. */
  dealtRounds: Record<string, string>;
  /** Private permutation of horse challenge ranks; never included in a projection. */
  privateHorseDeck?: number[];
  /** Immutable horse draw replay record. */
  horseDraw?: OnlineHorseDraw;
  /** Private synchronized presentation state; public fields are projected into horseDrawState. */
  horsePresentation?: OnlineHorsePresentation;
}

export type OnlineGameErrorCode =
  | 'INVALID_STATE'
  | 'INVALID_COMMAND'
  | 'MATCH_NOT_FOUND'
  | 'NO_ACTIVE_MATCH'
  | 'ROUND_NOT_FOUND'
  | 'INVALID_ROUND'
  | 'ROUND_CONFLICT'
  | 'DUPLICATE_REQUEST'
  | 'DUPLICATE_REQUEST_CONFLICT'
  | 'ROUND_PENDING'
  | 'DEAL_IN_PROGRESS'
  | 'RESHUFFLE_REQUIRED'
  | 'RESHUFFLE_NOT_ALLOWED'
  | 'RESHUFFLE_PENDING'
  | 'CHOICE_LOCKED'
  | 'INVALID_CHOICE'
  | 'NOT_PARTICIPANT'
  | 'MATCH_COMPLETE'
  | 'MANUAL_ROUND_FORBIDDEN'
  | 'MANUAL_HORSE_DRAW_FORBIDDEN'
  | 'INVALID_DECK'
  | 'RANDOMNESS_UNAVAILABLE'
  | 'DOCUMENT_TOO_LARGE';

const PUBLIC_MESSAGES: Record<OnlineGameErrorCode, string> = {
  INVALID_STATE: '線上比賽資料狀態錯誤。',
  INVALID_COMMAND: '線上比賽指令格式錯誤。',
  MATCH_NOT_FOUND: '找不到指定比賽。',
  NO_ACTIVE_MATCH: '目前沒有這場進行中的比賽。',
  ROUND_NOT_FOUND: '找不到指定線上回合。',
  INVALID_ROUND: '回合編號不是下一個可發出的回合。',
  ROUND_CONFLICT: '目前已有另一個線上回合。',
  DUPLICATE_REQUEST: '這個發牌要求已經處理過。',
  DUPLICATE_REQUEST_CONFLICT: '發牌要求編號已經用於另一個回合。',
  ROUND_PENDING: '目前回合尚未完成，不能切換比賽流程。',
  DEAL_IN_PROGRESS: '發牌動畫尚未完成，請稍候再完成。',
  RESHUFFLE_REQUIRED: '剩餘牌數不足四張，請先由主持人明確洗牌。',
  RESHUFFLE_NOT_ALLOWED: '剩餘四張以上牌卡時不能洗牌。',
  RESHUFFLE_PENDING: '目前回合尚未完成，不能洗牌。',
  CHOICE_LOCKED: '這一回合的選擇已鎖定。',
  INVALID_CHOICE: '牌張選擇不是 0 或 1。',
  NOT_PARTICIPANT: '只有本場參賽者可以完成自己的手牌。',
  MATCH_COMPLETE: '已完成的比賽不能再發牌。',
  MANUAL_ROUND_FORBIDDEN: '線上回合必須先發牌，不能直接輸入牌面。',
  MANUAL_HORSE_DRAW_FORBIDDEN: '黑馬必須從自己的私有牌堆抽牌。',
  INVALID_DECK: '牌堆資料格式錯誤。',
  RANDOMNESS_UNAVAILABLE: '目前環境沒有可用的加密亂數來源。',
  DOCUMENT_TOO_LARGE: '線上比賽資料超過大小限制。',
};

/** Public, Chinese-safe error returned by pure online aggregate transitions. */
export class OnlineGameError extends Error {
  readonly code: OnlineGameErrorCode;
  readonly publicMessage: string;

  constructor(code: OnlineGameErrorCode, publicMessage = PUBLIC_MESSAGES[code]) {
    super(publicMessage);
    this.name = 'OnlineGameError';
    this.code = code;
    this.publicMessage = publicMessage;
  }
}

function fail(code: OnlineGameErrorCode, message?: string): never {
  throw new OnlineGameError(code, message ?? PUBLIC_MESSAGES[code]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function own(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function safeKey(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 200 &&
    value !== '__proto__' &&
    value !== 'constructor' &&
    value !== 'prototype'
  );
}

function entriesOf(value: unknown): [string, unknown][] {
  if (isRecord(value)) return Object.entries(value);
  if (Array.isArray(value))
    return value.flatMap((entry, index) =>
      entry == null ? [] : [[String(index), entry] as [string, unknown]],
    );
  return [];
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function secureRandomBytes(length: number): Uint8Array {
  const source = globalThis.crypto;
  if (!source?.getRandomValues) fail('RANDOMNESS_UNAVAILABLE');
  const result = new Uint8Array(length);
  source.getRandomValues(result);
  return result;
}

export type RandomBytes = (length: number) => Uint8Array;

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'] as const;
const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'] as const;
const SUIT_ALIASES: Record<string, (typeof SUITS)[number]> = {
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

function normalizeRank(value: unknown): Card['rank'] | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 13)
    return RANKS[value - 1];
  if (typeof value !== 'string') return null;
  const rank = value.toUpperCase();
  return (RANKS as readonly string[]).includes(rank) ? (rank as Card['rank']) : null;
}

function normalizeSuit(value: unknown): Card['suit'] | null {
  if (typeof value !== 'string') return null;
  const lower = value.toLowerCase();
  if (Object.hasOwn(SUIT_ALIASES, lower)) return SUIT_ALIASES[lower];
  if (Object.hasOwn(SUIT_ALIASES, value)) return SUIT_ALIASES[value];
  return null;
}

function normalizeCard(value: unknown): Card | null {
  if (!isRecord(value)) return null;
  const rank = normalizeRank(value.rank);
  const suit = normalizeSuit(value.suit);
  if (rank === null || suit === null) return null;
  if (value.use !== undefined && value.use !== 'point' && value.use !== 'suit') return null;
  return {
    rank,
    suit,
    ...(value.use === 'point' || value.use === 'suit' ? { use: value.use } : {}),
  };
}

function cardKey(card: Card): string {
  const rank = normalizeRank(card.rank);
  const suit = normalizeSuit(card.suit);
  return `${rank ?? ''}:${suit ?? ''}`;
}

function keyFromStored(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const [rank, suit] = value.split(':');
  const normalizedRank = normalizeRank(rank);
  const normalizedSuit = normalizeSuit(suit);
  return normalizedRank && normalizedSuit ? `${normalizedRank}:${normalizedSuit}` : null;
}

function standardDeck(): Card[] {
  const result: Card[] = [];
  for (const suit of SUITS) for (const rank of RANKS) result.push({ rank, suit });
  return result;
}

/** Fisher–Yates using only bytes from the supplied cryptographic source. */
function shuffleDeck(input: Card[], randomBytes: RandomBytes): Card[] {
  const cards = input.map((card) => ({ ...card }));
  for (let index = cards.length - 1; index > 0; index -= 1) {
    let byte = randomBytes(1);
    if (!(byte instanceof Uint8Array) || byte.length < 1) fail('INVALID_DECK');
    // Rejection avoids modulo bias. Fail closed if a broken source never
    // supplies an acceptable byte, rather than falling back to a biased draw.
    const bound = Math.floor(256 / (index + 1)) * (index + 1);
    let attempts = 0;
    while (byte[0] >= bound && attempts < 128) {
      byte = randomBytes(1);
      if (!(byte instanceof Uint8Array) || byte.length < 1) fail('INVALID_DECK');
      attempts += 1;
    }
    if (byte[0] >= bound) fail('RANDOMNESS_UNAVAILABLE');
    const swap = byte[0] % (index + 1);
    [cards[index], cards[swap]] = [cards[swap], cards[index]];
  }
  return cards;
}

function shuffleNumbers(input: number[], randomBytes: RandomBytes): number[] {
  const values = [...input];
  for (let index = values.length - 1; index > 0; index -= 1) {
    let byte = randomBytes(1);
    if (!(byte instanceof Uint8Array) || byte.length < 1) fail('INVALID_DECK');
    const bound = Math.floor(256 / (index + 1)) * (index + 1);
    let attempts = 0;
    while (byte[0] >= bound && attempts < 128) {
      byte = randomBytes(1);
      if (!(byte instanceof Uint8Array) || byte.length < 1) fail('INVALID_DECK');
      attempts += 1;
    }
    if (byte[0] >= bound) fail('RANDOMNESS_UNAVAILABLE');
    const swap = byte[0] % (index + 1);
    [values[index], values[swap]] = [values[swap], values[index]];
  }
  return values;
}

function isHorseDeck(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === 8 &&
    value.every((entry) => integer(entry, 1, 8)) &&
    new Set(value).size === 8
  );
}

function ensureHorseDeck(state: OnlineGame, randomBytes: RandomBytes): number[] {
  if (state.privateHorseDeck) {
    if (!isHorseDeck(state.privateHorseDeck)) fail('INVALID_DECK');
    return state.privateHorseDeck;
  }
  state.privateHorseDeck = shuffleNumbers([1, 2, 3, 4, 5, 6, 7, 8], randomBytes);
  return state.privateHorseDeck;
}

function deckForMatch(match: Competition['matches'][string], randomBytes: RandomBytes): OnlineDeck {
  const used = new Set<string>();
  for (const value of match.usedCards ?? []) {
    const key = keyFromStored(value);
    if (key) used.add(key);
  }
  const cards = standardDeck().filter((card) => !used.has(cardKey(card)));
  return { cards: shuffleDeck(cards, randomBytes), shuffleNumber: match.shuffleNumber || 0 };
}

function deckForGroup(group: GroupTiebreak, randomBytes: RandomBytes): OnlineDeck {
  const used = new Set<string>();
  for (const value of group.usedCards ?? []) {
    const key = keyFromStored(value);
    if (key) used.add(key);
  }
  const cards = standardDeck().filter((card) => !used.has(cardKey(card)));
  return { cards: shuffleDeck(cards, randomBytes), shuffleNumber: group.shuffleNumber || 0 };
}

function emptyLedgers(): Pick<OnlineGame, 'dealRequests' | 'dealtRounds'> {
  return { dealRequests: {}, dealtRounds: {} };
}

function roundIdFor(matchId: string, roundNumber: number): string {
  return `${matchId}:${roundNumber}`;
}

function groupForId(state: OnlineGame, id: string): GroupTiebreak | null {
  return state.competition.groupTiebreaks?.[id] ?? null;
}

function playersForRound(state: OnlineGame, round: OnlineRound): ParticipantId[] {
  if (round.players?.length) return [...round.players];
  const match = state.competition.matches[round.matchId];
  return match ? [...match.players] : [];
}

function dealPlayersForTarget(
  state: OnlineGame,
  matchId: string,
): { players: ParticipantId[]; group: GroupTiebreak | null; match: Competition['matches'][string] | null } {
  const group = groupForId(state, matchId);
  if (group) return { players: groupTiebreakDealPlayers(group), group, match: null };
  const match = state.competition.matches[matchId] ?? null;
  return { players: match ? [...match.players] : [], group: null, match };
}

function isRoundRevealed(state: OnlineGame, round = state.round): boolean {
  if (!round) return false;
  const players = playersForRound(state, round);
  return players.length >= 2 && players.every((id) => own(round.choices, id));
}

function ensureDeck(state: OnlineGame, matchId: string, randomBytes: RandomBytes): OnlineDeck {
  const existing = state.decks[matchId];
  if (existing && Array.isArray(existing.cards)) return existing;
  const group = groupForId(state, matchId);
  const match = state.competition.matches[matchId];
  if (!group && !match) fail('MATCH_NOT_FOUND');
  const deck = group
    ? deckForGroup(group, randomBytes)
    : deckForMatch(match!, randomBytes);
  state.decks[matchId] = deck;
  return deck;
}

function summaryFor(state: OnlineGame, round = state.round): Competition['onlineRound'] {
  if (!round) return null;
  const deck = state.decks[round.matchId];
  const players = playersForRound(state, round);
  if (players.length < 2) return null;
  const ready: Partial<Record<ParticipantId, true>> = {};
  for (const id of players) if (own(round.choices, id)) ready[id] = true;
  return {
    id: round.id,
    matchId: round.matchId,
    roundNumber: round.roundNumber,
    phase: isRoundRevealed(state, round) ? 'REVEALED' : 'SELECTING',
    dealtAt: round.dealtAt,
    dealEndsAt: round.dealEndsAt,
    ready,
    deckRemaining: deck?.cards.length ?? 0,
    ...(round.players ? { players: [...round.players] } : {}),
  };
}

function setCompetitionSummary(state: OnlineGame): void {
  state.competition.onlineRound = summaryFor(state);
}

function bumpOnlineCompetition(state: OnlineGame, at: number): void {
  state.competition.version += 1;
  state.competition.updatedAt = at;
  setCompetitionSummary(state);
}

function pruneRecord(record: Record<string, unknown>): void {
  const keys = Object.keys(record);
  while (keys.length > MAX_ONLINE_LEDGER_ENTRIES) {
    const key = keys.shift();
    if (key !== undefined) delete record[key];
  }
}

function onlineBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function assertOnlineBounds(state: OnlineGame): void {
  pruneRecord(state.dealRequests as Record<string, unknown>);
  pruneRecord(state.dealtRounds as Record<string, unknown>);
  for (const deck of Object.values(state.decks)) {
    if (deck.cards.length > 52) fail('INVALID_DECK');
  }
  if (state.privateHorseDeck !== undefined && !isHorseDeck(state.privateHorseDeck))
    fail('INVALID_DECK');
  if (
    state.horseDraw !== undefined &&
    (!validRequestId(state.horseDraw.requestId) ||
      !integer(state.horseDraw.cardIndex, 0, 7) ||
      !optionalHorseTimesValid(state.horseDraw))
  )
    fail('INVALID_STATE');
  if (state.horsePresentation !== undefined && !isHorsePresentation(state.horsePresentation))
    fail('INVALID_STATE');
  if (state.horsePresentation && !state.horseDraw) fail('INVALID_STATE');
  if (state.horsePresentation && state.horseDraw) {
    const presentation = state.horsePresentation;
    const draw = state.horseDraw;
    if (
      draw.cardIndex !== presentation.cardIndex ||
      (draw.selectedAt !== undefined && draw.selectedAt !== presentation.selectedAt) ||
      (draw.revealStartedAt !== undefined && draw.revealStartedAt !== presentation.revealStartedAt) ||
      (draw.revealAt !== undefined && draw.revealAt !== presentation.revealAt) ||
      (draw.revealedAt !== undefined && draw.revealedAt !== presentation.revealedAt) ||
      (draw.confirmedAt !== undefined && draw.confirmedAt !== presentation.confirmedAt) ||
      (presentation.phase === 'DRAWN' &&
        (draw.revealedAt !== undefined || draw.confirmedAt !== undefined)) ||
      (presentation.phase === 'FLIPPING' &&
        (draw.revealStartedAt === undefined || draw.revealAt === undefined || draw.revealedAt !== undefined || draw.confirmedAt !== undefined)) ||
      (presentation.phase === 'REVEALED' &&
        (draw.revealStartedAt === undefined || draw.revealAt === undefined || draw.revealedAt === undefined || draw.confirmedAt !== undefined)) ||
      (presentation.phase === 'CONFIRMED' &&
        (draw.revealStartedAt === undefined || draw.revealAt === undefined || draw.revealedAt === undefined || draw.confirmedAt === undefined))
    )
      fail('INVALID_STATE');
  }
  if (state.horsePresentation && state.horsePresentation.rank !== undefined) {
    const outcome = horseOutcome(state, state.horsePresentation);
    if (
      !outcome ||
      outcome.rank !== state.horsePresentation.rank ||
      outcome.targetId !== state.horsePresentation.targetId
    )
      fail('INVALID_STATE');
  }
  if (onlineBytes(state) > MAX_ONLINE_GAME_BYTES) fail('DOCUMENT_TOO_LARGE');
}

function copyForTransition(input: OnlineGame): OnlineGame {
  if (!input || input.schemaVersion !== 1 || !isRecord(input)) fail('INVALID_STATE');
  const state = clone(input);
  let competition: Competition | null;
  try {
    competition = normalizeCompetition(state.competition);
  } catch {
    fail('INVALID_STATE');
  }
  if (!competition) fail('INVALID_STATE');
  state.schemaVersion = 1;
  state.competition = competition;
  state.decks = isRecord(state.decks) ? state.decks : {};
  state.dealRequests = isRecord(state.dealRequests) ? state.dealRequests : {};
  state.dealtRounds = isRecord(state.dealtRounds) ? state.dealtRounds : {};
  assertOnlineBounds(state);
  return state;
}
function findMatch(state: OnlineGame, matchId: string): Competition['matches'][string] {
  const match =
    validMatchId(matchId) && own(state.competition.matches, matchId)
      ? state.competition.matches[matchId]
      : undefined;
  if (!match) fail('MATCH_NOT_FOUND');
  return match;
}

function activeMatch(state: OnlineGame, matchId: string): Competition['matches'][string] {
  const match = findMatch(state, matchId);
  if (state.competition.activeMatchId !== matchId) fail('NO_ACTIVE_MATCH');
  return match;
}

function validateNow(now: number): number {
  if (!finiteNumber(now)) fail('INVALID_STATE');
  return now;
}

function validRoundId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9:_-]{1,200}$/.test(value);
}

function validMatchId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9:_-]{1,160}$/.test(value);
}

function validRequestId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9_-]{1,100}$/.test(value) &&
    value !== '__proto__' &&
    value !== 'constructor' &&
    value !== 'prototype'
  );
}

function optionalHorseTimesValid(value: {
  selectedAt?: unknown;
  revealStartedAt?: unknown;
  revealAt?: unknown;
  revealedAt?: unknown;
  confirmedAt?: unknown;
}): boolean {
  return [value.selectedAt, value.revealStartedAt, value.revealAt, value.revealedAt, value.confirmedAt].every(
    (entry) => entry === undefined || finiteNumber(entry),
  );
}

function validHorseRank(value: unknown): value is NonNullable<HorseDrawState['rank']> {
  return integer(value, 1, 8);
}

function isHorsePresentation(value: unknown): value is OnlineHorsePresentation {
  if (!isRecord(value)) return false;
  const phase = value.phase;
  if (phase !== 'DRAWN' && phase !== 'FLIPPING' && phase !== 'REVEALED' && phase !== 'CONFIRMED') return false;
  if (!integer(value.cardIndex, 0, 7) || !finiteNumber(value.selectedAt)) return false;
  if (!optionalHorseTimesValid(value)) return false;
  const hasRank = value.rank !== undefined;
  const hasTarget = value.targetId !== undefined;
  if (hasRank !== hasTarget || (hasRank && !validHorseRank(value.rank))) return false;
  if (hasTarget && !isParticipantId(value.targetId)) return false;
  if (value.battleStartedAt !== undefined && !finiteNumber(value.battleStartedAt)) return false;
  if ((value.revealStartedAt === undefined) !== (value.revealAt === undefined)) return false;
  if (value.revealStartedAt !== undefined && value.revealAt !== undefined) {
    if (!finiteNumber(value.revealStartedAt) || !finiteNumber(value.revealAt)) return false;
    if (value.revealAt < value.revealStartedAt || value.revealStartedAt < value.selectedAt) return false;
  }
  if (phase === 'DRAWN') {
    // New draws carry the scheduled flip timeline and the private outcome;
    // legacy DRAWN records carry neither and are scheduled on repair.
    return value.revealedAt === undefined && value.confirmedAt === undefined && value.battleStartedAt === undefined;
  }
  if (!hasRank || !hasTarget || value.revealStartedAt === undefined || value.revealAt === undefined) return false;
  if (phase === 'FLIPPING') return value.revealedAt === undefined && value.confirmedAt === undefined && value.battleStartedAt === undefined;
  if (value.revealedAt === undefined) return false;
  if (phase === 'REVEALED') return value.confirmedAt === undefined && value.battleStartedAt === undefined;
  return value.confirmedAt !== undefined;
}

function publicHorseDrawState(value: OnlineHorsePresentation): HorseDrawState {
  const state: HorseDrawState = {
    phase: value.phase,
    cardIndex: value.cardIndex,
    selectedAt: value.selectedAt,
    ...(value.revealStartedAt === undefined ? {} : { revealStartedAt: value.revealStartedAt }),
    ...(value.revealAt === undefined ? {} : { revealAt: value.revealAt }),
    ...(value.revealedAt === undefined ? {} : { revealedAt: value.revealedAt }),
    ...(value.confirmedAt === undefined ? {} : { confirmedAt: value.confirmedAt }),
  };
  // The challenged participant must not learn the outcome from the public
  // projection before the horse confirms; only CONFIRMED publishes it.
  if (value.phase === 'CONFIRMED' && value.rank !== undefined && value.targetId !== undefined) {
    state.rank = value.rank;
    state.targetId = value.targetId;
  }
  if (value.battleStartedAt !== undefined) state.battleStartedAt = value.battleStartedAt;
  return state;
}

function setPublicHorseDrawState(state: OnlineGame): void {
  if (state.horsePresentation) state.competition.horseDrawState = publicHorseDrawState(state.horsePresentation);
  else delete state.competition.horseDrawState;
}

function projectHorsePresentation(state: OnlineGame): HorseDrawState | undefined {
  if (state.horsePresentation) return publicHorseDrawState(state.horsePresentation);
  // A partially migrated private record can carry selectedAt without the
  // separate timeline. Never pass its raw competition field through without
  // rebuilding the safe shape first, and never publish rank/target before
  // the horse has confirmed.
  if (state.horseDraw?.selectedAt !== undefined) {
    const publicState = state.competition.horseDrawState;
    if (!publicState) {
      return {
        phase: 'DRAWN',
        cardIndex: state.horseDraw.cardIndex,
        selectedAt: state.horseDraw.selectedAt,
        ...(state.horseDraw.revealStartedAt === undefined ? {} : { revealStartedAt: state.horseDraw.revealStartedAt }),
        ...(state.horseDraw.revealAt === undefined ? {} : { revealAt: state.horseDraw.revealAt }),
      };
    }
    const presentation: OnlineHorsePresentation = {
      phase: publicState.phase,
      cardIndex: state.horseDraw.cardIndex,
      selectedAt: state.horseDraw.selectedAt,
      ...(publicState.revealStartedAt === undefined ? {} : { revealStartedAt: publicState.revealStartedAt }),
      ...(publicState.revealAt === undefined ? {} : { revealAt: publicState.revealAt }),
      ...(publicState.revealedAt === undefined ? {} : { revealedAt: publicState.revealedAt }),
      ...(publicState.confirmedAt === undefined ? {} : { confirmedAt: publicState.confirmedAt }),
      ...(publicState.rank === undefined ? {} : { rank: publicState.rank }),
      ...(publicState.targetId === undefined ? {} : { targetId: publicState.targetId }),
      ...(publicState.battleStartedAt === undefined ? {} : { battleStartedAt: publicState.battleStartedAt }),
    };
    if (presentation.phase !== 'DRAWN' && presentation.rank === undefined) {
      const outcome = horseOutcome(state, presentation);
      if (!outcome) fail('INVALID_STATE');
      presentation.rank = outcome.rank;
      presentation.targetId = outcome.targetId;
    }
    if (!isHorsePresentation(presentation)) fail('INVALID_STATE');
    if (presentation.phase !== 'DRAWN') {
      const outcome = horseOutcome(state, presentation);
      if (!outcome || outcome.rank !== presentation.rank || outcome.targetId !== presentation.targetId)
        fail('INVALID_STATE');
    }
    return publicHorseDrawState(presentation);
  }
  return undefined;
}

function horseOutcome(
  state: OnlineGame,
  presentation: OnlineHorsePresentation,
): { rank: NonNullable<HorseDrawState['rank']>; targetId: ParticipantId } | null {
  if (!state.privateHorseDeck || !isHorseDeck(state.privateHorseDeck) || !state.competition.ranking)
    return null;
  const rank = state.privateHorseDeck[presentation.cardIndex];
  const targetId = state.competition.ranking[rank - 1];
  if (!validHorseRank(rank) || !targetId) return null;
  return { rank, targetId };
}

function selectedPair(pair: [Card, Card], pointIndex: 0 | 1): CardPair {
  const point = pair[pointIndex];
  const suit = pair[1 - pointIndex];
  return [
    { ...point, use: 'point' },
    { ...suit, use: 'suit' },
  ];
}

function scoringCards(
  state: OnlineGame,
  round: OnlineRound,
  players: [ParticipantId, ParticipantId],
): [CardPair, CardPair] {
  const first = round.hands[players[0]];
  const second = round.hands[players[1]];
  const firstChoice = round.choices[players[0]];
  const secondChoice = round.choices[players[1]];
  if (
    !first ||
    !second ||
    (firstChoice !== 0 && firstChoice !== 1) ||
    (secondChoice !== 0 && secondChoice !== 1)
  )
    fail('INVALID_STATE');
  return [selectedPair(first, firstChoice), selectedPair(second, secondChoice)];
}

/** Create a private aggregate and one independently shuffled deck per existing match. */
export function createOnlineGame(competition: Competition): OnlineGame {
  const normalized = normalizeCompetition(competition);
  if (!normalized) fail('INVALID_STATE');
  const decks: Record<string, OnlineDeck> = {};
  for (const [matchId, match] of Object.entries(normalized.matches))
    decks[matchId] = deckForMatch(match, secureRandomBytes);
  for (const [groupId, group] of Object.entries(normalized.groupTiebreaks ?? {}))
    decks[groupId] = deckForGroup(group, secureRandomBytes);
  const state: OnlineGame = {
    schemaVersion: 1,
    competition: clone(normalized),
    decks,
    round: null,
    ...emptyLedgers(),
  };
  state.competition.onlineRound = null;
  assertOnlineBounds(state);
  return state;
}

function normalizeDeck(value: unknown): OnlineDeck | null {
  if (!isRecord(value)) return null;
  const cards: Card[] = [];
  const seen = new Set<string>();
  if (value.cards !== undefined && value.cards !== null && !Array.isArray(value.cards)) return null;
  if (Array.isArray(value.cards)) {
    for (const raw of value.cards) {
      // Firebase may leave a null hole in a dense array.  It is safe to
      // ignore that transport artefact, but a populated malformed entry is
      // a corrupt private deck and must not be silently repaired.
      if (raw == null) continue;
      const card = normalizeCard(raw);
      if (!card) return null;
      const key = cardKey(card);
      if (seen.has(key)) return null;
      seen.add(key);
      cards.push(card);
    }
  }
  const shuffleNumber = Number(value.shuffleNumber);
  if (!integer(shuffleNumber, 0)) return null;
  return { cards, shuffleNumber };
}

function normalizePair(value: unknown): [Card, Card] | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const first = normalizeCard(value[0]);
  const second = normalizeCard(value[1]);
  return first && second ? [first, second] : null;
}

function normalizeOnlineRound(raw: unknown, competition: Competition): OnlineRound | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id : '';
  const matchId = typeof raw.matchId === 'string' ? raw.matchId : '';
  const roundNumber = Number(raw.roundNumber);
  const match = competition.matches[matchId];
  const group = competition.groupTiebreaks?.[matchId] ?? null;
  if (!validRoundId(id) || !validMatchId(matchId) || !integer(roundNumber, 1) || (!match && !group))
    return null;
  const players = group
    ? (Array.isArray(raw.players) && raw.players.every(isParticipantId)
        ? (raw.players as ParticipantId[])
        : [])
    : match!.players;
  if (players.length < 2 || players.length > 8 || new Set(players).size !== players.length)
    return null;
  if (group) {
    const expectedPlayers = groupTiebreakDealPlayers(group);
    const savedRound = group.rounds[String(roundNumber)];
    const isPendingDeal =
      group.status === 'ACTIVE' &&
      competition.activeTiebreakId === group.id &&
      roundNumber === group.nextRound &&
      expectedPlayers.length === players.length &&
      expectedPlayers.every((player) => players.includes(player));
    const isRevealedRound =
      !!savedRound &&
      savedRound.players.length === players.length &&
      savedRound.players.every((player) => players.includes(player));
    if (!isPendingDeal && !isRevealedRound) return null;
  }
  const dealtAt = Number(raw.dealtAt);
  const dealEndsAt = Number(raw.dealEndsAt);
  if (!finiteNumber(dealtAt) || !finiteNumber(dealEndsAt) || dealEndsAt < dealtAt) return null;
  const hands: Partial<Record<ParticipantId, [Card, Card]>> = {};
  if (!isRecord(raw.hands)) return null;
  for (const player of players) {
    const pair = normalizePair(raw.hands[player]);
    if (!pair) return null;
    hands[player] = pair;
  }
  const handKeys = Object.values(hands).flatMap((pair) => pair?.map(cardKey) ?? []);
  if (new Set(handKeys).size !== handKeys.length) return null;
  const choices: Partial<Record<ParticipantId, 0 | 1>> = {};
  if (isRecord(raw.choices)) {
    for (const player of players) {
      const choice = raw.choices[player];
      if (choice === 0 || choice === 1) choices[player] = choice;
    }
  }
  return { id, matchId, roundNumber, dealtAt, dealEndsAt, ...(group ? { players } : {}), hands, choices };
}

/** Restore a private aggregate after an RTDB JSON round-trip. */
export function normalizeOnlineGame(raw: unknown): OnlineGame | null {
  if (!isRecord(raw)) return null;
  if (raw.schemaVersion !== undefined && Number(raw.schemaVersion) !== 1) return null;
  let competition: Competition | null;
  try {
    competition = normalizeCompetition(raw.competition);
  } catch {
    return null;
  }
  if (!competition) return null;
  const decks: Record<string, OnlineDeck> = {};
  if (isRecord(raw.decks)) {
    for (const [matchId, value] of Object.entries(raw.decks)) {
      if (!safeKey(matchId) || (!competition.matches[matchId] && !competition.groupTiebreaks?.[matchId])) continue;
      const deck = normalizeDeck(value);
      if (!deck) return null;
      decks[matchId] = deck;
    }
  }
  // A fresh match may legitimately have no deck after an RTDB empty-map
  // round-trip.  Leave it absent so ensureDeck performs the one cryptographic
  // initialization.  Once a match has history, silently rebuilding a deck
  // could reintroduce dealt cards or change its order, so reject the state.
  const rawRoundMatchId =
    isRecord(raw.round) && typeof raw.round.matchId === 'string' ? raw.round.matchId : null;
  for (const [matchId, match] of Object.entries(competition.matches)) {
    if (decks[matchId]) continue;
    const hasHistory =
      Object.keys(match.rounds ?? {}).length > 0 ||
      (match.usedCards ?? []).length > 0 ||
      match.shuffleNumber > 0 ||
      rawRoundMatchId === matchId ||
      competition.onlineRound?.matchId === matchId;
    if (hasHistory) return null;
  }
  for (const [groupId, group] of Object.entries(competition.groupTiebreaks ?? {})) {
    if (decks[groupId]) continue;
    const hasHistory =
      Object.keys(group.rounds ?? {}).length > 0 ||
      (group.usedCards ?? []).length > 0 ||
      group.shuffleNumber > 0 ||
      rawRoundMatchId === groupId ||
      competition.onlineRound?.matchId === groupId;
    if (hasHistory) return null;
  }
  const dealRequests: OnlineGame['dealRequests'] = {};
  if (isRecord(raw.dealRequests) || Array.isArray(raw.dealRequests)) {
    for (const [requestId, value] of entriesOf(raw.dealRequests)) {
      if (!validRequestId(requestId) || !isRecord(value)) continue;
      const matchId = typeof value.matchId === 'string' ? value.matchId : '';
      const roundNumber = Number(value.roundNumber);
      const roundId = typeof value.roundId === 'string' ? value.roundId : '';
      if (!validMatchId(matchId) || !validRoundId(roundId) || !integer(roundNumber, 1)) continue;
      dealRequests[requestId] = { matchId, roundNumber, roundId };
    }
  }
  const dealtRounds: OnlineGame['dealtRounds'] = {};
  if (isRecord(raw.dealtRounds) || Array.isArray(raw.dealtRounds))
    for (const [roundId, requestId] of entriesOf(raw.dealtRounds))
      if (validRoundId(roundId) && validRequestId(requestId)) dealtRounds[roundId] = requestId;
  const round = raw.round == null ? null : normalizeOnlineRound(raw.round, competition);
  if (raw.round != null && !round) return null;
  let privateHorseDeck: number[] | undefined;
  if (raw.privateHorseDeck !== undefined) {
    if (!isHorseDeck(raw.privateHorseDeck)) return null;
    privateHorseDeck = [...raw.privateHorseDeck];
  }
  let horseDraw: OnlineGame['horseDraw'];
  if (raw.horseDraw !== undefined) {
    if (!isRecord(raw.horseDraw)) return null;
    const rawHorseDraw = raw.horseDraw;
    const requestId = rawHorseDraw.requestId;
    const cardIndex = Number(rawHorseDraw.cardIndex);
    if (!validRequestId(requestId) || !integer(cardIndex, 0, 7)) return null;
    const optionalTime = (key: string): number | undefined => {
      if (rawHorseDraw[key] === undefined || rawHorseDraw[key] === null) return undefined;
      const value = Number(rawHorseDraw[key]);
      return Number.isFinite(value) ? value : undefined;
    };
    const selectedAt = optionalTime('selectedAt');
    const revealStartedAt = optionalTime('revealStartedAt');
    const revealAt = optionalTime('revealAt');
    const revealedAt = optionalTime('revealedAt');
    const confirmedAt = optionalTime('confirmedAt');
    if (
      (rawHorseDraw.selectedAt !== undefined && selectedAt === undefined) ||
      (rawHorseDraw.revealStartedAt !== undefined && revealStartedAt === undefined) ||
      (rawHorseDraw.revealAt !== undefined && revealAt === undefined) ||
      (rawHorseDraw.revealedAt !== undefined && revealedAt === undefined) ||
      (rawHorseDraw.confirmedAt !== undefined && confirmedAt === undefined)
    )
      return null;
    horseDraw = {
      requestId,
      cardIndex,
      ...(selectedAt === undefined ? {} : { selectedAt }),
      ...(revealStartedAt === undefined ? {} : { revealStartedAt }),
      ...(revealAt === undefined ? {} : { revealAt }),
      ...(revealedAt === undefined ? {} : { revealedAt }),
      ...(confirmedAt === undefined ? {} : { confirmedAt }),
    };
  }
  let horsePresentation: OnlineGame['horsePresentation'];
  if (raw.horsePresentation !== undefined) {
    if (!isRecord(raw.horsePresentation)) return null;
    const rawHorsePresentation = raw.horsePresentation;
    const phase = rawHorsePresentation.phase;
    const cardIndex = Number(rawHorsePresentation.cardIndex);
    const selectedAt = Number(rawHorsePresentation.selectedAt);
    if (
      (phase !== 'DRAWN' && phase !== 'FLIPPING' && phase !== 'REVEALED' && phase !== 'CONFIRMED') ||
      !integer(cardIndex, 0, 7) ||
      !finiteNumber(selectedAt)
    )
      return null;
    const optionalTime = (key: string): number | undefined => {
      if (rawHorsePresentation[key] === undefined || rawHorsePresentation[key] === null)
        return undefined;
      const value = Number(rawHorsePresentation[key]);
      return Number.isFinite(value) ? value : undefined;
    };
    const revealStartedAt = optionalTime('revealStartedAt');
    const revealAt = optionalTime('revealAt');
    const revealedAt = optionalTime('revealedAt');
    const confirmedAt = optionalTime('confirmedAt');
    const battleStartedAt = optionalTime('battleStartedAt');
    if (
      (rawHorsePresentation.revealStartedAt !== undefined && revealStartedAt === undefined) ||
      (rawHorsePresentation.revealAt !== undefined && revealAt === undefined) ||
      (rawHorsePresentation.revealedAt !== undefined && revealedAt === undefined) ||
      (rawHorsePresentation.confirmedAt !== undefined && confirmedAt === undefined) ||
      (rawHorsePresentation.battleStartedAt !== undefined && battleStartedAt === undefined)
    )
      return null;
    const rankValue =
      rawHorsePresentation.rank === undefined || rawHorsePresentation.rank === null
        ? undefined
        : Number(rawHorsePresentation.rank);
    const targetId =
      rawHorsePresentation.targetId === undefined || rawHorsePresentation.targetId === null
        ? undefined
        : rawHorsePresentation.targetId;
    if (
      (rankValue !== undefined && !validHorseRank(rankValue)) ||
      (targetId !== undefined && !isParticipantId(targetId)) ||
      (rankValue === undefined) !== (targetId === undefined)
    )
      return null;
    horsePresentation = {
      phase,
      cardIndex,
      selectedAt,
      ...(revealStartedAt === undefined ? {} : { revealStartedAt }),
      ...(revealAt === undefined ? {} : { revealAt }),
      ...(revealedAt === undefined ? {} : { revealedAt }),
      ...(confirmedAt === undefined ? {} : { confirmedAt }),
      ...(rankValue === undefined ? {} : { rank: rankValue as NonNullable<HorseDrawState['rank']> }),
      ...(targetId === undefined ? {} : { targetId }),
      ...(battleStartedAt === undefined ? {} : { battleStartedAt }),
    };
    // Legacy records let the host start straight from REVEALED; a battle
    // that already started counts as confirmed so it is never stranded.
    if (horsePresentation.phase === 'REVEALED' && horsePresentation.battleStartedAt !== undefined) {
      horsePresentation.phase = 'CONFIRMED';
      horsePresentation.confirmedAt ??= horsePresentation.battleStartedAt;
    }
    if (!isHorsePresentation(horsePresentation)) return null;
  }
  // A private record written by an older online-game worker may contain the
  // extended horseDraw timestamps but not the separate presentation field.
  // Reconstruct that timeline from the public state when it is present (or
  // conservatively restore the pre-reveal DRAWN phase). Legacy battle records
  // have no selectedAt and are intentionally left untouched.
  if (!horsePresentation && horseDraw?.selectedAt !== undefined) {
    const publicState = competition.horseDrawState;
    if (publicState) {
      horsePresentation = {
        phase: publicState.phase,
        cardIndex: publicState.cardIndex,
        selectedAt: publicState.selectedAt,
        ...(publicState.revealStartedAt === undefined
          ? {}
          : { revealStartedAt: publicState.revealStartedAt }),
        ...(publicState.revealAt === undefined ? {} : { revealAt: publicState.revealAt }),
        ...(publicState.revealedAt === undefined ? {} : { revealedAt: publicState.revealedAt }),
        ...(publicState.confirmedAt === undefined ? {} : { confirmedAt: publicState.confirmedAt }),
        ...(publicState.rank === undefined ? {} : { rank: publicState.rank }),
        ...(publicState.targetId === undefined ? {} : { targetId: publicState.targetId }),
        ...(publicState.battleStartedAt === undefined ? {} : { battleStartedAt: publicState.battleStartedAt }),
      };
    } else {
      horsePresentation = {
        phase: 'DRAWN',
        cardIndex: horseDraw.cardIndex,
        selectedAt: horseDraw.selectedAt,
      };
    }
    if (horsePresentation.phase !== 'DRAWN' && horsePresentation.rank === undefined && privateHorseDeck && competition.ranking) {
      const rank = privateHorseDeck[horsePresentation.cardIndex];
      const targetId = competition.ranking[rank - 1];
      if (!validHorseRank(rank) || !targetId) return null;
      horsePresentation.rank = rank;
      horsePresentation.targetId = targetId;
    }
    if (!isHorsePresentation(horsePresentation)) return null;
  }
  if (horseDraw && !privateHorseDeck) return null;
  if (horsePresentation && !horseDraw) return null;
  if (horseDraw && horsePresentation && horseDraw.cardIndex !== horsePresentation.cardIndex) return null;
  if (horseDraw && horsePresentation && horseDraw.selectedAt !== undefined && horseDraw.selectedAt !== horsePresentation.selectedAt)
    return null;
  if (horseDraw && horsePresentation) {
    horseDraw.selectedAt ??= horsePresentation.selectedAt;
    horseDraw.revealStartedAt ??= horsePresentation.revealStartedAt;
    horseDraw.revealAt ??= horsePresentation.revealAt;
    horseDraw.revealedAt ??= horsePresentation.revealedAt;
    horseDraw.confirmedAt ??= horsePresentation.confirmedAt;
  }
  if (horsePresentation) competition.horseDrawState = publicHorseDrawState(horsePresentation);
  const state: OnlineGame = {
    schemaVersion: 1,
    competition,
    decks,
    round,
    dealRequests,
    dealtRounds,
    ...(privateHorseDeck ? { privateHorseDeck } : {}),
    ...(horseDraw ? { horseDraw } : {}),
    ...(horsePresentation ? { horsePresentation } : {}),
  };
  try {
    assertOnlineBounds(state);
  } catch {
    return null;
  }
  return state;
}

/** Remove all private online fields from the public competition projection. */
export function projectCompetition(state: OnlineGame): Competition {
  const competition = normalizeCompetition(state.competition);
  if (!competition) fail('INVALID_STATE');
  const projected = clone(competition);
  projected.onlineRound = summaryFor(state);
  // Derive the public presentation from the private timeline so a stale or
  // hand-edited competition field can never disclose the hidden horse rank
  // before the owner confirms.  Legacy HORSE_BATTLE records have no
  // presentation timeline and retain their historical public shape.
  const horseState = projectHorsePresentation(state);
  if (horseState) projected.horseDrawState = horseState;
  else if (state.horseDraw?.selectedAt === undefined) delete projected.horseDrawState;
  return projected;
}

/** Deal one card to each player, then a second card to each player. */
export function dealRound(
  input: OnlineGame,
  args: { matchId: string; roundNumber: number; requestId: string },
  now: number,
  randomBytes: RandomBytes = secureRandomBytes,
): OnlineGame {
  const state = copyForTransition(input);
  const at = validateNow(now);
  if (!isRecord(args) || !validMatchId(args.matchId) || !validRequestId(args.requestId))
    fail('INVALID_COMMAND');
  if (!integer(args.roundNumber, 1)) fail('INVALID_ROUND');
  const requestedRoundId = roundIdFor(args.matchId, args.roundNumber);
  const priorRequest = state.dealRequests[args.requestId];
  if (priorRequest) {
    if (
      priorRequest.matchId === args.matchId &&
      priorRequest.roundNumber === args.roundNumber &&
      priorRequest.roundId === requestedRoundId
    )
      return clone(state);
    fail('DUPLICATE_REQUEST_CONFLICT');
  }
  // A replay for an old round remains a no-op even after another round or
  // match has become active.
  if (own(state.dealtRounds, requestedRoundId)) return clone(state);
  if (state.round && !isRoundRevealed(state)) {
    if (state.round.id === requestedRoundId) return clone(state);
    fail('ROUND_PENDING');
  }
  const target = dealPlayersForTarget(state, args.matchId);
  const group = target.group;
  const match = target.match;
  if (group) {
    if (state.competition.activeTiebreakId !== group.id) fail('NO_ACTIVE_MATCH');
    if (group.status === 'COMPLETED') fail('MATCH_COMPLETE');
    if (args.roundNumber !== group.nextRound) fail('INVALID_ROUND');
  } else {
    if (!match || state.competition.activeMatchId !== args.matchId) fail('NO_ACTIVE_MATCH');
    if (match.status === 'COMPLETED') fail('MATCH_COMPLETE');
    if (args.roundNumber !== match.nextRound) fail('INVALID_ROUND');
  }
  const players = target.players;
  if (players.length < 2) fail('INVALID_STATE');
  const deck = ensureDeck(state, args.matchId, randomBytes);
  const requiredCards = players.length * 2;
  if (deck.cards.length < requiredCards) fail('RESHUFFLE_REQUIRED');
  const drawn = deck.cards.slice(0, requiredCards).map((card) => ({ ...card }));
  deck.cards = deck.cards.slice(requiredCards);
  const hands: Partial<Record<ParticipantId, [Card, Card]>> = {};
  for (const [index, player] of players.entries())
    hands[player] = [drawn[index], drawn[players.length + index]];
  const dealtAt = at + DEAL_LEAD_MS;
  const round: OnlineRound = {
    id: requestedRoundId,
    matchId: args.matchId,
    roundNumber: args.roundNumber,
    dealtAt,
    dealEndsAt: dealtAt + requiredCards * DEAL_CARD_MS,
    ...(group ? { players: [...players] } : {}),
    hands,
    choices: {},
  };
  state.round = round;
  state.dealRequests[args.requestId] = {
    matchId: args.matchId,
    roundNumber: args.roundNumber,
    roundId: requestedRoundId,
  };
  state.dealtRounds[requestedRoundId] = args.requestId;
  bumpOnlineCompetition(state, at);
  assertOnlineBounds(state);
  return state;
}

/** Return only the requesting participant's private pair, never a host hand. */
export function getOwnHand(state: OnlineGame, session: Session): OwnHand | null {
  if (!state.round || session?.role !== 'participant' || !isParticipantId(session.participantId))
    return null;
  const round = state.round;
  const players = playersForRound(state, round);
  if (!players.includes(session.participantId)) return null;
  const cards = round.hands[session.participantId];
  if (!cards) return null;
  const playerIndex = players.indexOf(session.participantId);
  const firstVisible = round.dealtAt + playerIndex * DEAL_CARD_MS;
  const secondVisible = round.dealtAt + players.length * DEAL_CARD_MS + playerIndex * DEAL_CARD_MS;
  const confirmed = own(round.choices, session.participantId);
  const pointIndex = confirmed ? round.choices[session.participantId]! : null;
  return {
    roundId: round.id,
    matchId: round.matchId,
    roundNumber: round.roundNumber,
    cards: clone(cards),
    visibleAt: [firstVisible, secondVisible],
    dealEndsAt: round.dealEndsAt,
    confirmed,
    pointIndex,
  };
}

/** Record one immutable participant choice and score exactly once on the second choice. */
export function confirmChoice(
  input: OnlineGame,
  participantId: ParticipantId,
  roundId: string,
  pointIndex: 0 | 1,
  now: number,
): OnlineGame {
  const state = copyForTransition(input);
  const at = validateNow(now);
  if (!isParticipantId(participantId)) fail('NOT_PARTICIPANT');
  if (pointIndex !== 0 && pointIndex !== 1) fail('INVALID_CHOICE');
  const round = state.round;
  if (!round || round.id !== roundId) fail('ROUND_NOT_FOUND');
  const players = playersForRound(state, round);
  const group = groupForId(state, round.matchId);
  const match = state.competition.matches[round.matchId];
  if (!players.includes(participantId) || (!group && !match)) fail('NOT_PARTICIPANT');
  if (at < round.dealEndsAt) fail('DEAL_IN_PROGRESS');
  const prior = round.choices[participantId];
  if (prior === 0 || prior === 1) {
    if (prior === pointIndex) return clone(state);
    fail('CHOICE_LOCKED');
  }
  if (!round.hands[participantId]) fail('INVALID_STATE');
  round.choices[participantId] = pointIndex;
  if (!players.every((id) => own(round.choices, id))) {
    bumpOnlineCompetition(state, at);
    assertOnlineBounds(state);
    return state;
  }
  if (group) {
    const cards: Partial<Record<ParticipantId, CardPair>> = {};
    for (const player of players) {
      const hand = round.hands[player];
      const choice = round.choices[player];
      if (!hand || (choice !== 0 && choice !== 1)) fail('INVALID_STATE');
      cards[player] = selectedPair(hand, choice);
    }
    state.competition = recordGroupTiebreakRound(
      state.competition,
      round.matchId,
      round.roundNumber,
      cards,
      at,
    );
    setCompetitionSummary(state);
    assertOnlineBounds(state);
    return state;
  }
  const cards = scoringCards(state, round, match!.players);
  const requestId = `online-${round.matchId.replace(/[^A-Za-z0-9_-]/g, '_')}-${round.roundNumber}`;
  // The legacy reducer owns scoring, completion, totals, and the 21-point
  // threshold.  It runs exactly once here, after both choices are locked.
  state.competition = applyCompetitionCommand(
    state.competition,
    {
      type: 'submit-round',
      matchId: round.matchId,
      roundNumber: round.roundNumber,
      cards,
      requestId,
    },
    at,
  );
  setCompetitionSummary(state);
  assertOnlineBounds(state);
  return state;
}

/**
 * Record one player's own "知道結果了" acknowledgement for a completed
 * preliminary/horse match. The acknowledgement lives in the public
 * competition projection so every device sees the n/2 progress; the private
 * aggregate remains the CAS authority. Idempotent per player.
 */
export function acknowledgeMatchResult(
  input: OnlineGame,
  participantId: ParticipantId,
  matchId: string,
  now: number,
): OnlineGame {
  const state = copyForTransition(input);
  const at = validateNow(now);
  if (!isParticipantId(participantId)) fail('NOT_PARTICIPANT');
  const beforeVersion = state.competition.version;
  state.competition = acknowledgeCompetitionResult(
    state.competition,
    participantId,
    matchId,
    at,
  );
  if (state.competition.version !== beforeVersion) {
    state.competition.updatedAt = at;
    setCompetitionSummary(state);
  }
  assertOnlineBounds(state);
  return state;
}

/**
 * Let the black-horse owner select one hidden rank from the private 1..8
 * deck.  Selection schedules the whole presentation on the server clock:
 * the card travels to the centre for HORSE_PICK_DELAY_MS, then flips slowly
 * for HORSE_REVEAL_DURATION_MS with no further owner action.  The outcome
 * stays in the private aggregate until the owner confirms the flipped card.
 */
export function drawHorseCard(
  input: OnlineGame,
  participantId: ParticipantId,
  cardIndex: number,
  requestId: string,
  now: number,
  randomBytes: RandomBytes = secureRandomBytes,
): OnlineGame {
  const state = copyForTransition(input);
  const at = validateNow(now);
  if (!isParticipantId(participantId) || participantId !== state.competition.horseId)
    fail('NOT_PARTICIPANT');
  if (!integer(cardIndex, 0, 7) || !validRequestId(requestId)) fail('INVALID_COMMAND');
  if (state.horseDraw) {
    if (state.horseDraw.requestId === requestId && state.horseDraw.cardIndex === cardIndex)
      return clone(state);
    fail('CHOICE_LOCKED');
  }
  if (state.competition.status !== 'HORSE_DRAW' || !state.competition.ranking)
    fail('INVALID_STATE');
  if (state.competition.horseChallenge) fail('CHOICE_LOCKED');
  if (state.competition.activeMatchId) fail('INVALID_STATE');
  const horseDeck = ensureHorseDeck(state, randomBytes);
  const rank = horseDeck[cardIndex];
  if (!integer(rank, 1, 8)) fail('INVALID_DECK');
  const targetId = state.competition.ranking[rank - 1];
  if (!targetId) fail('INVALID_DECK');
  const revealStartedAt = at + HORSE_PICK_DELAY_MS;
  const revealAt = revealStartedAt + HORSE_REVEAL_DURATION_MS;
  state.horseDraw = { requestId, cardIndex, selectedAt: at, revealStartedAt, revealAt };
  state.horsePresentation = {
    phase: 'DRAWN',
    cardIndex,
    selectedAt: at,
    revealStartedAt,
    revealAt,
    rank: rank as NonNullable<HorseDrawState['rank']>,
    targetId,
  };
  setPublicHorseDrawState(state);
  state.round = null;
  state.competition.onlineRound = null;
  bumpOnlineCompetition(state, at);
  assertOnlineBounds(state);
  return state;
}

/**
 * Legacy repair path for records created before the automatic flip: a DRAWN
 * record without a scheduled timeline gets one anchored at its original
 * selection time, then advances as far as the server clock allows.  New
 * draws are already scheduled, so this is idempotent for them.  Kept so the
 * old horse-reveal endpoint and older clients cannot strand a live event.
 */
export function revealHorseCard(
  input: OnlineGame,
  participantId: ParticipantId,
  now: number,
): OnlineGame {
  const state = copyForTransition(input);
  const at = validateNow(now);
  if (!isParticipantId(participantId) || participantId !== state.competition.horseId)
    fail('NOT_PARTICIPANT');
  if (state.competition.status !== 'HORSE_DRAW' || !state.competition.ranking)
    fail('INVALID_STATE');
  if (!state.horseDraw || !state.horsePresentation) fail('INVALID_STATE');
  if (state.horsePresentation.phase !== 'DRAWN' || state.horsePresentation.revealAt !== undefined)
    return advanceHorseReveal(state, at);
  if (state.horseDraw.selectedAt === undefined) fail('INVALID_STATE');
  const outcome = horseOutcome(state, state.horsePresentation);
  if (!outcome) fail('INVALID_DECK');
  const revealStartedAt = state.horsePresentation.selectedAt + HORSE_PICK_DELAY_MS;
  const revealAt = revealStartedAt + HORSE_REVEAL_DURATION_MS;
  state.horseDraw.revealStartedAt = revealStartedAt;
  state.horseDraw.revealAt = revealAt;
  state.horsePresentation = {
    ...state.horsePresentation,
    revealStartedAt,
    revealAt,
    rank: outcome.rank,
    targetId: outcome.targetId,
  };
  setPublicHorseDrawState(state);
  bumpOnlineCompetition(state, at);
  assertOnlineBounds(state);
  return advanceHorseReveal(state, at);
}

/**
 * Advance the synchronized presentation as far as the server clock allows:
 * DRAWN -> FLIPPING at revealStartedAt, FLIPPING -> REVEALED at revealAt.
 * Idempotent and safe to race from status repair, timers and retries, so a
 * disconnected horse never strands the flip for everyone else.  REVEALED
 * still withholds rank/target from the public projection.
 */
export function advanceHorseReveal(input: OnlineGame, now: number): OnlineGame {
  const state = copyForTransition(input);
  const at = validateNow(now);
  const presentation = state.horsePresentation;
  if (!presentation || !state.horseDraw) return clone(state);
  if (presentation.phase === 'REVEALED' || presentation.phase === 'CONFIRMED') return clone(state);
  // Legacy DRAWN records have no schedule yet; revealHorseCard repairs them.
  if (presentation.revealStartedAt === undefined || presentation.revealAt === undefined)
    return clone(state);
  if (at < presentation.revealStartedAt) return clone(state);
  let next: OnlineHorsePresentation = { ...presentation };
  if (next.rank === undefined || next.targetId === undefined) {
    const outcome = horseOutcome(state, next);
    if (!outcome) fail('INVALID_STATE');
    next = { ...next, rank: outcome.rank, targetId: outcome.targetId };
  } else {
    const outcome = horseOutcome(state, next);
    if (!outcome || outcome.rank !== next.rank || outcome.targetId !== next.targetId)
      fail('INVALID_STATE');
  }
  if (at >= presentation.revealAt) {
    next = { ...next, phase: 'REVEALED', revealedAt: presentation.revealAt };
    state.horseDraw.revealedAt = presentation.revealAt;
  } else {
    next = { ...next, phase: 'FLIPPING' };
    if (presentation.phase === 'FLIPPING') return clone(state);
  }
  state.horsePresentation = next;
  setPublicHorseDrawState(state);
  bumpOnlineCompetition(state, at);
  assertOnlineBounds(state);
  return state;
}

/**
 * The horse owner confirms the flipped card.  Only then are rank/target
 * published, the challenged participant notified and the host allowed to
 * start the battle.  Idempotent: confirming again returns the same state.
 */
export function confirmHorseChallenge(
  input: OnlineGame,
  participantId: ParticipantId,
  now: number,
): OnlineGame {
  let state = copyForTransition(input);
  const at = validateNow(now);
  if (!isParticipantId(participantId) || participantId !== state.competition.horseId)
    fail('NOT_PARTICIPANT');
  if (state.competition.status === 'HORSE_BATTLE' && state.competition.horseChallenge)
    return clone(state);
  if (state.competition.status !== 'HORSE_DRAW' || !state.competition.ranking)
    fail('INVALID_STATE');
  if (!state.horseDraw || !state.horsePresentation) fail('INVALID_STATE');
  // A confirm may be the first request after the flip deadline.
  state = advanceHorseReveal(state, at);
  const presentation = state.horsePresentation;
  if (!presentation) fail('INVALID_STATE');
  if (presentation.phase === 'CONFIRMED') return clone(state);
  if (presentation.phase !== 'REVEALED' || presentation.revealAt === undefined || at < presentation.revealAt)
    fail('INVALID_STATE');
  const outcome = horseOutcome(state, presentation);
  if (!outcome || outcome.rank !== presentation.rank || outcome.targetId !== presentation.targetId)
    fail('INVALID_STATE');
  if (state.horseDraw) state.horseDraw.confirmedAt = at;
  state.horsePresentation = { ...presentation, phase: 'CONFIRMED', confirmedAt: at };
  setPublicHorseDrawState(state);
  bumpOnlineCompetition(state, at);
  assertOnlineBounds(state);
  return state;
}

/**
 * Private outcome for the horse owner only, so their screen can render the
 * flipping front face while the public projection still withholds it.
 * Everyone else (host included) receives null until confirmation.
 */
export function getHorseOutcome(state: OnlineGame, session: Session): HorseOutcome | null {
  if (session.role !== 'participant' || session.participantId !== state.competition.horseId)
    return null;
  const presentation = state.horsePresentation;
  if (!presentation || !state.horseDraw) return null;
  const outcome =
    presentation.rank !== undefined && presentation.targetId !== undefined
      ? { rank: presentation.rank, targetId: presentation.targetId }
      : horseOutcome(state, presentation);
  if (!outcome) return null;
  return {
    rank: outcome.rank,
    targetId: outcome.targetId,
    ...(presentation.revealStartedAt === undefined ? {} : { revealStartedAt: presentation.revealStartedAt }),
    ...(presentation.revealAt === undefined ? {} : { revealAt: presentation.revealAt }),
    ...(presentation.confirmedAt === undefined ? {} : { confirmedAt: presentation.confirmedAt }),
  };
}

/**
 * Host-controlled transition into the normal horse battle reducer.  The
 * horse must have confirmed first; a request before confirmation (including
 * while the card is still flipping or awaiting confirmation) is rejected.
 */
export function startHorseBattle(
  input: OnlineGame,
  now: number,
  _randomBytes: RandomBytes = secureRandomBytes,
): OnlineGame {
  let state = copyForTransition(input);
  const at = validateNow(now);
  if (state.competition.status === 'HORSE_BATTLE' && state.competition.horseChallenge)
    return clone(state);
  if (state.competition.status !== 'HORSE_DRAW' || !state.competition.ranking)
    fail('INVALID_STATE');
  if (!state.horseDraw || !state.horsePresentation) fail('INVALID_STATE');
  state = advanceHorseReveal(state, at);
  const presentation = state.horsePresentation;
  if (!presentation || presentation.phase !== 'CONFIRMED' || presentation.confirmedAt === undefined)
    fail('INVALID_STATE');
  const outcome = horseOutcome(state, presentation);
  if (!outcome || outcome.rank !== presentation.rank || outcome.targetId !== presentation.targetId)
    fail('INVALID_STATE');
  state.competition = applyCompetitionCommand(
    state.competition,
    { type: 'horse-draw', rank: outcome.rank },
    at,
  );
  if (state.competition.horseChallenge)
    state.competition.horseChallenge.cardIndex = presentation.cardIndex;
  state.horsePresentation = {
    ...presentation,
    battleStartedAt: at,
  };
  setPublicHorseDrawState(state);
  state.round = null;
  state.competition.onlineRound = null;
  assertOnlineBounds(state);
  return state;
}

function resetDeckForReshuffle(state: OnlineGame, matchId: string, randomBytes: RandomBytes): void {
  const group = groupForId(state, matchId);
  if (group) {
    state.decks[matchId] = {
      cards: shuffleDeck(standardDeck(), randomBytes),
      shuffleNumber: group.shuffleNumber,
    };
    return;
  }
  const match = findMatch(state, matchId);
  state.decks[matchId] = {
    cards: shuffleDeck(standardDeck(), randomBytes),
    shuffleNumber: match.shuffleNumber,
  };
}

/**
 * A correction may only reassign the point/suit roles of the cards that
 * were actually dealt in that round: each player's pair must keep exactly
 * the same two cards (in either order). Inventing or swapping in other
 * cards would corrupt the private deck, so it stays forbidden online.
 */
function assertCorrectionKeepsDealtCards(state: OnlineGame, command: CompetitionCommand): void {
  if (command.type !== 'correct-round') return;
  const match = state.competition.matches[command.matchId];
  const round = match?.rounds[String(command.roundNumber)];
  if (!match || !round) fail('MANUAL_ROUND_FORBIDDEN');
  let corrected: [CardPair, CardPair];
  try {
    corrected = normalizeCards(command.cards);
  } catch {
    fail('MANUAL_ROUND_FORBIDDEN');
  }
  for (const index of [0, 1] as const) {
    const before = round!.cards[index].map(cardKey).sort();
    const after = corrected![index].map(cardKey).sort();
    if (before[0] !== after[0] || before[1] !== after[1])
      fail(
        'MANUAL_ROUND_FORBIDDEN',
        '更正只能交換該回合已發出牌面的點數牌與花色牌用途，不能更換牌面。',
      );
  }
}

/** Apply a host-only legacy command through the same private aggregate. */
export function applyHostCommand(
  input: OnlineGame,
  command: CompetitionCommand,
  now: number,
  randomBytes: RandomBytes = secureRandomBytes,
): OnlineGame {
  const state = copyForTransition(input);
  const at = validateNow(now);
  if (command.type === 'submit-round') fail('MANUAL_ROUND_FORBIDDEN');
  assertCorrectionKeepsDealtCards(state, command);
  if (command.type === 'horse-draw') fail('MANUAL_HORSE_DRAW_FORBIDDEN');
  // New online tiebreaks are always simultaneous groups.  Existing legacy
  // pair matches remain playable through deal/choice and are not rewritten.
  if (command.type === 'create-tiebreak') fail('INVALID_COMMAND');
  if (state.round && !isRoundRevealed(state))
    fail(command.type === 'reshuffle' ? 'RESHUFFLE_PENDING' : 'ROUND_PENDING');

  if (command.type === 'reshuffle') {
    const group = groupForId(state, command.matchId);
    if (group) {
      if (state.competition.activeTiebreakId !== group.id) fail('NO_ACTIVE_MATCH');
      if (group.status === 'COMPLETED') fail('MATCH_COMPLETE');
      const players = groupTiebreakDealPlayers(group);
      if (players.length < 2) fail('MATCH_COMPLETE');
      const deck = ensureDeck(state, command.matchId, randomBytes);
      const requiredCards = players.length * 2;
      if (deck.cards.length >= requiredCards) fail('RESHUFFLE_NOT_ALLOWED');
      const usedBefore = 52 - deck.cards.length;
      group.shuffleNumber += 1;
      group.usedCards = [];
      group.shuffleEvents.push({
        type: 'shuffle',
        at,
        number: group.shuffleNumber,
        reason: 'remaining-under-four',
        usedBefore,
      });
      state.competition.version += 1;
      state.competition.updatedAt = at;
      resetDeckForReshuffle(state, command.matchId, randomBytes);
      if (state.round) setCompetitionSummary(state);
      else state.competition.onlineRound = null;
      assertOnlineBounds(state);
      return state;
    }
    const match = activeMatch(state, command.matchId);
    const deck = ensureDeck(state, command.matchId, randomBytes);
    if (deck.cards.length >= 4) fail('RESHUFFLE_NOT_ALLOWED');
    if (match.status === 'COMPLETED') fail('MATCH_COMPLETE');
    // The private deck is authoritative for online rounds.  Updating the
    // legacy match ledger directly keeps a migrated/partially repaired state
    // safe even when its old usedCards count lags the private deck.
    const usedBefore = 52 - deck.cards.length;
    match.shuffleNumber += 1;
    match.usedCards = [];
    match.shuffleEvents.push({
      type: 'shuffle',
      at,
      number: match.shuffleNumber,
      reason: 'remaining-under-four',
      usedBefore,
    });
    state.competition.version += 1;
    state.competition.updatedAt = at;
    resetDeckForReshuffle(state, command.matchId, randomBytes);
    // A completed/revealed summary is safe to keep.  It now reports the new
    // full deck while preserving the same match and round history.
    if (state.round) setCompetitionSummary(state);
    else state.competition.onlineRound = null;
    assertOnlineBounds(state);
    return state;
  }

  const switching = command.type === 'start-next' || command.type === 'start-group-tiebreak';
  const effectiveCommand: CompetitionCommand =
    command.type === 'correct-round'
      ? {
          ...command,
          // Slot metadata follows the corrected roles, not the dealt order.
          cards: normalizeCards(command.cards).map(
            (pair) =>
              [
                { ...pair[0], use: 'point' as const },
                { ...pair[1], use: 'suit' as const },
              ] as CardPair,
          ) as [CardPair, CardPair],
        }
      : command;
  state.competition = applyCompetitionCommand(state.competition, effectiveCommand, at);
  if (
    command.type === 'correct-round' &&
    state.round &&
    state.round.matchId === command.matchId &&
    state.round.roundNumber === command.roundNumber
  ) {
    // Keep the private round's locked choices describing the corrected
    // point/suit assignment; the dealt hands themselves never change.
    const match = state.competition.matches[command.matchId];
    const round = match?.rounds[String(command.roundNumber)];
    if (match && round) {
      match.players.forEach((playerId, index) => {
        const hand = state.round!.hands[playerId];
        if (!hand) return;
        const pointAt = hand.findIndex((card) => cardKey(card) === cardKey(round.cards[index][0]));
        if (pointAt === 0 || pointAt === 1) state.round!.choices[playerId] = pointAt;
      });
    }
  }
  // A horse-climb advance (`finalize` while the horse keeps winning) opens
  // the next battle instead of finalizing: it is a match switch, so the
  // stale revealed round is dropped and the new battle gets its own deck.
  const climbSwitch =
    command.type === 'finalize' && Boolean(state.competition.activeMatchId);
  if (switching || climbSwitch) {
    state.round = null;
    state.competition.onlineRound = null;
    if (state.competition.activeMatchId)
      ensureDeck(state, state.competition.activeMatchId, randomBytes);
    if (state.competition.activeTiebreakId)
      ensureDeck(state, state.competition.activeTiebreakId, randomBytes);
  } else {
    if (command.type === 'confirm-ranking' && state.competition.status === 'HORSE_DRAW')
      ensureHorseDeck(state, randomBytes);
    if (
      (command.type === 'confirm-ranking' && state.competition.status === 'HORSE_DRAW') ||
      command.type === 'finalize'
    ) {
      state.round = null;
      state.competition.onlineRound = null;
    } else setCompetitionSummary(state);
  }
  assertOnlineBounds(state);
  return state;
}
