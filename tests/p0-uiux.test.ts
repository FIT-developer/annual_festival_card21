import { describe, expect, it } from 'vitest';
import {
  acknowledgeMatchResult,
  applyCompetitionCommand,
  awardRevealStep,
  canCorrectMatch,
  createCompetition,
  isAwardRankRevealed,
  normalizeCompetition,
  pendingResultMatch,
  type Card,
  type Competition,
  type CompetitionCommand,
} from '../shared/competition';
import {
  applyHostCommand,
  confirmChoice,
  createOnlineGame,
  dealRound,
} from '../shared/online-game';
import type { EventSnapshot, GroupId, ParticipantId } from '../shared/domain';
import {
  bucketRankLabels,
  groupRankRangeLabel,
  rankOffsetForScore,
} from '../src/components/tiebreak-ranks';
import { resolveAppScreen, syncTimedOut, SYNC_TIMEOUT_MS } from '../src/components/sync-state';
import { isCompetitionFocusStatus } from '../src/components/focus-mode';
import { horseDrawFixture } from './e2e/online-fixtures';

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
    round: 1,
    checkedIn: {},
    draw: { id: 'draw-p0', assignments, startedAt: 1, revealAt: 1 },
    updatedAt: 1,
  };
}
const card = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
let clock = 100;
function command(competition: Competition, value: CompetitionCommand): Competition {
  clock += 1;
  if ((value.type === 'start-next' || value.type === 'finalize') && !value.force) {
    const pending = pendingResultMatch(competition);
    if (pending)
      for (const playerId of pending.players)
        competition = acknowledgeMatchResult(competition, playerId, pending.id, clock);
  }
  return applyCompetitionCommand(competition, value, clock);
}
function finalizedCompetition(): Competition {
  let competition = horseDrawFixture('draw-p0-final').competition;
  competition = command(competition, { type: 'horse-draw', rank: 8 });
  competition = command(competition, {
    type: 'submit-round',
    matchId: competition.activeMatchId!,
    roundNumber: 1,
    cards: [
      [card('A', 'clubs'), card('3', 'diamonds')],
      [card('K', 'spades'), card('2', 'hearts')],
    ],
    requestId: 'p0-horse',
  });
  return command(competition, { type: 'finalize' });
}

describe('P0 tiebreak global ranks', () => {
  it('offsets a non-first tied group (contesting 5-7 shows 5/6/7)', () => {
    const scores = [30, 28, 26, 24, 20, 20, 20, 10];
    expect(rankOffsetForScore(scores, 20)).toBe(4);
    expect(groupRankRangeLabel(4, 3)).toBe('本群爭第 5～7 名');
    expect(bucketRankLabels(4, [1, 1, 1])).toEqual(['第 5 名', '第 6 名', '第 7 名']);
    expect(bucketRankLabels(4, [1, 2])).toEqual(['第 5 名', '第 6～7 名']);
    expect(bucketRankLabels(0, [2, 1])).toEqual(['第 1～2 名', '第 3 名']);
  });
});

describe('P0 syncing screen state', () => {
  const session = { role: 'participant' as const, participantId: 'jacky' as const, displayName: 'Jacky' };
  it('never falls back to landing while signed in without an event', () => {
    expect(resolveAppScreen({ booting: true, session, event: null })).toBe('loading');
    expect(resolveAppScreen({ booting: false, session: null, event: null })).toBe('landing');
    expect(resolveAppScreen({ booting: false, session, event: null })).toBe('syncing');
    expect(resolveAppScreen({ booting: false, session, event: event() })).toBe('game');
  });
  it('times out after ten seconds', () => {
    expect(syncTimedOut(1_000, 1_000 + SYNC_TIMEOUT_MS - 1)).toBe(false);
    expect(syncTimedOut(1_000, 1_000 + SYNC_TIMEOUT_MS)).toBe(true);
  });
  it('award ceremony statuses use mobile focus mode', () => {
    expect(isCompetitionFocusStatus('FINALIZED')).toBe(true);
    expect(isCompetitionFocusStatus('AWARDS')).toBe(true);
    expect(isCompetitionFocusStatus('NOT_STARTED')).toBe(false);
  });
});

describe('P0 award ceremony reveal', () => {
  it('reveals 3rd, 2nd, 1st in order and gates awards confirmation', () => {
    let competition = finalizedCompetition();
    expect(competition.status).toBe('FINALIZED');
    expect(awardRevealStep(competition)).toBe(0);
    expect(isAwardRankRevealed(0, 4)).toBe(true);
    expect(isAwardRankRevealed(0, 3)).toBe(false);
    expect(() => command(competition, { type: 'awards' })).toThrow();
    expect(() => command(competition, { type: 'award-reveal', step: 2 })).toThrow();
    competition = command(competition, { type: 'award-reveal', step: 1 });
    expect(isAwardRankRevealed(awardRevealStep(competition), 3)).toBe(true);
    expect(isAwardRankRevealed(awardRevealStep(competition), 2)).toBe(false);
    competition = command(competition, { type: 'award-reveal', step: 2 });
    competition = command(competition, { type: 'award-reveal', step: 3 });
    competition = command(competition, { type: 'awards' });
    expect(competition.status).toBe('AWARDS');
    expect(competition.awardRevealStep).toBe(3);
    expect(competition.audit.filter((entry) => entry.type === 'award-reveal')).toHaveLength(3);
  });
  it('treats legacy finalized records without a step as fully revealed', () => {
    const competition = finalizedCompetition();
    const legacy = structuredClone(competition) as unknown as Record<string, unknown>;
    delete legacy.awardRevealStep;
    const restored = normalizeCompetition(legacy)!;
    expect(awardRevealStep(restored)).toBe(3);
    expect(command(restored, { type: 'awards' }).status).toBe('AWARDS');
  });
});

describe('P0 round correction safety', () => {
  it('only the latest match is correctable, and never after finalize', () => {
    let competition = createCompetition(event(), 1);
    competition = command(competition, { type: 'start-next' });
    const first = competition.activeMatchId!;
    expect(canCorrectMatch(competition, first)).toBe(false); // no rounds yet
    competition = command(competition, {
      type: 'submit-round',
      matchId: first,
      roundNumber: 1,
      cards: [
        [card('K', 'spades'), card('2', 'hearts')],
        [card('A', 'clubs'), card('3', 'diamonds')],
      ],
      requestId: 'p0-correct-1',
    });
    expect(canCorrectMatch(competition, first)).toBe(true);
    competition = command(competition, { type: 'start-next' });
    expect(canCorrectMatch(competition, first)).toBe(false);
    expect(canCorrectMatch(finalizedCompetition(), 'horse')).toBe(false);
  });

  it('online host correction may swap dealt point/suit roles but not invent cards', () => {
    let state = createOnlineGame(createCompetition(event(), 1));
    state = applyHostCommand(state, { type: 'start-next' }, 2, () => new Uint8Array([0]));
    const matchId = state.competition.activeMatchId!;
    // Deterministic deck: force known hands A1/B1/A2/B2 via deck order.
    const prefix = [card('K', 'spades'), card('A', 'clubs'), card('2', 'hearts'), card('3', 'diamonds')];
    const used = new Set(prefix.map((item) => `${item.rank}:${item.suit}`));
    const rest = (['clubs', 'diamonds', 'hearts', 'spades'] as const)
      .flatMap((suit) =>
        (['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'] as const).map((rank) =>
          card(rank, suit),
        ),
      )
      .filter((item) => !used.has(`${item.rank}:${item.suit}`));
    state.decks[matchId].cards = [...prefix, ...rest];
    state = dealRound(state, { matchId, roundNumber: 1, requestId: 'p0-deal' }, 3_000);
    state = confirmChoice(state, 'jacky', `${matchId}:1`, 0, 6_000);
    state = confirmChoice(state, 'brian', `${matchId}:1`, 0, 6_100);
    expect(state.competition.matches[matchId].status).toBe('COMPLETED');
    // Both acknowledge, then the host corrects: ack must clear.
    let competition = state.competition;
    for (const playerId of ['jacky', 'brian'] as const)
      competition = acknowledgeMatchResult(competition, playerId, matchId, 6_200);
    state = { ...state, competition };
    const round = state.competition.matches[matchId].rounds['1'];
    const swapped = [
      [round.cards[0][1], round.cards[0][0]],
      [round.cards[1][0], round.cards[1][1]],
    ] as [[Card, Card], [Card, Card]];
    const corrected = applyHostCommand(
      state,
      { type: 'correct-round', matchId, roundNumber: 1, cards: swapped, reason: '用途顛倒' },
      7_000,
    );
    expect(corrected.competition.matches[matchId].rounds['1'].cards[0][0]).toMatchObject({ rank: round.cards[0][1].rank, suit: round.cards[0][1].suit, use: 'point' });
    expect(corrected.competition.matches[matchId].resultAck ?? {}).toEqual({});
    expect(corrected.round?.choices.jacky).toBe(1);
    // Inventing a card that was never dealt stays forbidden.
    expect(() =>
      applyHostCommand(
        state,
        {
          type: 'correct-round',
          matchId,
          roundNumber: 1,
          cards: [
            [card('Q', 'spades'), round.cards[0][1]],
            [round.cards[1][0], round.cards[1][1]],
          ],
          reason: '換牌',
        },
        7_100,
      ),
    ).toThrow();
  });
});
