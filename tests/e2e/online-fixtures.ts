import { expect, type Page } from '@playwright/test';
import {
  acknowledgeMatchResult,
  applyCompetitionCommand,
  createCompetition,
  pendingResultMatch,
  type Card,
  type Competition,
  rankingOrder,
} from '../../shared/competition';
import {
  PARTICIPANTS,
  type EventSnapshot,
  type GroupId,
  type ParticipantId,
  type Session,
} from '../../shared/domain';
import {
  confirmChoice,
  createOnlineGame,
  dealRound,
  projectCompetition,
  type OnlineGame,
} from '../../shared/online-game';

export const EVENT_KEY = 'festival:demo:event:v1';
export const SESSION_KEY = 'festival:demo:session:v1';
export const competitionKey = (drawId: string) => `festival:demo:competition:${drawId}:v1`;
export const onlineKey = (drawId: string) => `festival:demo:online:${drawId}:v1`;

export const ASSIGNMENTS: Record<ParticipantId, GroupId> = {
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

export type DemoFixture = { event: EventSnapshot; competition: Competition; online: OnlineGame };

export function card(rank: Card['rank'], suit: Card['suit']): Card {
  return { rank, suit };
}

export function eventFixture(drawId: string, now = Date.now()): EventSnapshot {
  return {
    id: 'annual-festival',
    title: '決戰 21 點 × 黑馬逆襲',
    phase: 'REVEALED',
    round: 1,
    checkedIn: Object.fromEntries(
      PARTICIPANTS.map((participant) => [participant.id, { checkedInAt: now - 30_000 }]),
    ) as EventSnapshot['checkedIn'],
    draw: {
      id: drawId,
      assignments: { ...ASSIGNMENTS },
      startedAt: now - 20_000,
      revealAt: now - 6_000,
    },
    competitionId: drawId,
    updatedAt: now,
  };
}

/** Both players acknowledge the pending completed result, if any. */
export function ackPendingResult(competition: Competition, now: number): Competition {
  const pending = pendingResultMatch(competition);
  if (!pending) return competition;
  let next = competition;
  for (const playerId of pending.players)
    next = acknowledgeMatchResult(next, playerId, pending.id, now);
  return next;
}

export function startedFixture(drawId: string, now = Date.now()): DemoFixture {
  const event = eventFixture(drawId, now);
  const started = applyCompetitionCommand(
    createCompetition(event, now),
    { type: 'start-next' },
    now + 1,
  );
  const online = createOnlineGame(started);
  return { event, competition: projectCompetition(online), online };
}

const RANKS: Card['rank'][] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS: Card['suit'][] = ['clubs', 'diamonds', 'hearts', 'spades'];

/** Build a complete deck whose first cards are the requested A1/B1/A2/B2. */
export function deckWithPrefix(prefix: Card[]): Card[] {
  const keys = new Set(prefix.map((item) => `${item.rank}:${item.suit}`));
  const rest = SUITS.flatMap((suit) => RANKS.map((rank) => card(rank, suit))).filter(
    (item) => !keys.has(`${item.rank}:${item.suit}`),
  );
  return [...prefix.map((item) => ({ ...item })), ...rest];
}

/** Seed the first round to a revealed, still-active score and leave three cards. */
export function depletedScoredFixture(drawId: string, now = Date.now()): DemoFixture {
  const fixture = startedFixture(drawId, now);
  const matchId = fixture.online.competition.activeMatchId!;
  const match = fixture.online.competition.matches[matchId];
  fixture.online.decks[matchId].cards = deckWithPrefix([
    card('8', 'spades'),
    card('3', 'clubs'),
    card('2', 'hearts'),
    card('A', 'diamonds'),
  ]);
  let state = dealRound(
    fixture.online,
    { matchId, roundNumber: match.nextRound, requestId: `seed-${drawId}-round-1` },
    now - 2_500,
  );
  state = confirmChoice(state, 'jacky', `${matchId}:1`, 0, now - 100);
  state = confirmChoice(state, 'brian', `${matchId}:1`, 0, now - 50);

  // Keep the score/history but present a depleted, idle deck to the host.
  const remaining = deckWithPrefix([
    card('Q', 'clubs'),
    card('Q', 'diamonds'),
    card('Q', 'hearts'),
  ]).slice(0, 3);
  const used = SUITS.flatMap((suit) => RANKS.map((rank) => `${rank}:${suit}`)).filter(
    (key) => !remaining.some((item) => `${item.rank}:${item.suit}` === key),
  );
  state.decks[matchId].cards = remaining;
  state.competition.matches[matchId].usedCards = used;
  state.round = null;
  state.competition.onlineRound = null;
  return { event: fixture.event, competition: projectCompetition(state), online: state };
}

/** Four valid completed preliminaries with no ties, ready for the horse-owner stage. */
export function horseDrawFixture(drawId: string, now = Date.now()): DemoFixture {
  const event = eventFixture(drawId, now);
  let competition = createCompetition(event, now);
  const rounds = [
    [
      [
        [card('K', 'spades'), card('Q', 'spades')],
        [card('A', 'clubs'), card('2', 'clubs')],
      ],
    ],
    [
      [
        [card('A', 'spades'), card('2', 'hearts')],
        [card('3', 'diamonds'), card('4', 'hearts')],
      ],
      [
        [card('Q', 'clubs'), card('5', 'hearts')],
        [card('A', 'diamonds'), card('6', 'hearts')],
      ],
      [
        [card('K', 'spades'), card('7', 'hearts')],
        [card('A', 'clubs'), card('8', 'hearts')],
      ],
    ],
    [
      [
        [card('A', 'clubs'), card('2', 'hearts')],
        [card('4', 'diamonds'), card('5', 'hearts')],
      ],
      [
        [card('K', 'spades'), card('6', 'spades')],
        [card('2', 'clubs'), card('7', 'clubs')],
      ],
    ],
    [
      [
        [card('A', 'clubs'), card('2', 'hearts')],
        [card('2', 'diamonds'), card('3', 'hearts')],
      ],
      [
        [card('Q', 'spades'), card('4', 'diamonds')],
        [card('2', 'clubs'), card('5', 'diamonds')],
      ],
      [
        [card('Q', 'hearts'), card('6', 'spades')],
        [card('A', 'diamonds'), card('7', 'spades')],
      ],
    ],
  ] as const;
  for (const [index, matchRounds] of rounds.entries()) {
    competition = applyCompetitionCommand(
      competition,
      { type: 'start-next' },
      now + index * 10 + 1,
    );
    for (const [roundIndex, cards] of matchRounds.entries()) {
      competition = applyCompetitionCommand(
        competition,
        {
          type: 'submit-round',
          matchId: competition.activeMatchId!,
          roundNumber: competition.matches[competition.activeMatchId!].nextRound,
          cards,
          requestId: `seed-${drawId}-prelim-${index + 1}-${roundIndex + 1}`,
        },
        now + index * 10 + roundIndex + 2,
      );
    }
    competition = ackPendingResult(competition, now + index * 10 + 9);
  }
  competition = applyCompetitionCommand(competition, { type: 'start-next' }, now + 99);
  competition = applyCompetitionCommand(
    competition,
    { type: 'confirm-ranking', order: rankingOrder(competition) },
    now + 100,
  );
  const online = createOnlineGame(competition);
  return { event, competition: projectCompetition(online), online };
}

/**
 * Seed `completedGroups` preliminary groups won 24-0 by player 0. Earlier
 * groups are acknowledged and advanced past; the last completed group is
 * left on its result presentation awaiting both players' acknowledgement.
 */
export function pendingResultFixture(
  drawId: string,
  completedGroups: 1 | 2 | 3 | 4,
  now = Date.now(),
): DemoFixture {
  const event = eventFixture(drawId, now);
  let competition = createCompetition(event, now);
  for (let index = 0; index < completedGroups; index += 1) {
    competition = applyCompetitionCommand(competition, { type: 'start-next' }, now + index * 10);
    competition = applyCompetitionCommand(
      competition,
      {
        type: 'submit-round',
        matchId: competition.activeMatchId!,
        roundNumber: 1,
        cards: [
          [card('K', 'spades'), card('2', 'hearts')],
          [card('A', 'clubs'), card('3', 'diamonds')],
        ],
        requestId: `seed-${drawId}-pending-${index + 1}`,
      },
      now + index * 10 + 1,
    );
    if (index < completedGroups - 1)
      competition = ackPendingResult(competition, now + index * 10 + 2);
  }
  const online = createOnlineGame(competition);
  return { event, competition: projectCompetition(online), online };
}

export async function openFixture(
  page: Page,
  fixture: DemoFixture,
  session: Session = { role: 'host', displayName: '主持人' },
) {
  await page.addInitScript(
    ({ event, competition, online, eventKey, sessionKey, publicKey, privateKey, sessionValue }) => {
      if (!localStorage.getItem(eventKey)) localStorage.setItem(eventKey, JSON.stringify(event));
      if (!localStorage.getItem(publicKey))
        localStorage.setItem(publicKey, JSON.stringify(competition));
      if (!localStorage.getItem(privateKey))
        localStorage.setItem(privateKey, JSON.stringify(online));
      sessionStorage.setItem(sessionKey, JSON.stringify(sessionValue));
    },
    {
      event: fixture.event,
      competition: fixture.competition,
      online: fixture.online,
      sessionValue: session,
      eventKey: EVENT_KEY,
      sessionKey: SESSION_KEY,
      publicKey: competitionKey(fixture.event.draw!.id),
      privateKey: onlineKey(fixture.event.draw!.id),
    },
  );
  await page.goto('?demo=1');
  await expect(page.locator('.game-shell')).toBeVisible();
  await expect(page.locator('.connection-pill')).toContainText('示範模式');
  await expect(page.getByRole('button', { name: '決戰 21 點・積分與獎項' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.competition-panel')).toBeVisible();
}

export async function readCompetition(page: Page, drawId: string): Promise<Competition> {
  return page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) || 'null') as Competition,
    competitionKey(drawId),
  );
}

export async function readOnline(page: Page, drawId: string): Promise<OnlineGame> {
  return page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) || 'null') as OnlineGame,
    onlineKey(drawId),
  );
}

export async function waitForDealFinished(page: Page) {
  await expect(page.locator('[data-deal-step="B2"]')).toHaveClass(/done/, { timeout: 10_000 });
  await expect(page.locator('.oc-owner-hand .oc-card-face--hand')).toHaveCount(2, {
    timeout: 10_000,
  });
}

/** Two-step irreversible submit: first press arms, second press sends. */
export async function confirmCompleteHand(page: Page) {
  const button = page.locator('[data-complete-hand]');
  await expect(button).toBeEnabled();
  await button.click();
  await expect(button).toHaveAttribute('data-complete-armed', 'true');
  await button.click();
}

export async function confirmGroupComplete(page: Page) {
  const button = page.locator('[data-group-complete]');
  await expect(button).toBeEnabled();
  await button.click();
  await expect(button).toHaveAttribute('data-group-complete-armed', 'true');
  await button.click();
}

/** Host reveals 3rd, then 2nd, then 1st before awards can be confirmed. */
export async function revealTopThree(host: Page) {
  for (const step of [1, 2, 3]) {
    const button = host.locator(`[data-award-reveal-next="${step}"]`);
    await expect(button).toBeEnabled();
    await button.click();
    await expect(host.locator('[data-award-reveal-step]')).toHaveAttribute(
      'data-award-reveal-step',
      String(step),
    );
  }
}

export async function chooseAndComplete(page: Page, index: 0 | 1) {
  await waitForDealFinished(page);
  await page.locator(`[data-point-card="${index}"]`).click();
  await confirmCompleteHand(page);
  await expect(page.locator('.oc-success')).toBeVisible();
}

/** Click this player's own "知道結果了" button in the bottom confirm bar. */
export async function acknowledgeResult(page: Page) {
  const button = page.locator('[data-result-ack]');
  await expect(button).toBeVisible({ timeout: 10_000 });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(button).toBeDisabled();
}

export async function revealAndStartHorse(horse: Page, host: Page) {
  // The card auto-flips; the horse then confirms before the host can start.
  const confirm = horse.locator('button[data-horse-action="confirm"]');
  await expect(confirm).toBeVisible({ timeout: 10_000 });
  await confirm.click();
  await expect(host.locator('[data-horse-result]')).toBeVisible({ timeout: 10_000 });
  await expect(host.locator('[data-horse-start-battle]')).toBeEnabled();
  await host.locator('[data-horse-start-battle]').click();
  await expect(host.locator('[data-match-type="horse"]')).toBeVisible();
}
