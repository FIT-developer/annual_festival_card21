import { describe, expect, it } from 'vitest';
import {
  acknowledgeMatchResult,
  applyCompetitionCommand,
  createCompetition,
  pendingResultMatch,
  recordGroupTiebreakRound,
  type Card,
  type Competition,
} from '../shared/competition';
import {
  applyHostCommand,
  confirmChoice,
  createOnlineGame,
  dealRound,
  drawHorseCard,
  advanceHorseReveal,
  getOwnHand,
  normalizeOnlineGame,
  projectCompetition,
  revealHorseCard,
  confirmHorseChallenge,
  getHorseOutcome,
  startHorseBattle,
  type OnlineGame,
  OnlineGameError,
} from '../shared/online-game';
import {
  type EventSnapshot,
  type GroupId,
  type ParticipantId,
  type Session,
} from '../shared/domain';

const assignments: Record<ParticipantId, GroupId> = {
  jacky: 'bear',
  brian: 'bear',
  berlin: 'carp',
  wei: 'carp',
  jimmy: 'plum',
  jasmine: 'plum',
  yoro: 'bubble_tea',
  r2: 'bubble_tea',
  winnie: 'dark_horse',
};

const event = (): EventSnapshot => ({
  id: 'annual-festival',
  title: '決戰 21 點 × 黑馬逆襲',
  phase: 'REVEALED',
  round: 1,
  checkedIn: {},
  draw: { id: 'online-test', assignments, startedAt: 1, revealAt: 1 },
  updatedAt: 1,
});
const participant = (id: ParticipantId): Session => ({
  role: 'participant',
  participantId: id,
  displayName: id,
});
const host: Session = { role: 'host', displayName: '主持人' };

function start(): OnlineGame {
  let state = createOnlineGame(createCompetition(event(), 1));
  state = applyHostCommand(state, { type: 'start-next' }, 2, () => new Uint8Array([0]));
  return state;
}

function card(rank: Card['rank'], suit: Card['suit']): Card {
  return { rank, suit };
}

function winningCards() {
  return [
    [
      { rank: 'K', suit: 'spades' },
      { rank: '2', suit: 'hearts' },
    ],
    [
      { rank: 'A', suit: 'clubs' },
      { rank: '3', suit: 'diamonds' },
    ],
  ] as const;
}

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(OnlineGameError);
    return (error as OnlineGameError).code;
  }
  throw new Error('expected OnlineGameError');
}

describe('online private aggregate', () => {
  it('fails closed when a broken random source never produces an unbiased draw', () => {
    const state = start();
    const matchId = state.competition.activeMatchId!;
    state.decks[matchId].cards = [];
    expect(
      codeOf(() =>
        applyHostCommand(state, { type: 'reshuffle', matchId }, 5000, () => new Uint8Array([255])),
      ),
    ).toBe('RANDOMNESS_UNAVAILABLE');
    expect(state.decks[matchId].cards).toEqual([]);
    expect(state.competition.matches[matchId].shuffleNumber).toBe(0);
  });
  it('uses all 52 cards without replacement, waits for host shuffle, then continues the same score', () => {
    let state = start();
    const matchId = state.competition.activeMatchId!;
    const ranks: Card['rank'][] = [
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
    const suits: Card['suit'][] = ['clubs', 'diamonds', 'hearts', 'spades'];
    state.decks[matchId].cards = ranks.flatMap((rank) => suits.map((suit) => card(rank, suit)));
    const seen = new Set<string>();
    for (let n = 1; n <= 13; n++) {
      state = dealRound(state, { matchId, roundNumber: n, requestId: `full-deck-${n}` }, n * 3000);
      for (const hand of Object.values(state.round!.hands))
        for (const item of hand!) {
          const key = `${item.rank}:${item.suit}`;
          expect(seen.has(key)).toBe(false);
          seen.add(key);
        }
      state = confirmChoice(state, 'jacky', state.round!.id, 0, n * 3000 + 2200);
      state = confirmChoice(state, 'brian', state.round!.id, 0, n * 3000 + 2200);
    }
    expect(seen.size).toBe(52);
    expect(state.competition.matches[matchId].totals).toEqual([0, 0]);
    expect(state.decks[matchId].cards).toHaveLength(0);
    expect(
      codeOf(() => dealRound(state, { matchId, roundNumber: 14, requestId: 'empty-deck' }, 45000)),
    ).toBe('RESHUFFLE_REQUIRED');
    const shuffled = applyHostCommand(state, { type: 'reshuffle', matchId }, 46000);
    expect(shuffled.competition.matches[matchId].nextRound).toBe(14);
    expect(shuffled.competition.matches[matchId].totals).toEqual([0, 0]);
    expect(Object.keys(shuffled.competition.matches[matchId].rounds)).toHaveLength(13);
    expect(shuffled.decks[matchId].cards).toHaveLength(52);
    const continued = dealRound(
      shuffled,
      { matchId, roundNumber: 14, requestId: 'after-shuffle' },
      47000,
    );
    expect(continued.decks[matchId].cards).toHaveLength(48);
    expect(
      dealRound(continued, { matchId, roundNumber: 1, requestId: 'full-deck-1' }, 48000),
    ).toEqual(continued);
  });
  it('deals A1/B1/A2/B2 with owner-only hand projection and immutable retries', () => {
    let state = start();
    const matchId = state.competition.activeMatchId!;
    state.decks[matchId].cards = [
      card('A', 'clubs'),
      card('2', 'diamonds'),
      card('K', 'hearts'),
      card('Q', 'spades'),
    ];
    const dealt = dealRound(
      state,
      { matchId, roundNumber: 1, requestId: 'deal-1' },
      100,
      () => new Uint8Array([0]),
    );
    expect(getOwnHand(dealt, participant('jacky'))).toMatchObject({
      cards: [card('A', 'clubs'), card('K', 'hearts')],
      visibleAt: [500, 500 + 900],
      dealEndsAt: 2300,
    });
    expect(getOwnHand(dealt, participant('brian'))).toMatchObject({
      cards: [card('2', 'diamonds'), card('Q', 'spades')],
      visibleAt: [950, 1850],
    });
    expect(getOwnHand(dealt, host)).toBeNull();
    expect(projectCompetition(dealt)).not.toHaveProperty('decks');
    expect(JSON.stringify(projectCompetition(dealt))).not.toContain('hands');
    const retried = dealRound(
      dealt,
      { matchId, roundNumber: 1, requestId: 'deal-1' },
      999,
      () => new Uint8Array([1]),
    );
    expect(retried).toEqual(dealt);
  });

  it('locks choices, treats point index zero as selected, and scores once after both finish', () => {
    let state = start();
    const matchId = state.competition.activeMatchId!;
    state.decks[matchId].cards = [
      card('K', 'spades'),
      card('A', 'clubs'),
      card('2', 'hearts'),
      card('3', 'diamonds'),
    ];
    state = dealRound(
      state,
      { matchId, roundNumber: 1, requestId: 'deal-score' },
      100,
      () => new Uint8Array([0]),
    );
    state = confirmChoice(state, 'jacky', 'preliminary:bear:1', 0, 3000);
    expect(state.competition.matches[matchId].rounds['1']).toBeUndefined();
    const scored = confirmChoice(state, 'brian', 'preliminary:bear:1', 0, 3001);
    expect(scored.competition.matches[matchId].rounds['1']).toBeDefined();
    expect(scored.competition.matches[matchId].totals).toEqual([24, 0]);
    expect(confirmChoice(scored, 'brian', 'preliminary:bear:1', 0, 4000)).toEqual(scored);
    expect(codeOf(() => confirmChoice(scored, 'brian', 'preliminary:bear:1', 1, 4000))).toBe(
      'CHOICE_LOCKED',
    );
  });

  it('requires explicit host reshuffle after the deck is exhausted', () => {
    let state = start();
    const matchId = state.competition.activeMatchId!;
    state.decks[matchId].cards = [card('A', 'clubs'), card('2', 'diamonds'), card('3', 'hearts')];
    expect(
      codeOf(() => dealRound(state, { matchId, roundNumber: 1, requestId: 'too-few' }, 10)),
    ).toBe('RESHUFFLE_REQUIRED');
    const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
    const suits = ['clubs', 'diamonds', 'hearts', 'spades'];
    state.competition.matches[matchId].usedCards = suits
      .flatMap((suit) => ranks.map((rank) => `${rank}:${suit}`))
      .slice(0, 49);
    const reshuffled = applyHostCommand(
      state,
      { type: 'reshuffle', matchId },
      11,
      () => new Uint8Array([0]),
    );
    expect(reshuffled.decks[matchId].cards).toHaveLength(52);
    expect(reshuffled.competition.matches[matchId].shuffleEvents).toHaveLength(2);
  });

  it('normalizes RTDB-stripped empty ledgers without exposing private fields', () => {
    const state = start();
    const raw = JSON.parse(
      JSON.stringify(state, (_key, value) =>
        value === null ||
        (Array.isArray(value) && value.length === 0) ||
        (value &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          Object.keys(value).length === 0)
          ? undefined
          : value,
      ),
    );
    const restored = normalizeOnlineGame(raw)!;
    expect(restored).toBeTruthy();
    expect(restored.round).toBeNull();
    expect(projectCompetition(restored)).not.toHaveProperty('decks');
  });

  it('leaves a fresh missing deck for one cryptographic ensureDeck initialization', () => {
    const state = start();
    const matchId = state.competition.activeMatchId!;
    const raw = structuredClone(state) as unknown as Record<string, unknown>;
    raw.decks = {};
    const restored = normalizeOnlineGame(raw)!;
    expect(restored.decks[matchId]).toBeUndefined();
    const dealt = dealRound(
      restored,
      { matchId, roundNumber: 1, requestId: 'missing-deck' },
      100,
      () => new Uint8Array([0]),
    );
    expect(dealt.decks[matchId].cards).toHaveLength(48);
  });

  it('rejects a missing deck after a match already has card history', () => {
    const state = start();
    const matchId = state.competition.activeMatchId!;
    state.competition.matches[matchId].usedCards = ['A:clubs'];
    const raw = structuredClone(state) as unknown as Record<string, unknown>;
    raw.decks = {};
    expect(normalizeOnlineGame(raw)).toBeNull();
  });

  it('rejects prototype-looking suits instead of resolving inherited aliases', () => {
    const state = start();
    const matchId = state.competition.activeMatchId!;
    const raw = structuredClone(state) as Record<string, any>;
    raw.decks[matchId].cards[0] = { rank: 'A', suit: '__proto__' };
    expect(normalizeOnlineGame(raw)).toBeNull();
  });

  it('keeps a revealed private round replayable after Firebase-shaped serialization', () => {
    let state = start();
    const matchId = state.competition.activeMatchId!;
    state.decks[matchId].cards = [
      card('K', 'spades'),
      card('A', 'clubs'),
      card('2', 'hearts'),
      card('3', 'diamonds'),
    ];
    state = dealRound(
      state,
      { matchId, roundNumber: 1, requestId: 'firebase-deal' },
      100,
      () => new Uint8Array([0]),
    );
    state = confirmChoice(state, 'jacky', `${matchId}:1`, 0, 3000);
    state = confirmChoice(state, 'brian', `${matchId}:1`, 1, 3001);
    const raw = JSON.parse(JSON.stringify(state));
    const restored = normalizeOnlineGame(raw)!;
    expect(restored.round?.choices).toEqual({ jacky: 0, brian: 1 });
    expect(confirmChoice(restored, 'brian', `${matchId}:1`, 1, 3000)).toEqual(restored);
  });

  it('does not let the host bypass private horse draw ownership', () => {
    const competition = createCompetition(event(), 1);
    const state = createOnlineGame(competition);
    expect(codeOf(() => applyHostCommand(state, { type: 'horse-draw', rank: 1 }, 2))).toBe(
      'MANUAL_HORSE_DRAW_FORBIDDEN',
    );
    expect(codeOf(() => drawHorseCard(state, 'jacky', 0, 'horse-1', 2))).toBe('NOT_PARTICIPANT');
  });

  it('auto-flips the private horse selection, waits for owner confirmation, then lets the host start', () => {
    let competition = createCompetition(event(), 1);
    for (let index = 0; index < 4; index += 1) {
      competition = applyCompetitionCommand(competition, { type: 'start-next' }, index + 2);
      const matchId = competition.activeMatchId!;
      competition = applyCompetitionCommand(
        competition,
        {
          type: 'submit-round',
          matchId,
          roundNumber: 1,
          cards: winningCards(),
          requestId: `pre-${index}`,
        },
        index + 3,
      );
      const pending = pendingResultMatch(competition)!;
      for (const playerId of pending.players)
        competition = acknowledgeMatchResult(competition, playerId, pending.id, index + 4);
    }
    competition = applyCompetitionCommand(competition, { type: 'start-next' }, 9);
    const groups: [number, ParticipantId[]][] = [
      [24, ['jacky', 'berlin', 'jimmy', 'yoro']],
      [0, ['brian', 'wei', 'jasmine', 'r2']],
    ];
    for (const [score, players] of groups) {
      competition = applyCompetitionCommand(
        competition,
        { type: 'start-group-tiebreak', score },
        10,
      );
      const cards: Partial<Record<ParticipantId, [Card, Card]>> = {};
      const ranks: Card['rank'][] = ['K', 'Q', 'J', '10'];
      players.forEach((id, index) => {
        cards[id] = [
          { ...card(ranks[index], 'clubs'), use: 'point' },
          { ...card(String(index + 2) as Card['rank'], 'hearts'), use: 'suit' },
        ];
      });
      competition = recordGroupTiebreakRound(
        competition,
        competition.activeTiebreakId!,
        1,
        cards,
        20,
      );
    }
    let state = createOnlineGame(competition);
    state = applyHostCommand(
      state,
      {
        type: 'confirm-ranking',
        order: ['jacky', 'berlin', 'jimmy', 'yoro', 'brian', 'wei', 'jasmine', 'r2'],
      },
      31,
      () => new Uint8Array([0]),
    );
    expect(state.privateHorseDeck).toHaveLength(8);
    const drawn = drawHorseCard(state, 'winnie', 0, 'horse-pick', 32, () => new Uint8Array([0]));
    expect(drawn.competition.status).toBe('HORSE_DRAW');
    expect(drawn.competition.horseChallenge).toBeNull();
    expect(drawn.competition.activeMatchId).toBeNull();
    expect(drawn.competition.horseDrawState).toEqual({
      phase: 'DRAWN',
      cardIndex: 0,
      selectedAt: 32,
      revealStartedAt: 1032,
      revealAt: 3432,
    });
    expect(drawn.competition.horseDrawState).not.toHaveProperty('rank');
    expect(drawn.competition.horseDrawState).not.toHaveProperty('targetId');
    expect(projectCompetition(drawn)).not.toHaveProperty('privateHorseDeck');
    expect(projectCompetition(drawn).horseChallenge).toBeNull();
    expect(drawHorseCard(drawn, 'winnie', 0, 'horse-pick', 33)).toEqual(drawn);
    expect(codeOf(() => drawHorseCard(drawn, 'winnie', 1, 'other-pick', 33))).toBe('CHOICE_LOCKED');
    const rank = drawn.privateHorseDeck![0] as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
    const targetId = state.competition.ranking![rank - 1];
    // Only the horse owner can read the private outcome before confirmation.
    expect(getHorseOutcome(drawn, { role: 'participant', participantId: 'winnie', displayName: 'Winnie' }))
      .toMatchObject({ rank, targetId, revealStartedAt: 1032, revealAt: 3432 });
    expect(getHorseOutcome(drawn, { role: 'participant', participantId: targetId, displayName: 'Target' })).toBeNull();
    expect(getHorseOutcome(drawn, { role: 'host', displayName: '主持人' })).toBeNull();

    // No owner action is needed: the server timeline flips the card.
    expect(advanceHorseReveal(drawn, 1031)).toEqual(drawn);
    const flipping = advanceHorseReveal(drawn, 1032);
    expect(flipping.competition.status).toBe('HORSE_DRAW');
    expect(flipping.competition.horseChallenge).toBeNull();
    expect(flipping.competition.horseDrawState).toMatchObject({
      phase: 'FLIPPING',
      cardIndex: 0,
      selectedAt: 32,
      revealStartedAt: 1032,
      revealAt: 3432,
    });
    expect(flipping.competition.horseDrawState).not.toHaveProperty('rank');
    expect(flipping.competition.horseDrawState).not.toHaveProperty('targetId');
    expect(revealHorseCard(flipping, 'winnie', 1033)).toEqual(flipping);
    expect(codeOf(() => confirmHorseChallenge(flipping, 'winnie', 3431))).toBe('INVALID_STATE');
    expect(codeOf(() => startHorseBattle(flipping, 3432))).toBe('INVALID_STATE');
    const revealed = advanceHorseReveal(flipping, 3432);
    expect(revealed.competition.status).toBe('HORSE_DRAW');
    expect(revealed.competition.horseDrawState).toMatchObject({
      phase: 'REVEALED',
      revealedAt: 3432,
    });
    expect(revealed.competition.horseDrawState).not.toHaveProperty('rank');
    expect(revealed.competition.horseDrawState).not.toHaveProperty('targetId');
    expect(advanceHorseReveal(revealed, 5000)).toEqual(revealed);
    // Host cannot start and nobody else can confirm before the owner does.
    expect(codeOf(() => startHorseBattle(revealed, 3432))).toBe('INVALID_STATE');
    expect(codeOf(() => confirmHorseChallenge(revealed, targetId, 3432))).toBe('NOT_PARTICIPANT');
    const confirmed = confirmHorseChallenge(revealed, 'winnie', 3500);
    expect(confirmed.competition.horseDrawState).toMatchObject({
      phase: 'CONFIRMED',
      confirmedAt: 3500,
      rank,
      targetId,
    });
    expect(confirmHorseChallenge(confirmed, 'winnie', 3600)).toEqual(confirmed);
    const battle = startHorseBattle(confirmed, 3600);
    expect(battle.competition.status).toBe('HORSE_BATTLE');
    expect(battle.competition.activeMatchId).toBe('horse');
    expect(battle.competition.horseChallenge?.cardIndex).toBe(0);
    expect(battle.competition.horseChallenge?.rank).toBe(rank);
    expect(battle.competition.horseDrawState?.battleStartedAt).toBe(3600);
    expect(startHorseBattle(battle, 4000)).toEqual(battle);
    expect(confirmHorseChallenge(battle, 'winnie', 4000)).toEqual(battle);

    // Existing archives predate the presentation timeline. They remain
    // readable and replay-idempotent instead of being forced through a new
    // reveal sequence.
    const legacyRaw = structuredClone(battle) as unknown as Record<string, any>;
    delete legacyRaw.horsePresentation;
    delete legacyRaw.competition.horseDrawState;
    legacyRaw.horseDraw = { requestId: 'legacy-horse', cardIndex: 0 };
    const legacy = normalizeOnlineGame(legacyRaw)!;
    expect(legacy).toBeTruthy();
    expect(projectCompetition(legacy)).not.toHaveProperty('horseDrawState');
    expect(startHorseBattle(legacy, 5000)).toEqual(legacy);

    // Legacy DRAWN records have no flip schedule; repair anchors the
    // timeline at the original selection and lands in awaiting-confirmation.
    const legacyDrawnRaw = structuredClone(drawn) as unknown as Record<string, any>;
    delete legacyDrawnRaw.horsePresentation.revealStartedAt;
    delete legacyDrawnRaw.horsePresentation.revealAt;
    delete legacyDrawnRaw.horsePresentation.rank;
    delete legacyDrawnRaw.horsePresentation.targetId;
    delete legacyDrawnRaw.horseDraw.revealStartedAt;
    delete legacyDrawnRaw.horseDraw.revealAt;
    legacyDrawnRaw.competition.horseDrawState = { phase: 'DRAWN', cardIndex: 0, selectedAt: 32 };
    const legacyDrawn = normalizeOnlineGame(legacyDrawnRaw)!;
    const repaired = revealHorseCard(legacyDrawn, 'winnie', 5000);
    expect(repaired.competition.horseDrawState).toMatchObject({ phase: 'REVEALED', revealAt: 3432 });
    expect(repaired.competition.horseDrawState).not.toHaveProperty('rank');
    expect(confirmHorseChallenge(repaired, 'winnie', 5000).competition.horseDrawState?.phase).toBe('CONFIRMED');

    // Legacy REVEALED records published the outcome and had no confirmation;
    // they become awaiting-confirmation with the outcome stripped publicly.
    const legacyRevealedRaw = structuredClone(confirmed) as unknown as Record<string, any>;
    legacyRevealedRaw.horsePresentation.phase = 'REVEALED';
    delete legacyRevealedRaw.horsePresentation.confirmedAt;
    delete legacyRevealedRaw.horseDraw.confirmedAt;
    legacyRevealedRaw.competition.horseDrawState = {
      phase: 'REVEALED', cardIndex: 0, selectedAt: 32,
      revealStartedAt: 1032, revealAt: 3432, revealedAt: 3432, rank, targetId,
    };
    const legacyRevealed = normalizeOnlineGame(legacyRevealedRaw)!;
    expect(projectCompetition(legacyRevealed).horseDrawState).toMatchObject({ phase: 'REVEALED' });
    expect(projectCompetition(legacyRevealed).horseDrawState).not.toHaveProperty('rank');
    expect(codeOf(() => startHorseBattle(legacyRevealed, 5000))).toBe('INVALID_STATE');
    expect(confirmHorseChallenge(legacyRevealed, 'winnie', 5000).competition.horseDrawState)
      .toMatchObject({ phase: 'CONFIRMED', rank, targetId });
  });
});
