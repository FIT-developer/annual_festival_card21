import { describe, expect, it } from 'vitest';
import {
  acknowledgeMatchResult,
  applyCompetitionCommand,
  CompetitionError,
  createCompetition,
  horseClimbState,
  normalizeCompetition,
  pendingResultMatch,
  recordGroupTiebreakRound,
  type Card,
  type Competition,
  type CompetitionCommand,
} from '../shared/competition';
import {
  applyHostCommand,
  createOnlineGame,
  projectCompetition,
} from '../shared/online-game';
import type { EventSnapshot, GroupId, ParticipantId } from '../shared/domain';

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
    draw: { id: 'draw-climb', assignments, startedAt: 1, revealAt: 1 },
    updatedAt: 1,
  };
}

const card = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
// Player 0 scores (13 - 1) x 2 = 24 and completes the match in one round.
const horseWins = [
  [card('K', 'spades'), card('2', 'hearts')],
  [card('A', 'clubs'), card('3', 'diamonds')],
] as const;
const horseLoses = [horseWins[1], horseWins[0]] as const;

let clock = 100;
function command(competition: Competition, value: CompetitionCommand): Competition {
  clock += 1;
  return applyCompetitionCommand(competition, value, clock);
}

function ackBoth(competition: Competition): Competition {
  const pending = pendingResultMatch(competition)!;
  let next = competition;
  for (const playerId of pending.players) {
    clock += 1;
    next = acknowledgeMatchResult(next, playerId, pending.id, clock);
  }
  return next;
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

/** Competition at HORSE_DRAW with ranking jacky, berlin, jimmy, yoro, ... */
function atHorseDraw(): Competition {
  let competition = createCompetition(event(), 1);
  for (let index = 0; index < 4; index += 1) {
    competition = command(competition, { type: 'start-next' });
    competition = command(competition, {
      type: 'submit-round',
      matchId: competition.activeMatchId!,
      roundNumber: 1,
      cards: horseWins,
      requestId: `prelim-${index}`,
    });
    competition = ackBoth(competition);
  }
  competition = command(competition, { type: 'start-next' });
  const groups: [number, ParticipantId[]][] = [
    [24, ['jacky', 'berlin', 'jimmy', 'yoro']],
    [0, ['brian', 'wei', 'jasmine', 'r2']],
  ];
  for (const [score, players] of groups) {
    competition = command(competition, { type: 'start-group-tiebreak', score });
    const cards: Partial<Record<ParticipantId, [Card, Card]>> = {};
    const ranks: Card['rank'][] = ['K', 'Q', 'J', '10'];
    players.forEach((id, index) => {
      cards[id] = [
        { ...card(ranks[index], 'clubs'), use: 'point' },
        { ...card(String(index + 2) as Card['rank'], 'hearts'), use: 'suit' },
      ];
    });
    clock += 1;
    competition = recordGroupTiebreakRound(
      competition,
      competition.activeTiebreakId!,
      1,
      cards,
      clock,
    );
  }
  competition = command(competition, {
    type: 'confirm-ranking',
    order: ['jacky', 'berlin', 'jimmy', 'yoro', 'brian', 'wei', 'jasmine', 'r2'],
  });
  expect(competition.status).toBe('HORSE_DRAW');
  return competition;
}

function playHorseBattle(competition: Competition, horseWon: boolean): Competition {
  return command(competition, {
    type: 'submit-round',
    matchId: competition.activeMatchId!,
    roundNumber: 1,
    cards: horseWon ? horseWins : horseLoses,
    requestId: `battle-${competition.activeMatchId!.replace(':', '-')}-${clock}`,
  });
}

/** Host advance: both players acknowledge, then the host pushes forward. */
function advance(competition: Competition): Competition {
  return command(ackBoth(competition), { type: 'finalize' });
}

describe('black-horse forced climb', () => {
  it('win rank 3, win rank 2, lose rank 1: horse stops at rank 2', () => {
    let competition = command(atHorseDraw(), { type: 'horse-draw', rank: 3 });
    expect(competition.activeMatchId).toBe('horse');
    expect(competition.matches['horse'].players).toEqual(['winnie', 'jimmy']);

    competition = playHorseBattle(competition, true);
    let climb = horseClimbState(competition)!;
    expect(climb).toMatchObject({
      legacy: false,
      wins: 1,
      drawnRank: 3,
      achievedRank: 3,
      nextRank: 2,
      nextTargetId: 'berlin',
      complete: false,
      finalRank: null,
    });
    expect(competition.finalRanking).toBeNull();

    // Acknowledgement gates the climb advance just like finalizing.
    expectCode(() => command(competition, { type: 'finalize' }), 'RESULT_ACK_REQUIRED');
    clock += 1;
    const oneAck = acknowledgeMatchResult(competition, 'winnie', 'horse', clock);
    expectCode(() => command(oneAck, { type: 'finalize' }), 'RESULT_ACK_REQUIRED');

    competition = advance(competition);
    expect(competition.status).toBe('HORSE_BATTLE');
    expect(competition.activeMatchId).toBe('horse:2');
    expect(competition.matches['horse:2'].players).toEqual(['winnie', 'berlin']);
    expect(competition.finalRanking).toBeNull();
    expect(competition.horseChallenge?.battles).toHaveLength(2);
    expect(competition.audit.some((entry) => entry.type === 'horse-climb')).toBe(true);
    climb = horseClimbState(competition)!;
    expect(climb).toMatchObject({ achievedRank: 3, nextRank: null, complete: false });

    competition = playHorseBattle(competition, true);
    expect(horseClimbState(competition)).toMatchObject({
      wins: 2,
      achievedRank: 2,
      nextRank: 1,
      nextTargetId: 'jacky',
      complete: false,
    });
    competition = advance(competition);
    expect(competition.activeMatchId).toBe('horse:1');
    expect(competition.matches['horse:1'].players).toEqual(['winnie', 'jacky']);

    competition = playHorseBattle(competition, false);
    expect(horseClimbState(competition)).toMatchObject({
      wins: 2,
      achievedRank: 2,
      nextRank: null,
      complete: true,
      finalRank: 2,
    });
    competition = advance(competition);
    expect(competition.status).toBe('FINALIZED');
    expect(competition.finalRanking).toEqual([
      'jacky',
      'winnie',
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
    expect(competition.awards?.[1].participantId).toBe('winnie');
  });

  it('climbs all the way to rank 1 and only then finalizes', () => {
    let competition = command(atHorseDraw(), { type: 'horse-draw', rank: 2 });
    competition = playHorseBattle(competition, true);
    competition = advance(competition);
    expect(competition.activeMatchId).toBe('horse:1');
    competition = playHorseBattle(competition, true);
    expect(horseClimbState(competition)).toMatchObject({
      wins: 2,
      achievedRank: 1,
      nextRank: null,
      complete: true,
      finalRank: 1,
    });
    competition = advance(competition);
    expect(competition.status).toBe('FINALIZED');
    expect(competition.finalRanking?.[0]).toBe('winnie');
    expect(competition.finalRanking).toHaveLength(9);
  });

  it('keeps the original insertion when the first battle is lost', () => {
    let competition = command(atHorseDraw(), { type: 'horse-draw', rank: 3 });
    competition = playHorseBattle(competition, false);
    expect(horseClimbState(competition)).toMatchObject({
      wins: 0,
      achievedRank: null,
      complete: true,
      finalRank: 4,
    });
    competition = advance(competition);
    expect(competition.status).toBe('FINALIZED');
    expect(competition.finalRanking).toEqual([
      'jacky',
      'berlin',
      'jimmy',
      'winnie',
      'yoro',
      'brian',
      'wei',
      'jasmine',
      'r2',
    ]);
  });

  it('offers no voluntary stop: advancing after a win always opens the next battle', () => {
    let competition = command(atHorseDraw(), { type: 'horse-draw', rank: 4 });
    competition = playHorseBattle(competition, true);
    // No command finalizes mid-climb; awards and redraw are rejected too.
    expectCode(() => command(competition, { type: 'awards' }), 'INVALID_STATE');
    expectCode(() => command(competition, { type: 'horse-draw', rank: 1 }), 'INVALID_STATE');
    competition = advance(competition);
    expect(competition.status).toBe('HORSE_BATTLE');
    expect(competition.finalRanking).toBeNull();
    expect(competition.activeMatchId).toBe('horse:3');
    expect(competition.matches['horse:3'].players).toEqual(['winnie', 'jimmy']);
  });

  it('force-advance also climbs instead of finalizing', () => {
    let competition = command(atHorseDraw(), { type: 'horse-draw', rank: 3 });
    competition = playHorseBattle(competition, true);
    competition = command(competition, { type: 'finalize', force: true });
    expect(competition.activeMatchId).toBe('horse:2');
    expect(competition.finalRanking).toBeNull();
  });

  it('legacy single-battle records still finalize with the old insertion', () => {
    let competition = command(atHorseDraw(), { type: 'horse-draw', rank: 3 });
    competition = playHorseBattle(competition, true);
    const legacy = JSON.parse(JSON.stringify(competition)) as Competition;
    delete legacy.horseChallenge!.battles;
    delete legacy.horseChallenge!.drawnRank;
    delete legacy.horseChallenge!.achievedRank;
    delete legacy.horseChallenge!.nextRank;
    delete legacy.horseChallenge!.climbComplete;
    const restored = normalizeCompetition(legacy)!;
    expect(horseClimbState(restored)).toMatchObject({ legacy: true, complete: true });
    const finalized = advance(restored);
    expect(finalized.status).toBe('FINALIZED');
    expect(finalized.finalRanking).toEqual([
      'jacky',
      'berlin',
      'winnie',
      'jimmy',
      'yoro',
      'brian',
      'wei',
      'jasmine',
      'r2',
    ]);
  });

  it('survives an RTDB round-trip that drops nulls mid-climb', () => {
    let competition = command(atHorseDraw(), { type: 'horse-draw', rank: 3 });
    competition = playHorseBattle(competition, true);
    competition = advance(competition);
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
    expect(restored.horseChallenge?.battles).toHaveLength(2);
    expect(horseClimbState(restored)).toMatchObject({
      legacy: false,
      wins: 1,
      achievedRank: 3,
      nextRank: null,
      complete: false,
    });
    // And the restored record can finish the climb.
    let next = playHorseBattle(restored, false);
    next = advance(next);
    expect(next.finalRanking?.indexOf('winnie')).toBe(2);
  });

  it('correcting a climb win into a loss ends the climb at the secured rank', () => {
    let competition = command(atHorseDraw(), { type: 'horse-draw', rank: 3 });
    competition = playHorseBattle(competition, true);
    competition = advance(competition);
    competition = playHorseBattle(competition, true);
    expect(horseClimbState(competition)).toMatchObject({ achievedRank: 2, nextRank: 1 });
    competition = command(competition, {
      type: 'correct-round',
      matchId: 'horse:2',
      roundNumber: 1,
      cards: horseLoses,
      reason: '重看牌面',
    });
    expect(competition.horseChallenge).toMatchObject({
      result: 'failure',
      success: false,
    });
    expect(horseClimbState(competition)).toMatchObject({
      wins: 1,
      achievedRank: 3,
      nextRank: null,
      complete: true,
      finalRank: 3,
    });
    // Corrected result needs fresh acknowledgement before finalizing.
    expectCode(() => command(competition, { type: 'finalize' }), 'RESULT_ACK_REQUIRED');
    competition = advance(competition);
    expect(competition.finalRanking?.indexOf('winnie')).toBe(2);
  });

  it('online host advance opens the next battle with its own deck (demo/worker path)', () => {
    let competition = command(atHorseDraw(), { type: 'horse-draw', rank: 3 });
    competition = playHorseBattle(competition, true);
    competition = ackBoth(competition);
    const game = createOnlineGame(competition);
    clock += 1;
    const next = applyHostCommand(game, { type: 'finalize' }, clock);
    expect(next.competition.activeMatchId).toBe('horse:2');
    expect(next.competition.status).toBe('HORSE_BATTLE');
    expect(next.round).toBeNull();
    expect(next.decks['horse:2']?.cards).toHaveLength(52);
    const projected = projectCompetition(next);
    expect(projected.horseChallenge?.battles).toHaveLength(2);
    expect(projected.finalRanking).toBeNull();
  });
});
