import { describe, expect, it } from 'vitest';
import {
  acknowledgeMatchResult,
  applyCompetitionCommand,
  CompetitionError,
  createCompetition,
  isPreliminaryComplete,
  normalizeCompetition,
  parseCompetitionCommand,
  pendingResultMatch,
  rankings,
  recordGroupTiebreakRound,
  resultAckCount,
  type Card,
  type Competition,
  type CompetitionCommand,
} from '../shared/competition';
import {
  acknowledgeMatchResult as acknowledgeOnlineMatchResult,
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
    draw: { id: 'draw-ack', assignments, startedAt: 1, revealAt: 1 },
    updatedAt: 1,
  };
}

const card = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
// Player 0 scores (13 - 1) x 2 = 24 and completes the match in one round.
const winningCards = [
  [card('K', 'spades'), card('2', 'hearts')],
  [card('A', 'clubs'), card('3', 'diamonds')],
] as const;

let clock = 100;
function command(competition: Competition, value: CompetitionCommand): Competition {
  clock += 1;
  return applyCompetitionCommand(competition, value, clock);
}

function playGroup(competition: Competition, requestId: string): Competition {
  let next = command(competition, { type: 'start-next' });
  next = command(next, {
    type: 'submit-round',
    matchId: next.activeMatchId!,
    roundNumber: 1,
    cards: winningCards,
    requestId,
  });
  return next;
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

describe('match result acknowledgement', () => {
  it('holds the completed match until both players acknowledge, then the host advances', () => {
    let competition = playGroup(createCompetition(event(), 1), 'ack-1');
    expect(competition.status).toBe('PRELIMINARY');
    const pending = pendingResultMatch(competition)!;
    expect(pending.id).toBe('preliminary:bear');
    expect(resultAckCount(pending)).toBe(0);

    expectCode(() => command(competition, { type: 'start-next' }), 'RESULT_ACK_REQUIRED');

    clock += 1;
    competition = acknowledgeMatchResult(competition, 'jacky', pending.id, clock);
    expect(resultAckCount(pendingResultMatch(competition)!)).toBe(1);
    expectCode(() => command(competition, { type: 'start-next' }), 'RESULT_ACK_REQUIRED');

    // Idempotent: acknowledging again does not bump the version.
    const version = competition.version;
    clock += 1;
    competition = acknowledgeMatchResult(competition, 'jacky', pending.id, clock);
    expect(competition.version).toBe(version);

    competition = ackBoth(competition);
    competition = command(competition, { type: 'start-next' });
    expect(competition.activeMatchId).toBe('preliminary:carp');
    expect(pendingResultMatch(competition)).toBeNull();
    expect(competition.matches['preliminary:bear'].resultAdvancedAt).toBeTypeOf('number');
  });

  it('only lets the two players of the match acknowledge their own result', () => {
    const competition = playGroup(createCompetition(event(), 1), 'ack-2');
    expectCode(
      () => acknowledgeMatchResult(competition, 'berlin', 'preliminary:bear', 500),
      'INVALID_STATE',
    );
    expectCode(
      () => acknowledgeMatchResult(competition, 'winnie', 'preliminary:bear', 500),
      'INVALID_STATE',
    );
    expectCode(
      () => acknowledgeMatchResult(competition, 'jacky', 'preliminary:carp', 500),
      'MATCH_NOT_FOUND',
    );
  });

  it('lets the host force-advance when a player never acknowledges', () => {
    let competition = playGroup(createCompetition(event(), 1), 'ack-3');
    competition = command(competition, { type: 'start-next', force: true });
    expect(competition.activeMatchId).toBe('preliminary:carp');
    expect(parseCompetitionCommand({ type: 'start-next', force: true })).toEqual({
      type: 'start-next',
      force: true,
    });
    expect(parseCompetitionCommand({ type: 'finalize' })).toEqual({ type: 'finalize' });
    expectCode(
      () => parseCompetitionCommand({ type: 'start-next', force: 'yes' }),
      'INVALID_COMMAND',
    );
  });

  it('keeps acknowledgement in the public projection and restores it after normalization', () => {
    let competition = playGroup(createCompetition(event(), 1), 'ack-4');
    let state = createOnlineGame(competition);
    state = acknowledgeOnlineMatchResult(state, 'jacky', 'preliminary:bear', 600);
    const projected = projectCompetition(state);
    expect(projected.matches['preliminary:bear'].resultAck).toEqual({ jacky: 600 });
    const restored = normalizeCompetition(JSON.parse(JSON.stringify(projected)))!;
    expect(resultAckCount(restored.matches['preliminary:bear'])).toBe(1);
    // Repeat acknowledgement through the online aggregate is a no-op.
    const again = acknowledgeOnlineMatchResult(state, 'jacky', 'preliminary:bear', 601);
    expect(again.competition.version).toBe(state.competition.version);
    competition = ackBoth(restored);
    expect(resultAckCount(pendingResultMatch(competition)!)).toBe(2);
  });

  it('reads legacy completed matches without acknowledgement fields', () => {
    let competition = playGroup(createCompetition(event(), 1), 'ack-5');
    const legacy = JSON.parse(JSON.stringify(competition)) as Competition;
    delete legacy.matches['preliminary:bear'].resultAck;
    const restored = normalizeCompetition(legacy)!;
    expect(pendingResultMatch(restored)?.id).toBe('preliminary:bear');
    // Players can still acknowledge, or the host can force-advance.
    const advanced = command(restored, { type: 'start-next', force: true });
    expect(advanced.activeMatchId).toBe('preliminary:carp');

    // Legacy data that already flipped to TIEBREAK is not held back.
    const legacyTiebreak = JSON.parse(JSON.stringify(competition)) as Competition;
    for (const group of ['carp', 'plum', 'bubble_tea'] as const) {
      legacyTiebreak.matches[`preliminary:${group}`] = {
        ...legacyTiebreak.matches['preliminary:bear'],
        id: `preliminary:${group}`,
        groupId: group,
        sequence: legacyTiebreak.matches['preliminary:bear'].sequence + 1,
      };
    }
    legacyTiebreak.status = 'TIEBREAK';
    delete legacyTiebreak.matches['preliminary:bear'].resultAck;
    expect(pendingResultMatch(normalizeCompetition(legacyTiebreak)!)).toBeNull();
  });

  it('resets acknowledgement when a completed result is corrected', () => {
    let competition = playGroup(createCompetition(event(), 1), 'ack-6');
    competition = ackBoth(competition);
    competition = command(competition, {
      type: 'correct-round',
      matchId: 'preliminary:bear',
      roundNumber: 1,
      cards: [
        [card('Q', 'spades'), card('2', 'hearts')],
        [card('A', 'clubs'), card('3', 'diamonds')],
      ],
      reason: '誤植',
    });
    const pending = pendingResultMatch(competition)!;
    expect(pending.totals).toEqual([22, 0]);
    expect(resultAckCount(pending)).toBe(0);
    expectCode(() => command(competition, { type: 'start-next' }), 'RESULT_ACK_REQUIRED');
  });
});

describe('preliminaries finish before any tiebreak', () => {
  it('never enters or offers tiebreak while 1-3 groups are complete, even with tied scores', () => {
    let competition = createCompetition(event(), 1);
    for (let index = 0; index < 3; index += 1) {
      competition = playGroup(competition, `early-${index}`);
      // Winners are tied on 24 and losers on 0, but preliminaries continue.
      expect(competition.status).toBe('PRELIMINARY');
      expect(isPreliminaryComplete(competition)).toBe(false);
      expect(rankings(competition).every((entry) => !entry.tied && !entry.requiresTiebreak)).toBe(
        true,
      );
      expectCode(
        () => command(competition, { type: 'start-group-tiebreak', score: 24 }),
        'INVALID_STATE',
      );
      expectCode(
        () =>
          command(competition, {
            type: 'confirm-ranking',
            order: ['jacky', 'berlin', 'jimmy', 'yoro', 'brian', 'wei', 'jasmine', 'r2'],
          }),
        'INVALID_STATE',
      );
      competition = ackBoth(competition);
    }
    // The fourth group can still start normally.
    competition = command(competition, { type: 'start-next' });
    expect(competition.activeMatchId).toBe('preliminary:bubble_tea');
    expect(competition.status).toBe('PRELIMINARY');
  });

  it('holds group four on the result, then forms the full tied groups after advancing', () => {
    let competition = createCompetition(event(), 1);
    for (let index = 0; index < 4; index += 1) {
      competition = playGroup(competition, `full-${index}`);
      if (index < 3) competition = ackBoth(competition);
    }
    expect(isPreliminaryComplete(competition)).toBe(true);
    // Still on the group-four result presentation, not yet in tiebreak.
    expect(competition.status).toBe('PRELIMINARY');
    expect(pendingResultMatch(competition)?.id).toBe('preliminary:bubble_tea');
    expectCode(
      () => command(competition, { type: 'start-group-tiebreak', score: 24 }),
      'INVALID_STATE',
    );

    competition = ackBoth(competition);
    competition = command(competition, { type: 'start-next' });
    expect(competition.status).toBe('TIEBREAK');
    expect(rankings(competition).filter((entry) => entry.tied)).toHaveLength(8);

    // The 24-point group has four tied players and starts as one group.
    competition = command(competition, { type: 'start-group-tiebreak', score: 24 });
    const tiebreak = competition.groupTiebreaks![competition.activeTiebreakId!];
    expect(tiebreak.players).toEqual(['jacky', 'berlin', 'jimmy', 'yoro']);
  });

  it('gates horse finalize on acknowledgement with a force override', () => {
    let competition = createCompetition(event(), 1);
    for (let index = 0; index < 4; index += 1) {
      competition = playGroup(competition, `horse-${index}`);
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
    competition = command(competition, { type: 'horse-draw', rank: 1 });
    competition = command(competition, {
      type: 'submit-round',
      matchId: 'horse',
      roundNumber: 1,
      cards: winningCards,
      requestId: 'horse-final',
    });
    expect(pendingResultMatch(competition)?.id).toBe('horse');
    expectCode(() => command(competition, { type: 'finalize' }), 'RESULT_ACK_REQUIRED');
    competition = ackBoth(competition);
    competition = command(competition, { type: 'finalize' });
    expect(competition.status).toBe('FINALIZED');
  });
});
