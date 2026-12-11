import { describe, expect, it } from 'vitest';
import {
  acknowledgeMatchResult,
  applyCompetitionCommand,
  CompetitionError,
  createCompetition,
  normalizeCompetition,
  parseCompetitionCommand,
  pendingResultMatch,
  rankings,
  recordGroupTiebreakRound,
  scoreCards,
  type Card,
  type Competition,
  type CompetitionCommand,
  type FourCards,
} from '../shared/competition';
import { type EventSnapshot, type GroupId, type ParticipantId } from '../shared/domain';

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

function event(): EventSnapshot {
  return {
    id: 'annual-festival',
    title: '決戰 21 點 × 黑馬逆襲',
    phase: 'REVEALED',
    round: 7,
    checkedIn: {},
    draw: { id: 'draw-test', assignments, startedAt: 1, revealAt: 1 },
    updatedAt: 1,
  };
}

function card(rank: Card['rank'], suit: Card['suit'], use?: Card['use']): Card {
  return use ? { rank, suit, use } : { rank, suit };
}

function winningCards(winner: 0 | 1 = 0) {
  const first = [card('K', 'spades', 'point'), card('2', 'hearts', 'suit')];
  const second = [card('A', 'clubs', 'point'), card('3', 'diamonds', 'suit')];
  return winner === 0 ? ([first, second] as const) : ([second, first] as const);
}

function onePointCards(seed: number) {
  const suits = ['clubs', 'diamonds', 'hearts', 'spades'] as const;
  const a = suits[seed % 4];
  const b = suits[(seed + 1) % 4];
  const c = suits[(seed + 2) % 4];
  const d = suits[(seed + 3) % 4];
  return [
    [card('2', a, 'point'), card('9', b, 'suit')],
    [card('A', c, 'point'), card('10', d, 'suit')],
  ] as const;
}

function command(
  competition: Competition,
  value: CompetitionCommand,
  now = competition.updatedAt + 1,
): Competition {
  // Model the real flow: both players acknowledge a completed result
  // before the host advances (unless a test explicitly forces).
  if (
    (value.type === 'start-next' || value.type === 'finalize') &&
    !value.force
  ) {
    const pending = pendingResultMatch(competition);
    if (pending) {
      for (const playerId of pending.players)
        competition = acknowledgeMatchResult(competition, playerId, pending.id, now);
    }
  }
  return applyCompetitionCommand(competition, value, now);
}

function submit(
  competition: Competition,
  cards: FourCards = winningCards(),
  requestId = `req-${competition.version}`,
): Competition {
  const matchId = competition.activeMatchId!;
  return command(competition, {
    type: 'submit-round',
    matchId,
    roundNumber: competition.matches[matchId].nextRound,
    cards,
    requestId,
  });
}

function startAndWinAllPreliminaries(): Competition {
  let competition = createCompetition(event(), 100);
  for (let index = 0; index < 4; index += 1) {
    competition = command(competition, { type: 'start-next' });
    competition = submit(competition, winningCards(), `prelim-${index}`);
  }
  // Both players acknowledge group four, then the host advances to TIEBREAK.
  competition = command(competition, { type: 'start-next' });
  return competition;
}

function completeTiebreak(
  competition: Competition,
  players: [ParticipantId, ParticipantId],
  id: string,
): Competition {
  let next = command(competition, { type: 'create-tiebreak', players });
  next = submit(next, winningCards(), id);
  return next;
}

function confirmAllTies(competition: Competition): Competition {
  let next = competition;
  const groups: [number, ParticipantId[]][] = [
    [24, ['jacky', 'berlin', 'jimmy', 'yoro']],
    [0, ['brian', 'wei', 'jasmine', 'r2']],
  ];
  for (const [score, players] of groups) {
    next = command(next, { type: 'start-group-tiebreak', score });
    const cards: Partial<Record<ParticipantId, [Card, Card]>> = {};
    const ranks: Card['rank'][] = ['K', 'Q', 'J', '10'];
    players.forEach((id, index) => {
      cards[id] = [
        card(ranks[index], 'clubs', 'point'),
        card(String(index + 2) as Card['rank'], 'hearts', 'suit'),
      ];
    });
    next = recordGroupTiebreakRound(next, next.activeTiebreakId!, 1, cards, next.updatedAt + 1);
  }
  return command(next, {
    type: 'confirm-ranking',
    order: ['jacky', 'berlin', 'jimmy', 'yoro', 'brian', 'wei', 'jasmine', 'r2'],
  });
}

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error('expected CompetitionError');
  } catch (error) {
    expect(error).toBeInstanceOf(CompetitionError);
    expect((error as CompetitionError).code).toBe(code);
  }
}

describe('competition scoring and card legality', () => {
  it('scores point rank, suit multiplier, floor, and preserves the losing zero', () => {
    const result = scoreCards([
      [card('K', 'spades'), card('2', 'spades')],
      [card('8', 'clubs'), card('3', 'diamonds')],
    ]);
    expect(result.pointValues).toEqual([13, 8]);
    expect(result.pointWinner).toBe(0);
    expect(result.multiplier).toBe(2);
    expect(result.roundScores).toEqual([10, 0]);
    expect(
      scoreCards([
        [card('7', 'spades'), card('2', 'clubs')],
        [card('7', 'diamonds'), card('3', 'hearts')],
      ]).roundScores,
    ).toEqual([0, 0]);
    expect(
      scoreCards([
        [card('A', 'clubs'), card('2', 'spades')],
        [card('3', 'hearts'), card('4', 'diamonds')],
      ]).roundScores,
    ).toEqual([0, 1]);
  });

  it('rejects duplicate physical cards within a round and across rounds', () => {
    let competition = createCompetition(event(), 1);
    competition = command(competition, { type: 'start-next' });
    expectCode(
      () =>
        submit(
          competition,
          [
            [card('A', 'clubs'), card('2', 'diamonds')],
            [card('A', 'clubs'), card('3', 'hearts')],
          ],
          'bad',
        ),
      'INVALID_CARDS',
    );
    const low = [
      [card('2', 'clubs'), card('9', 'diamonds')],
      [card('A', 'hearts'), card('10', 'spades')],
    ] as const;
    competition = submit(competition, low, 'first');
    expectCode(
      () =>
        command(competition, {
          type: 'submit-round',
          matchId: competition.activeMatchId!,
          roundNumber: 2,
          cards: [
            [card('2', 'clubs'), card('8', 'hearts')],
            [card('A', 'diamonds'), card('9', 'spades')],
          ],
          requestId: 'second',
        }),
      'CARD_ALREADY_USED',
    );
  });

  it('requires an explicit shuffle only when fewer than four cards remain', () => {
    let competition = createCompetition(event(), 1);
    competition = command(competition, { type: 'start-next' });
    const matchId = competition.activeMatchId!;
    expectCode(() => command(competition, { type: 'reshuffle', matchId }), 'RESHUFFLE_NOT_ALLOWED');
    // 13 zero-point rounds consume a complete deck. The match remains active.
    const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'] as const;
    for (let index = 0; index < ranks.length; index += 1) {
      const rank = ranks[index];
      const nextRank = ranks[(index + 1) % ranks.length];
      competition = submit(
        competition,
        [
          [card(rank, 'clubs'), card(nextRank, 'hearts')],
          [card(rank, 'diamonds'), card(nextRank, 'spades')],
        ],
        `zero-${index}`,
      );
    }
    expect(competition.matches[matchId].status).toBe('ACTIVE');
    expect(new Set(competition.matches[matchId].usedCards).size).toBe(52);
    competition = command(competition, { type: 'reshuffle', matchId });
    expect(competition.matches[matchId].usedCards).toEqual([]);
    expect(competition.matches[matchId].shuffleEvents).toHaveLength(2);
  });
});

describe('competition lifecycle, retries, corrections, and normalization', () => {
  it('creates the independent document and starts fixed bear/carp/plum/tea order', () => {
    let competition = createCompetition(event(), 100);
    expect(competition).toMatchObject({
      id: 'draw-test',
      eventId: 'annual-festival',
      drawId: 'draw-test',
      eventRound: 7,
      status: 'NOT_STARTED',
      horseId: 'winnie',
      createdAt: 100,
      updatedAt: 100,
    });
    expect(competition.preliminaryOrder).toEqual(['bear', 'carp', 'plum', 'bubble_tea']);
    for (const group of competition.preliminaryOrder.slice(0, 4)) {
      competition = command(competition, { type: 'start-next' });
      expect(competition.activeMatchId).toBe(`preliminary:${group}`);
      competition = submit(competition, winningCards(), `start-${group}`);
    }
    // Group four holds the result presentation until both players
    // acknowledge and the host advances into the tiebreak stage.
    expect(competition.status).toBe('PRELIMINARY');
    competition = command(competition, { type: 'start-next' });
    expect(competition.status).toBe('TIEBREAK');
    expect(Object.keys(competition.matches)).toEqual([
      'preliminary:bear',
      'preliminary:carp',
      'preliminary:plum',
      'preliminary:bubble_tea',
    ]);
  });

  it('does not double-count an exact duplicate request and conflicts on semantic differences', () => {
    let competition = createCompetition(event(), 1);
    competition = command(competition, { type: 'start-next' });
    const matchId = competition.activeMatchId!;
    const first = command(
      competition,
      {
        type: 'submit-round',
        matchId,
        roundNumber: 1,
        cards: winningCards(),
        requestId: 'retry-1',
      },
      2,
    );
    const duplicate = command(
      first,
      {
        type: 'submit-round',
        matchId,
        roundNumber: 1,
        cards: winningCards(),
        requestId: 'retry-1',
      },
      999,
    );
    expect(duplicate).toEqual(first);
    expectCode(
      () =>
        command(first, {
          type: 'submit-round',
          matchId,
          roundNumber: 2,
          cards: winningCards(1),
          requestId: 'retry-1',
        }),
      'DUPLICATE_REQUEST_CONFLICT',
    );
    expectCode(
      () =>
        command(first, {
          type: 'submit-round',
          matchId,
          roundNumber: 1,
          cards: winningCards(1),
          requestId: 'other',
        }),
      'NO_ACTIVE_MATCH',
    );
  });

  it('accepts numeric ranks 1..13, floors half multipliers, and rejects unsafe request keys', () => {
    expect(
      scoreCards([
        [card(10, 'clubs'), card(2, 'clubs')],
        [card(5, 'hearts'), card(3, 'diamonds')],
      ]).roundScores,
    ).toEqual([2, 0]);
    expect(
      scoreCards([
        [card('2', 'clubs'), card('4', 'clubs')],
        [card('A', 'hearts'), card('5', 'diamonds')],
      ]).roundScores,
    ).toEqual([0, 0]);
    const commandWith = {
      type: 'submit-round',
      matchId: 'preliminary:bear',
      roundNumber: 1,
      cards: winningCards(),
      requestId: '__proto__',
    };
    expectCode(() => parseCompetitionCommand(commandWith), 'INVALID_COMMAND');
    expect(
      parseCompetitionCommand({
        type: 'submit-round',
        matchId: 'x',
        roundNumber: 1,
        cards: winningCards(),
        requestId: 'same',
      }).type,
    ).toBe('submit-round');
  });

  it('corrects any round of the latest match, recomputes totals, and audits old/new cards', () => {
    let competition = createCompetition(event(), 1);
    competition = command(competition, { type: 'start-next' });
    const matchId = competition.activeMatchId!;
    const firstRound = [
      [card('2', 'clubs'), card('9', 'diamonds')],
      [card('A', 'hearts'), card('10', 'spades')],
    ] as const;
    competition = submit(competition, firstRound, 'correction-r1');
    competition = submit(competition, winningCards(), 'correction-r2');
    expect(competition.matches[matchId].status).toBe('COMPLETED');
    const replacement = [
      [card('3', 'clubs'), card('9', 'diamonds')],
      [card('A', 'hearts'), card('10', 'spades')],
    ] as const;
    competition = command(competition, {
      type: 'correct-round',
      matchId,
      roundNumber: 1,
      cards: replacement,
      reason: '誤植',
    });
    expect(competition.matches[matchId].totals).toEqual([25, 0]);
    expect(competition.audit.at(-1)).toMatchObject({
      type: 'correction',
      matchId,
      roundNumber: 1,
      reason: '誤植',
    });
    expect(competition.matches[matchId].rounds['1'].correctionReason).toBe('誤植');
  });

  it('rejects a correction that ends before later saved rounds and only allows latest match', () => {
    let competition = createCompetition(event(), 1);
    competition = command(competition, { type: 'start-next' });
    const firstMatch = competition.activeMatchId!;
    competition = submit(competition, winningCards(), 'old-match');
    competition = command(competition, { type: 'start-next' });
    const latest = competition.activeMatchId!;
    const first = [
      [card('2', 'clubs'), card('9', 'diamonds')],
      [card('A', 'hearts'), card('10', 'spades')],
    ] as const;
    competition = submit(competition, first, 'latest-r1');
    competition = submit(competition, winningCards(), 'latest-r2');
    expectCode(
      () =>
        command(competition, {
          type: 'correct-round',
          matchId: firstMatch,
          roundNumber: 1,
          cards: winningCards(),
          reason: '太早',
        }),
      'DOWNSTREAM_EXISTS',
    );
    expectCode(
      () =>
        command(competition, {
          type: 'correct-round',
          matchId: latest,
          roundNumber: 1,
          cards: winningCards(),
          reason: '會提前結束',
        }),
      'PREMATURE_END',
    );
  });

  it('normalizes RTDB-stripped nulls, empty maps, and awards with unknown amounts', () => {
    const fresh = createCompetition(event(), 4);
    expect(normalizeCompetition(null)).toBeNull();
    const stripped = JSON.parse(
      JSON.stringify(fresh, (_key, value) =>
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
    const restored = normalizeCompetition(stripped)!;
    expect(restored.matches).toEqual({});
    expect(restored.activeMatchId).toBeNull();
    expect(restored.ranking).toBeNull();
    expect(restored.horseChallenge).toBeNull();
    expect(restored.finalRanking).toBeNull();
    expect(restored.audit).toEqual([]);
    expect(() =>
      normalizeCompetition({ ...stripped, matches: { bad: { players: ['unknown', 'jacky'] } } }),
    ).toThrow(CompetitionError);
  });
});

describe('ties, horse challenge, final ranking, and prizes', () => {
  it('requires the whole same-score group to resolve and rejects unequal legacy pair schedules', () => {
    let competition = startAndWinAllPreliminaries();
    expect(rankings(competition).filter((entry) => entry.tied)).toHaveLength(8);
    expectCode(
      () =>
        command(competition, {
          type: 'confirm-ranking',
          order: ['jacky', 'berlin', 'jimmy', 'yoro', 'brian', 'wei', 'jasmine', 'r2'],
        }),
      'TIEBREAK_REQUIRED',
    );
    let oldPairs = completeTiebreak(competition, ['jacky', 'berlin'], 'legacy-top-1');
    oldPairs = completeTiebreak(oldPairs, ['jimmy', 'yoro'], 'legacy-top-2');
    oldPairs = completeTiebreak(oldPairs, ['brian', 'wei'], 'legacy-bottom-1');
    oldPairs = completeTiebreak(oldPairs, ['jasmine', 'r2'], 'legacy-bottom-2');
    expectCode(
      () =>
        command(oldPairs, {
          type: 'confirm-ranking',
          order: ['jacky', 'berlin', 'jimmy', 'yoro', 'brian', 'wei', 'jasmine', 'r2'],
        }),
      'TIEBREAK_REQUIRED',
    );
    competition = confirmAllTies(competition);
    expect(competition.ranking).toEqual([
      'jacky',
      'berlin',
      'jimmy',
      'yoro',
      'brian',
      'wei',
      'jasmine',
      'r2',
    ]);
    expect(competition.status).toBe('HORSE_DRAW');
  });

  it('inserts a successful horse at the challenged rank and maps fixed prizes', () => {
    let competition = confirmAllTies(startAndWinAllPreliminaries());
    competition = command(competition, { type: 'horse-draw', rank: 1 });
    competition = submit(competition, winningCards(), 'horse-success');
    competition = command(competition, { type: 'finalize' });
    expect(competition.finalRanking).toEqual([
      'winnie',
      'jacky',
      'berlin',
      'jimmy',
      'yoro',
      'brian',
      'wei',
      'jasmine',
      'r2',
    ]);
    // Award ceremony: top three reveal 3rd -> 2nd -> 1st before confirming.
    expect(competition.awardRevealStep).toBe(0);
    for (const step of [1, 2, 3] as const)
      competition = command(competition, { type: 'award-reveal', step });
    competition = command(competition, { type: 'awards' });
    expect(competition.awards).toHaveLength(9);
    expect(competition.awards?.map((award) => award.amount)).toEqual([
      null,
      null,
      10000,
      8800,
      8600,
      8000,
      6800,
      6600,
      6000,
    ]);
    expect(competition.awards?.[0]).toMatchObject({
      name: '森福德的祕寶',
      participantId: 'winnie',
    });
    expect(competition.awards?.[1]).toMatchObject({ name: 'BB 幫你刷', participantId: 'jacky' });
    const stripped = JSON.parse(
      JSON.stringify(competition, (_key, value) =>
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
    const restored = normalizeCompetition(stripped)!;
    expect(restored.awards).toHaveLength(9);
    expect(restored.awards?.slice(0, 2).map((award) => award.amount)).toEqual([null, null]);
  });

  it('allows correcting the latest horse match, reopens it, and clears stale result evidence', () => {
    let competition = confirmAllTies(startAndWinAllPreliminaries());
    competition = command(competition, { type: 'horse-draw', rank: 1 });
    const horseMatch = competition.activeMatchId!;
    competition = submit(competition, winningCards(), 'horse-first');
    expect(competition.horseChallenge?.success).toBe(true);
    competition = command(competition, {
      type: 'correct-round',
      matchId: horseMatch,
      roundNumber: 1,
      cards: [
        [card('A', 'clubs'), card('2', 'hearts')],
        [card('A', 'diamonds'), card('3', 'spades')],
      ],
      reason: '重看牌面',
    });
    expect(competition.matches[horseMatch].status).toBe('ACTIVE');
    expect(competition.horseChallenge).toMatchObject({
      result: null,
      success: null,
      winnerId: null,
    });
  });

  it.each([1, 4, 8] as const)('puts a failed horse immediately below challenged rank %i', (rank) => {
    let competition = confirmAllTies(startAndWinAllPreliminaries());
    competition = command(competition, { type: 'horse-draw', rank });
    const matchId = competition.activeMatchId!;
    competition = submit(competition, winningCards(1), 'horse-failure');
    expect(competition.horseChallenge).toMatchObject({
      rank,
      result: 'failure',
      success: false,
      targetId: competition.ranking![rank - 1],
    });
    expectCode(() => command(competition, { type: 'horse-draw', rank: 3 }), 'INVALID_STATE');
    expect(matchId).toBe('horse');
    competition = command(competition, { type: 'finalize' });
    const expected = [...competition.ranking!];
    expected.splice(rank, 0, 'winnie');
    expect(competition.finalRanking).toEqual(expected);
    expect(competition.finalRanking).toHaveLength(9);
    expect(new Set(competition.finalRanking).size).toBe(9);
  });
});

describe('competition serialization regressions', () => {
  it('preserves dense numeric RTDB rounds and request IDs, including terminal retries', () => {
    let competition = command(createCompetition(event(), 1), { type: 'start-next' });
    const matchId = competition.activeMatchId!;
    const request: CompetitionCommand = {
      type: 'submit-round',
      matchId,
      roundNumber: 1,
      cards: winningCards(),
      requestId: '1',
    };
    competition = command(competition, request);
    const match = competition.matches[matchId];
    const raw = structuredClone(competition) as unknown as Record<string, unknown>;
    raw.matches = {
      [matchId]: {
        ...match,
        rounds: [null, match.rounds['1']],
        requestLog: [null, match.requestLog['1']],
      },
    };
    const restored = normalizeCompetition(raw)!;
    expect(restored.matches[matchId].rounds['1'].totals).toEqual([24, 0]);
    expect(restored.matches[matchId].requestLog['1']).toBe(match.requestLog['1']);
    expect(command(restored, request, 999)).toEqual(restored);
    expectCode(
      () => command(restored, { ...request, roundNumber: 2 }),
      'DUPLICATE_REQUEST_CONFLICT',
    );
    expect(() =>
      normalizeCompetition({
        ...raw,
        matches: { [matchId]: { ...match, rounds: [null, null, match.rounds['1']] } },
      }),
    ).toThrow(CompetitionError);
  });

  it('finds the latest match by sequence after Firebase sorts object keys', () => {
    const competition = startAndWinAllPreliminaries();
    const sorted = Object.fromEntries(
      Object.entries(competition.matches).sort(([a], [b]) => a.localeCompare(b)),
    );
    const restored = normalizeCompetition({ ...competition, matches: sorted })!;
    const corrected = command(restored, {
      type: 'correct-round',
      matchId: 'preliminary:bubble_tea',
      roundNumber: 1,
      cards: winningCards(),
      reason: '核對最後一場牌面',
    });
    expect(corrected.audit.at(-1)).toMatchObject({
      type: 'correction',
      matchId: 'preliminary:bubble_tea',
    });
  });

  it('maps every numeric rank and rejects prototype names and conflicting card roles', () => {
    for (let rank = 1; rank <= 13; rank++) {
      expect(
        scoreCards([
          [card(rank, 'clubs'), card('K', 'hearts')],
          [card('A', 'diamonds'), card('Q', 'spades')],
        ]).pointValues[0],
      ).toBe(rank);
    }
    expect(
      scoreCards([
        [card('J', 'clubs'), card('2', 'hearts')],
        [card('Q', 'diamonds'), card('3', 'spades')],
      ]).pointValues,
    ).toEqual([11, 12]);
    for (const value of ['__proto__', 'constructor', 'toString']) {
      expect(() =>
        scoreCards([
          [{ rank: 'K', suit: value }, card('2', 'hearts')],
          [card('A', 'diamonds'), card('Q', 'spades')],
        ]),
      ).toThrow(CompetitionError);
      expect(() =>
        scoreCards([
          [{ rank: value, suit: 'clubs' }, card('2', 'hearts')],
          [card('A', 'diamonds'), card('Q', 'spades')],
        ]),
      ).toThrow(CompetitionError);
    }
    expect(() =>
      scoreCards([
        [card('K', 'clubs', 'suit'), card('2', 'hearts')],
        [card('A', 'diamonds'), card('Q', 'spades')],
      ]),
    ).toThrow(CompetitionError);
  });
});
