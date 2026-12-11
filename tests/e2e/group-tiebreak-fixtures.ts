import {
  applyCompetitionCommand,
  createCompetition,
  rankingOrder,
  type Card,
  type Competition,
  type Suit,
} from '../../shared/competition';
import {
  applyHostCommand,
  createOnlineGame,
  projectCompetition,
  type OnlineGame,
} from '../../shared/online-game';
import { type GroupId, type ParticipantId } from '../../shared/domain';
import {
  ackPendingResult,
  card,
  deckWithPrefix,
  eventFixture,
  type DemoFixture,
} from './online-fixtures';

type PreliminaryGroupId = Exclude<GroupId, 'dark_horse'>;
const GROUPS: PreliminaryGroupId[] = ['bear', 'carp', 'plum', 'bubble_tea'];
const GROUP_PLAYERS: Record<PreliminaryGroupId, [ParticipantId, ParticipantId]> = {
  bear: ['jacky', 'brian'],
  carp: ['berlin', 'wei'],
  plum: ['jimmy', 'jasmine'],
  bubble_tea: ['yoro', 'r2'],
};
const SUITS: Suit[] = ['clubs', 'diamonds', 'hearts', 'spades'];
const RANKS: Card['rank'][] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUIT_VALUE: Record<'clubs' | 'diamonds' | 'hearts' | 'spades', number> = {
  clubs: 1,
  diamonds: 2,
  hearts: 3,
  spades: 4,
};

type Pair = [Card, Card];
type RoundCards = [Pair, Pair];
type ScorePlan = 0 | 1 | 2 | 3 | 5 | 20 | 21 | 22 | 24 | 29;

function cardKey(value: Card) {
  return `${String(value.rank)}:${String(value.suit)}`;
}

function scoreParts(score: ScorePlan): number[] {
  switch (score) {
    case 0:
      return [];
    case 21:
      return [20, 1];
    case 22:
      return [20, 2];
    case 29:
      return [5, 24];
    default:
      return [score];
  }
}

/**
 * Find four distinct physical cards for a point/suit comparison. Keeping
 * this generator here makes the fixtures legal reducer inputs instead of
 * mutating completed match totals after the fact.
 */
function makeRound(score: number, used: Set<string>): RoundCards {
  const candidate = [...Array(12).keys()]
    .map((index) => index + 1)
    .flatMap((difference) => [0.5, 1, 2].map((multiplier) => ({ difference, multiplier })))
    .find(({ difference, multiplier }) => Math.floor(difference * multiplier) === score);
  if (!candidate) throw new Error(`No legal card comparison for score ${score}`);

  for (const lowValue of [...Array(13 - candidate.difference).keys()].map((index) => index + 1)) {
    const highValue = lowValue + candidate.difference;
    const highRank = RANKS[highValue - 1];
    const lowRank = RANKS[lowValue - 1];
    for (const pointWinnerSuit of SUITS) {
      for (const pointLoserSuit of SUITS) {
        for (const suitWinnerSuit of SUITS) {
          for (const suitLoserSuit of SUITS) {
            const winnerSuitValue = SUIT_VALUE[suitWinnerSuit as keyof typeof SUIT_VALUE];
            const loserSuitValue = SUIT_VALUE[suitLoserSuit as keyof typeof SUIT_VALUE];
            if (candidate.multiplier === 2 && winnerSuitValue <= loserSuitValue) continue;
            if (candidate.multiplier === 1 && winnerSuitValue !== loserSuitValue) continue;
            if (candidate.multiplier === 0.5 && winnerSuitValue >= loserSuitValue) continue;

            for (const winnerSuitRank of RANKS) {
              for (const loserSuitRank of RANKS) {
                const cards: Pair[] = [
                  [card(highRank, pointWinnerSuit), card(winnerSuitRank, suitWinnerSuit)],
                  [card(lowRank, pointLoserSuit), card(loserSuitRank, suitLoserSuit)],
                ];
                const keys = cards.flat().map(cardKey);
                if (new Set(keys).size !== 4 || keys.some((key) => used.has(key))) continue;
                keys.forEach((key) => used.add(key));
                return cards as RoundCards;
              }
            }
          }
        }
      }
    }
  }
  throw new Error(`Could not find unused cards for score ${score}`);
}

function roundsForScore(score: ScorePlan, winnerIndex: 0 | 1, used: Set<string>): RoundCards[] {
  return scoreParts(score).map((part) => {
    const winnerFirst = makeRound(part, used);
    return winnerIndex === 0 ? winnerFirst : ([winnerFirst[1], winnerFirst[0]] as RoundCards);
  });
}

function submitMatch(
  competition: Competition,
  group: GroupId,
  winnerScore: ScorePlan,
  loserScore: ScorePlan,
  winnerIndex: 0 | 1,
  now: number,
): Competition {
  let next = applyCompetitionCommand(competition, { type: 'start-next' }, now);
  const used = new Set<string>();
  const rounds = [
    ...roundsForScore(loserScore, winnerIndex === 0 ? 1 : 0, used),
    ...roundsForScore(winnerScore, winnerIndex, used),
  ];
  const matchId = `preliminary:${group}`;
  for (const [index, cards] of rounds.entries()) {
    next = applyCompetitionCommand(
      next,
      {
        type: 'submit-round',
        matchId,
        roundNumber: index + 1,
        cards,
        requestId: `seed-${next.drawId}-${group}-${index + 1}`,
      },
      now + index + 1,
    );
  }
  return ackPendingResult(next, now + rounds.length + 1);
}

export interface PreliminaryScoreSpec {
  winnerScore: ScorePlan;
  loserScore: ScorePlan;
  winnerIndex?: 0 | 1;
}

/** Seed only completed, reducer-produced preliminaries; no ranking is signed. */
export function seededPreliminaryFixture(
  drawId: string,
  specs: Record<GroupId, PreliminaryScoreSpec>,
  now = Date.now(),
): DemoFixture {
  const event = eventFixture(drawId, now);
  let competition = createCompetition(event, now);
  for (const [index, group] of GROUPS.entries()) {
    const spec = specs[group];
    competition = submitMatch(
      competition,
      group,
      spec.winnerScore,
      spec.loserScore,
      spec.winnerIndex ?? 0,
      now + index * 100,
    );
  }
  // Host advances past group four into the tiebreak stage.
  competition = applyCompetitionCommand(competition, { type: 'start-next' }, now + 400);
  const online = createOnlineGame(competition);
  return { event, competition: projectCompetition(online), online };
}

const TIEBREAK_PLAYERS: ParticipantId[] = ['jacky', 'berlin', 'jimmy', 'yoro'];

export function groupTiebreakFixture(
  drawId: string,
  size: 2 | 3 | 4,
  now = Date.now(),
): DemoFixture {
  const selected = new Set(TIEBREAK_PLAYERS.slice(0, size));
  let nextNonTiedScore: ScorePlan = 21;
  const specs = Object.fromEntries(
    GROUPS.map((group, index) => {
      const [first] = GROUP_PLAYERS[group];
      const isSelected = selected.has(first);
      const winnerScore = isSelected ? 24 : nextNonTiedScore;
      if (!isSelected) nextNonTiedScore = (nextNonTiedScore + 1) as ScorePlan;
      return [
        group,
        {
          winnerScore,
          // Give every non-tied player a distinct legal score too; otherwise
          // the four losing seats would form a second unresolved group.
          loserScore: index as ScorePlan,
          winnerIndex: 0 as const,
        },
      ];
    }),
  ) as Record<GroupId, PreliminaryScoreSpec>;
  return seededPreliminaryFixture(drawId, specs, now);
}

export function selectedTiebreakPlayers(size: 2 | 3 | 4): ParticipantId[] {
  return TIEBREAK_PLAYERS.slice(0, size);
}

/** Cards are ordered A1…N1, then A2…N2 as required by the group deal. */
export function groupRoundPrefix(size: 2 | 3 | 4, roundNumber = 1): Card[] {
  let pairs: Pair[];
  if (size === 4 && roundNumber === 1) {
    pairs = [
      [card('K', 'spades'), card('2', 'hearts')],
      [card('Q', 'clubs'), card('3', 'hearts')],
      [card('J', 'diamonds'), card('4', 'hearts')],
      [card('J', 'clubs'), card('5', 'hearts')],
    ];
  } else if (size === 4 && roundNumber === 2) {
    pairs = [
      [card('K', 'hearts'), card('6', 'hearts')],
      [card('A', 'diamonds'), card('7', 'hearts')],
    ];
  } else {
    const ranks: Card['rank'][] = ['K', 'Q', 'J', '10'];
    pairs = ranks
      .slice(0, size)
      .map((rank, index) => [
        card(rank, SUITS[index]),
        card(String(index + 2) as Card['rank'], 'hearts'),
      ]);
  }
  return pairs.map((pair) => pair[0]).concat(pairs.map((pair) => pair[1]));
}

export function podiumFixture(drawId: string, now = Date.now()): DemoFixture {
  const seeded = seededPreliminaryFixture(
    drawId,
    {
      bear: { winnerScore: 24, loserScore: 0 },
      carp: { winnerScore: 22, loserScore: 1 },
      plum: { winnerScore: 29, loserScore: 2 },
      bubble_tea: { winnerScore: 21, loserScore: 3 },
      dark_horse: { winnerScore: 21, loserScore: 0 },
    },
    now,
  );
  let competition = seeded.competition;
  competition = applyCompetitionCommand(
    competition,
    { type: 'confirm-ranking', order: rankingOrder(competition) },
    now + 500,
  );
  competition = applyCompetitionCommand(competition, { type: 'horse-draw', rank: 8 }, now + 501);
  competition = applyCompetitionCommand(
    competition,
    {
      type: 'submit-round',
      matchId: 'horse',
      roundNumber: 1,
      cards: [
        [card('A', 'clubs'), card('2', 'diamonds')],
        [card('K', 'spades'), card('3', 'hearts')],
      ],
      requestId: `seed-${drawId}-horse`,
    },
    now + 502,
  );
  competition = ackPendingResult(competition, now + 503);
  competition = applyCompetitionCommand(competition, { type: 'finalize' }, now + 504);
  const online = createOnlineGame(competition);
  return { event: seeded.event, competition: projectCompetition(online), online };
}

export function replaceGroupDeck(
  state: OnlineGame,
  prefix: Card[],
  keepUsedCards = true,
): OnlineGame {
  const activeId = state.competition.activeTiebreakId;
  if (!activeId) throw new Error('Expected an active group tiebreak.');
  const group = state.competition.groupTiebreaks?.[activeId];
  if (!group) throw new Error(`Missing group ${activeId}`);
  const used = new Set(keepUsedCards ? group.usedCards : []);
  const cards = deckWithPrefix(prefix).filter((value) => !used.has(cardKey(value)));
  state.decks[activeId] = { cards, shuffleNumber: group.shuffleNumber };
  return state;
}

export function startGroupTiebreak(state: OnlineGame, score: number, now = Date.now()): OnlineGame {
  return applyHostCommand(state, { type: 'start-group-tiebreak', score }, now);
}
