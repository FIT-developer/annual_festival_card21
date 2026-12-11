import { describe, expect, it } from 'vitest';
import {
  acknowledgeMatchResult,
  applyCompetitionCommand,
  canConfirmRanking,
  createCompetition,
  pendingResultMatch,
  resolvedRankingOrder,
  type Card,
  type Competition,
} from '../shared/competition';
import {
  applyHostCommand,
  confirmChoice,
  createOnlineGame,
  dealRound,
  getOwnHand,
  normalizeOnlineGame,
  projectCompetition,
} from '../shared/online-game';
import type { EventSnapshot, GroupId, ParticipantId, Session } from '../shared/domain';
import { groupTiebreakFixture } from './e2e/group-tiebreak-fixtures';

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
  id: 'group-tiebreak-test',
  title: '同分加賽',
  phase: 'REVEALED',
  round: 1,
  checkedIn: {},
  draw: { id: 'group-tiebreak-test', assignments, startedAt: 1, revealAt: 1 },
  updatedAt: 1,
});

const card = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
const session = (id: ParticipantId): Session => ({ role: 'participant', participantId: id, displayName: id });

const winningCards = [
  [card('K', 'spades'), card('2', 'hearts')],
  [card('A', 'clubs'), card('3', 'diamonds')],
] as const;

const zeroCards = [
  [card('A', 'clubs'), card('2', 'hearts')],
  [card('A', 'diamonds'), card('3', 'spades')],
] as const;

function preliminaries(): Competition {
  let competition = createCompetition(event(), 1);
  for (let index = 0; index < 4; index += 1) {
    competition = applyCompetitionCommand(competition, { type: 'start-next' }, index + 2);
    competition = applyCompetitionCommand(
      competition,
      {
        type: 'submit-round',
        matchId: competition.activeMatchId!,
        roundNumber: 1,
        cards: winningCards,
        requestId: `pre-${index}`,
      },
      index + 3,
    );
    const pending = pendingResultMatch(competition)!;
    for (const playerId of pending.players)
      competition = acknowledgeMatchResult(competition, playerId, pending.id, index + 4);
  }
  // Host advances past group four into the tiebreak stage.
  competition = applyCompetitionCommand(competition, { type: 'start-next' }, 20);
  return competition;
}

describe('simultaneous group tiebreak engine', () => {
  it('creates only the complete tied group and keeps private cards out of the public projection', () => {
    let competition = preliminaries();
    competition = applyCompetitionCommand(
      competition,
      { type: 'start-group-tiebreak', score: 24 },
      10,
    );
    expect(competition.activeTiebreakId).toBe('tiebreak-group:24');
    expect(competition.groupTiebreaks?.['tiebreak-group:24']).toMatchObject({
      players: ['jacky', 'berlin', 'jimmy', 'yoro'],
      buckets: [['jacky', 'berlin', 'jimmy', 'yoro']],
      status: 'ACTIVE',
      nextRound: 1,
    });
    expect(() =>
      applyCompetitionCommand(competition, { type: 'start-group-tiebreak', score: 0 }, 11),
    ).toThrow();

    let online = createOnlineGame(competition);
    const groupId = competition.activeTiebreakId!;
    online.decks[groupId].cards = [
      card('K', 'spades'), card('Q', 'hearts'), card('J', 'diamonds'), card('10', 'clubs'),
      card('A', 'clubs'), card('2', 'diamonds'), card('3', 'clubs'), card('4', 'hearts'),
    ];
    online = dealRound(online, { matchId: groupId, roundNumber: 1, requestId: 'group-deal-1' }, 100);
    expect(online.competition.onlineRound).toMatchObject({
      matchId: groupId,
      players: ['jacky', 'berlin', 'jimmy', 'yoro'],
      phase: 'SELECTING',
      deckRemaining: 0,
      dealtAt: 500,
      dealEndsAt: 4100,
    });
    expect(getOwnHand(online, session('jimmy'))).toMatchObject({
      visibleAt: [1400, 3200],
      dealEndsAt: 4100,
    });
    const projected = projectCompetition(online);
    expect(projected.groupTiebreaks?.[groupId].rounds).toEqual({});
    expect(JSON.stringify(projected)).not.toContain('hands');
  });

  it('reveals all hands only after the last participant, partitions point then suit, and resolves order', () => {
    let competition = preliminaries();
    competition = applyCompetitionCommand(competition, { type: 'start-group-tiebreak', score: 24 }, 10);
    let online = createOnlineGame(competition);
    const groupId = competition.activeTiebreakId!;
    online.decks[groupId].cards = [
      card('K', 'spades'), card('Q', 'hearts'), card('J', 'diamonds'), card('10', 'clubs'),
      card('A', 'clubs'), card('2', 'diamonds'), card('3', 'clubs'), card('4', 'hearts'),
    ];
    online = dealRound(online, { matchId: groupId, roundNumber: 1, requestId: 'group-deal-1' }, 100);
    online = confirmChoice(online, 'jacky', `${groupId}:1`, 0, 5000);
    expect(online.competition.groupTiebreaks?.[groupId].rounds).toEqual({});
    online = confirmChoice(online, 'berlin', `${groupId}:1`, 0, 5001);
    expect(online.competition.groupTiebreaks?.[groupId].rounds).toEqual({});
    online = confirmChoice(online, 'jimmy', `${groupId}:1`, 0, 5002);
    online = confirmChoice(online, 'yoro', `${groupId}:1`, 0, 5003);
    const group = online.competition.groupTiebreaks?.[groupId]!;
    expect(group.status).toBe('COMPLETED');
    expect(online.competition.activeTiebreakId).toBeNull();
    expect(group.buckets).toEqual([['jacky'], ['berlin'], ['jimmy'], ['yoro']]);
    expect(group.rounds['1'].cards).toHaveProperty('jacky');
    expect(online.competition.onlineRound?.phase).toBe('REVEALED');
    expect(resolvedRankingOrder(online.competition).slice(0, 4)).toEqual(['jacky', 'berlin', 'jimmy', 'yoro']);
    expect(canConfirmRanking(online.competition)).toBe(false);
    const restored = normalizeOnlineGame(JSON.parse(JSON.stringify(online)))!;
    expect(confirmChoice(restored, 'yoro', `${groupId}:1`, 0, 6000)).toEqual(restored);
  });

  it('replays only the remaining tied subset and preserves fixed buckets after RTDB normalization', () => {
    let competition = preliminaries();
    competition = applyCompetitionCommand(competition, { type: 'start-group-tiebreak', score: 24 }, 10);
    let online = createOnlineGame(competition);
    const groupId = competition.activeTiebreakId!;
    online.decks[groupId].cards = [
      card('K', 'spades'), card('Q', 'clubs'), card('J', 'diamonds'), card('J', 'clubs'),
      card('2', 'hearts'), card('3', 'hearts'), card('4', 'hearts'), card('5', 'hearts'),
    ];
    online = dealRound(online, { matchId: groupId, roundNumber: 1, requestId: 'subset-r1' }, 100);
    for (const id of ['jacky', 'berlin', 'jimmy', 'yoro'] as ParticipantId[])
      online = confirmChoice(online, id, `${groupId}:1`, 0, 5000);
    expect(online.competition.groupTiebreaks?.[groupId].buckets).toEqual([
      ['jacky'],
      ['berlin'],
      ['jimmy', 'yoro'],
    ]);

    online.decks[groupId].cards = [
      card('K', 'hearts'), card('A', 'clubs'), card('6', 'spades'), card('7', 'diamonds'),
    ];
    online = dealRound(online, { matchId: groupId, roundNumber: 2, requestId: 'subset-r2' }, 6000);
    online = confirmChoice(online, 'jimmy', `${groupId}:2`, 0, 9000);
    const restored = normalizeOnlineGame(JSON.parse(JSON.stringify(online)))!;
    online = confirmChoice(restored, 'yoro', `${groupId}:2`, 0, 9001);
    const group = online.competition.groupTiebreaks?.[groupId]!;
    expect(group.status).toBe('COMPLETED');
    expect(group.buckets).toEqual([['jacky'], ['berlin'], ['jimmy'], ['yoro']]);
    expect(group.rounds['2'].players).toEqual(['jimmy', 'yoro']);
    expect(group.rounds['2'].buckets).toEqual([['jimmy'], ['yoro']]);
    expect(confirmChoice(online, 'yoro', `${groupId}:2`, 0, 10000)).toEqual(online);
  });

  it('requires group-sized reshuffles and preserves group history', () => {
    const fixture = groupTiebreakFixture('group-reshuffle-test', 3, 1);
    let online = applyHostCommand(
      fixture.online,
      { type: 'start-group-tiebreak', score: 24 },
      10,
      () => new Uint8Array([0]),
    );
    const groupId = online.competition.activeTiebreakId!;
    const firstPlayers = online.competition.groupTiebreaks?.[groupId]?.players!;
    online.decks[groupId].cards = [
      card('A', 'clubs'), card('A', 'diamonds'), card('A', 'hearts'),
      card('2', 'spades'), card('3', 'spades'), card('4', 'spades'),
    ];
    online = dealRound(online, { matchId: groupId, roundNumber: 1, requestId: 'shuffle-r1' }, 100);
    for (const id of firstPlayers)
      online = confirmChoice(online, id, `${groupId}:1`, 0, 5000);
    expect(online.competition.groupTiebreaks?.[groupId]?.status).toBe('ACTIVE');
    expect(online.competition.groupTiebreaks?.[groupId]?.buckets).toEqual([firstPlayers]);

    online.decks[groupId].cards = [
      card('2', 'clubs'), card('2', 'diamonds'), card('2', 'hearts'),
      card('5', 'spades'), card('6', 'spades'), card('7', 'spades'),
    ];
    expect(() => applyHostCommand(online, { type: 'reshuffle', matchId: groupId }, 6000)).toThrow(
      /剩餘四張以上/,
    );
    online = dealRound(online, { matchId: groupId, roundNumber: 2, requestId: 'shuffle-r2' }, 6001);
    expect(() => applyHostCommand(online, { type: 'reshuffle', matchId: groupId }, 6002)).toThrow(
      /尚未完成/,
    );
    for (const id of firstPlayers)
      online = confirmChoice(online, id, `${groupId}:2`, 0, 10000);

    const beforeShuffle = online.competition;
    online.decks[groupId].cards = [
      card('8', 'clubs'), card('8', 'diamonds'), card('8', 'hearts'),
      card('9', 'spades'), card('10', 'spades'),
    ];
    const shuffled = applyHostCommand(
      online,
      { type: 'reshuffle', matchId: groupId },
      11000,
      () => new Uint8Array([0]),
    );
    const group = shuffled.competition.groupTiebreaks?.[groupId]!;
    expect(shuffled.decks[groupId].cards).toHaveLength(52);
    expect(group.shuffleNumber).toBe(1);
    expect(group.buckets).toEqual(beforeShuffle.groupTiebreaks?.[groupId]?.buckets);
    expect(group.nextRound).toBe(beforeShuffle.groupTiebreaks?.[groupId]?.nextRound);
    expect(Object.keys(group.rounds)).toEqual(['1', '2']);
    expect(Object.values(shuffled.competition.matches).map((match) => match.totals)).toEqual(
      Object.values(beforeShuffle.matches).map((match) => match.totals),
    );
  });
});
