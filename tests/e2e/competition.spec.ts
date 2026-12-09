import { expect, test, type Page } from '@playwright/test';
import {
  applyCompetitionCommand,
  createCompetition,
  type Card,
  type CardPair,
  type Competition,
  type FourCards,
  type Match,
  type MatchRound,
  scoreCards,
  type Suit,
} from '../../shared/competition';
import { PARTICIPANTS, type EventSnapshot, type GroupId, type ParticipantId, type Session } from '../../shared/domain';

/**
 * Competition E2E tests deliberately use only the local demo client.  The
 * fixture is written to the same localStorage keys as DemoGameClient, but is
 * installed only when the keys are empty so a reload exercises persistence.
 */
const EVENT_KEY = 'festival:demo:event:v1';
const SESSION_KEY = 'festival:demo:session:v1';
const competitionKey = (drawId: string) => `festival:demo:competition:${drawId}:v1`;

const ASSIGNMENTS: Record<ParticipantId, GroupId> = {
  jacky: 'bear', brian: 'bear', berlin: 'carp', wei: 'carp', jimmy: 'plum',
  jasmine: 'plum', yoro: 'bubble_tea', r2: 'bubble_tea', winnie: 'dark_horse',
};
const EIGHT: ParticipantId[] = ['jacky', 'brian', 'berlin', 'wei', 'jimmy', 'jasmine', 'yoro', 'r2'];
const ALL_NINE: ParticipantId[] = [...EIGHT, 'winnie'];

type DemoFixture = { event: EventSnapshot; competition: Competition };

function card(rank: Card['rank'], suit: Suit, use?: 'point' | 'suit'): Card {
  return use ? { rank, suit, use } : { rank, suit };
}

function pair(pointRank: Card['rank'], pointSuit: Suit, suitRank: Card['rank'], suitSuit: Suit): CardPair {
  return [card(pointRank, pointSuit, 'point'), card(suitRank, suitSuit, 'suit')];
}

function eventFixture(drawId: string, now = Date.now()): EventSnapshot {
  return {
    id: 'annual-festival',
    title: '決戰 21 點 × 黑馬逆襲',
    phase: 'REVEALED',
    round: 1,
    checkedIn: Object.fromEntries(PARTICIPANTS.map((participant) => [participant.id, { checkedInAt: now - 30_000 }])) as EventSnapshot['checkedIn'],
    draw: { id: drawId, assignments: { ...ASSIGNMENTS }, startedAt: now - 20_000, revealAt: now - 6_000 },
    competitionId: drawId,
    updatedAt: now,
  };
}

function startCompetition(event: EventSnapshot, now = Date.now()): Competition {
  return applyCompetitionCommand(createCompetition(event, now), { type: 'start-next' }, now);
}

function submit(competition: Competition, cards: FourCards, requestId: string, now = Date.now()): Competition {
  if (!competition.activeMatchId) throw new Error('fixture requires an active match');
  return applyCompetitionCommand(competition, {
    type: 'submit-round', matchId: competition.activeMatchId, roundNumber: competition.matches[competition.activeMatchId].nextRound,
    cards, requestId,
  }, now);
}

/** Active bear match with two saved rounds totaling 20, ready to cross 21. */
function twentyPointFixture(drawId: string): DemoFixture {
  const now = Date.now();
  const event = eventFixture(drawId, now);
  let competition = startCompetition(event, now);
  competition = submit(competition, [
    pair('K', 'spades', '4', 'clubs'), pair('3', 'hearts', '5', 'clubs'),
  ], 'e2e-prep-1', now + 1);
  competition = submit(competition, [
    pair('Q', 'diamonds', '6', 'hearts'), pair('2', 'clubs', '7', 'hearts'),
  ], 'e2e-prep-2', now + 2);
  return { event, competition };
}

function activeRoundFixture(drawId: string, saved = true): DemoFixture {
  const now = Date.now();
  const event = eventFixture(drawId, now);
  let competition = startCompetition(event, now);
  if (saved) {
    competition = submit(competition, [
      pair('8', 'spades', '9', 'clubs'), pair('5', 'hearts', '6', 'clubs'),
    ], 'e2e-correction-seed', now + 1);
  }
  return { event, competition };
}

function blankMatch(id: string, type: Match['type'], players: [ParticipantId, ParticipantId], groupId?: GroupId, totals: [number, number] = [24, 0], sequence = 1): Match {
  const cards: [CardPair, CardPair] = [pair('K', 'spades', '8', 'spades'), pair('A', 'clubs', '7', 'clubs')];
  const scored = scoreCards(cards);
  const round: MatchRound = {
    id: '1', roundNumber: 1, cards, pointValues: scored.pointValues, points: scored.points, suitValues: scored.suitValues,
    pointWinner: scored.pointWinner, pointDifference: scored.pointDifference, basePoints: scored.basePoints, multiplier: scored.multiplier,
    scores: scored.roundScores, roundScores: scored.roundScores, totals, shuffleNumber: 0, submittedAt: Date.now(),
  };
  return {
    id, sequence, type, ...(groupId ? { groupId } : {}), players, status: 'COMPLETED', currentRound: 1, nextRound: 2,
    rounds: { '1': round }, totals, scores: [...totals] as [number, number], winner: players[0], loser: players[1],
    usedCards: cards.flat().map((item) => `${item.rank}:${item.suit}`), shuffleNumber: 0,
    shuffleEvents: [{ type: 'shuffle', at: Date.now(), number: 0, reason: 'match-start', usedBefore: 0 }], requestLog: {}, completedAt: Date.now(),
  };
}

/** A compact, valid completed-preliminary fixture used to reach ranking UI. */
function rankingFixture(drawId: string, status: Competition['status'] = 'TIEBREAK'): DemoFixture {
  const now = Date.now();
  const event = eventFixture(drawId, now);
  const competition = createCompetition(event, now);
  competition.status = status;
  competition.version = 4;
  competition.matches = {
    'preliminary:bear': blankMatch('preliminary:bear', 'preliminary', ['jacky', 'brian'], 'bear', [24, 0], 1),
    'preliminary:carp': blankMatch('preliminary:carp', 'preliminary', ['berlin', 'wei'], 'carp', [24, 0], 2),
    'preliminary:plum': blankMatch('preliminary:plum', 'preliminary', ['jimmy', 'jasmine'], 'plum', [24, 0], 3),
    'preliminary:bubble_tea': blankMatch('preliminary:bubble_tea', 'preliminary', ['yoro', 'r2'], 'bubble_tea', [24, 0], 4),
  };
  competition.ranking = ['jacky', 'berlin', 'jimmy', 'yoro', 'brian', 'wei', 'jasmine', 'r2'];
  competition.activeMatchId = null;
  if (status === 'HORSE_DRAW') competition.ranking = ['jacky', 'berlin', 'jimmy', 'yoro', 'brian', 'wei', 'jasmine', 'r2'];
  if (status === 'AWARDS') {
    competition.finalRanking = [...ALL_NINE];
    competition.awards = [
      { rank: 1, name: '森福德的祕寶', amount: null, description: '神秘獎項', participantId: 'jacky' },
      { rank: 2, name: 'BB 幫你刷', amount: null, description: '金額未揭曉', participantId: 'brian' },
      { rank: 3, name: '現金獎', amount: 10_000, description: 'NT$10,000', participantId: 'berlin' },
      { rank: 4, name: '現金獎', amount: 8_800, description: 'NT$8,800', participantId: 'wei' },
      { rank: 5, name: '現金獎', amount: 8_600, description: 'NT$8,600', participantId: 'jimmy' },
      { rank: 6, name: '現金獎', amount: 8_000, description: 'NT$8,000', participantId: 'jasmine' },
      { rank: 7, name: '現金獎', amount: 6_800, description: 'NT$6,800', participantId: 'yoro' },
      { rank: 8, name: '現金獎', amount: 6_600, description: 'NT$6,600', participantId: 'r2' },
      { rank: 9, name: '現金獎', amount: 6_000, description: 'NT$6,000', participantId: 'winnie' },
    ];
  }
  return { event, competition };
}

function horseBattleFixture(drawId: string): DemoFixture {
  const fixture = rankingFixture(drawId, 'HORSE_DRAW');
  fixture.competition = applyCompetitionCommand(fixture.competition, { type: 'horse-draw', rank: 3 }, Date.now());
  return fixture;
}

/** Engine-built preliminaries with one legitimate two-player tie. */
function engineTieFixture(drawId: string): DemoFixture {
  const now = Date.now();
  const event = eventFixture(drawId, now);
  let competition = createCompetition(event, now);
  const rounds: FourCards[][] = [
    [
      [pair('A', 'clubs', '2', 'clubs'), pair('3', 'diamonds', '4', 'spades')],
      [pair('K', 'spades', 'Q', 'spades'), pair('A', 'hearts', '3', 'clubs')],
    ],
    [
      [pair('A', 'clubs', '2', 'clubs'), pair('5', 'hearts', '6', 'spades')],
      [pair('K', 'diamonds', 'Q', 'diamonds'), pair('A', 'hearts', '3', 'clubs')],
    ],
    [
      [pair('A', 'clubs', '2', 'clubs'), pair('7', 'hearts', '8', 'spades')],
      [pair('K', 'spades', 'Q', 'spades'), pair('2', 'diamonds', '3', 'clubs')],
    ],
    [
      [pair('A', 'clubs', '2', 'clubs'), pair('9', 'hearts', 'K', 'spades')],
      [pair('K', 'diamonds', 'Q', 'spades'), pair('3', 'clubs', '4', 'clubs')],
      [pair('4', 'hearts', '5', 'clubs'), pair('3', 'spades', '6', 'clubs')],
    ],
  ];
  for (const [matchIndex, matchRounds] of rounds.entries()) {
    competition = applyCompetitionCommand(competition, { type: 'start-next' }, now + matchIndex * 10 + 1);
    for (const [roundIndex, cards] of matchRounds.entries()) competition = submit(competition, cards, `e2e-ranking-${matchIndex + 1}-${roundIndex + 1}`, now + matchIndex * 10 + roundIndex + 2);
  }
  return { event, competition };
}

async function openFixture(page: Page, fixture: DemoFixture, session: Session = { role: 'host', displayName: '主持人' }) {
  await page.addInitScript(({ event, competition, session, eventKey, sessionKey, storedCompetitionKey }) => {
    if (!localStorage.getItem(eventKey)) localStorage.setItem(eventKey, JSON.stringify(event));
    if (!localStorage.getItem(storedCompetitionKey)) localStorage.setItem(storedCompetitionKey, JSON.stringify(competition));
    sessionStorage.setItem(sessionKey, JSON.stringify(session));
  }, { event: fixture.event, competition: fixture.competition, session, eventKey: EVENT_KEY, sessionKey: SESSION_KEY, storedCompetitionKey: competitionKey(fixture.event.draw!.id) });
  await page.goto('?demo=1');
  await expect(page.locator('.game-shell')).toBeVisible();
  await expect(page.locator('.connection-pill')).toContainText('示範模式');
  await expect(page.getByRole('button', { name: '決戰 21 點・積分與獎項' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.competition-panel')).toBeVisible();
}

async function openRevealedWithoutCompetition(page: Page, event: EventSnapshot, session: Session = { role: 'host', displayName: '主持人' }) {
  await page.addInitScript(({ event, session, eventKey, sessionKey }) => {
    localStorage.removeItem(eventKey);
    for (const key of Object.keys(localStorage)) if (key.startsWith('festival:demo:competition:')) localStorage.removeItem(key);
    localStorage.setItem(eventKey, JSON.stringify(event));
    sessionStorage.setItem(sessionKey, JSON.stringify(session));
  }, { event, session, eventKey: EVENT_KEY, sessionKey: SESSION_KEY });
  await page.goto('?demo=1');
  await expect(page.locator('.game-shell')).toBeVisible();
  await expect(page.locator('.connection-pill')).toContainText('示範模式');
  await page.getByRole('button', { name: '決戰 21 點・積分與獎項' }).click();
  await expect(page.locator('.competition-panel')).toBeVisible();
}

async function readCompetition(page: Page, drawId: string): Promise<Competition> {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) || 'null') as Competition, competitionKey(drawId));
}

type CardDraft = { rank: Card['rank']; suit: Suit; role: 'point' | 'suit' };

async function fillCards(page: Page, cardsByPlayer: Partial<Record<ParticipantId, [CardDraft, CardDraft]>>) {
  for (const [participantId, cards] of Object.entries(cardsByPlayer) as [ParticipantId, [CardDraft, CardDraft]][]) {
    for (let index = 0; index < cards.length; index += 1) {
      const card = cards[index];
      await page.locator(`[data-card-rank="${participantId}"]`).nth(index).selectOption(String(card.rank));
      await page.locator(`[data-card-suit="${participantId}"]`).nth(index).selectOption(card.suit);
      await page.locator(`[data-card-role="${participantId}-${index + 1}-${card.role}"]`).click();
    }
  }
}

async function clickNextMatch(page: Page) {
  const byData = page.locator('[data-start-next], [data-start-next-match]').first();
  if (await byData.count()) return byData.click();
  const byText = page.getByRole('button', { name: /開始下一組|下一組初賽|開始下一場/ }).first();
  await expect(byText).toBeVisible({ timeout: 10_000 });
  return byText.click();
}

test.describe('v2.2 competition demo', () => {
  test('host enters cards, previews a score crossing 21, saves it, reloads, and starts the next match', async ({ page }) => {
    const fixture = twentyPointFixture('e2e-cross-21');
    await openFixture(page, fixture);

    await fillCards(page, {
      jacky: [{ rank: '3', suit: 'spades', role: 'point' }, { rank: '9', suit: 'spades', role: 'suit' }],
      brian: [{ rank: 'A', suit: 'clubs', role: 'point' }, { rank: '8', suit: 'clubs', role: 'suit' }],
    });
    await expect(page.locator('[data-round-preview]')).toContainText(/花色倍率.*×2/);
    await expect(page.locator('[data-round-preview]')).toContainText(/取得 4 分|\+4/);
    await expect(page.locator('[data-confirm-round]')).toBeEnabled();
    await page.locator('[data-confirm-round]').click();

    await expect.poll(async () => (await readCompetition(page, fixture.event.draw!.id)).matches['preliminary:bear'].status).toBe('COMPLETED');
    const saved = await readCompetition(page, fixture.event.draw!.id);
    expect(saved.matches['preliminary:bear'].totals[0]).toBeGreaterThanOrEqual(21);
    expect(Object.keys(saved.matches['preliminary:bear'].rounds)).toHaveLength(3);

    await page.reload();
    await expect(page.locator('[data-round-number="3"]')).toBeVisible();
    await expect(page.locator('.competition-complete-note')).toContainText(/等待下一組|已鎖定/);
    await clickNextMatch(page);
    await expect(page.locator('.competition-panel')).toContainText('鯉魚組');
  });

  test('duplicate physical cards are rejected and a depleted deck exposes explicit reshuffle', async ({ page }) => {
    const fixture = activeRoundFixture('e2e-duplicate-deck', false);
    fixture.competition.matches[fixture.competition.activeMatchId!].usedCards = Array.from({ length: 49 }, (_, index) => `used-${index}`);
    await openFixture(page, fixture);

    await fillCards(page, {
      jacky: [{ rank: '7', suit: 'spades', role: 'point' }, { rank: '8', suit: 'hearts', role: 'suit' }],
      brian: [{ rank: '7', suit: 'spades', role: 'point' }, { rank: '9', suit: 'clubs', role: 'suit' }],
    });
    await expect(page.locator('[data-round-preview]')).toContainText(/不能|重複|不同實體牌/);
    await expect(page.locator('[data-confirm-round]')).toBeDisabled();
    await expect(page.locator('.competition-deck-card')).toContainText(/3|不足四張/);
    await expect(page.locator('[data-reshuffle-deck]')).toBeVisible();
  });

  test('correction requires a reason and leaves an audit record', async ({ page }) => {
    const fixture = activeRoundFixture('e2e-correction');
    await openFixture(page, fixture);
    await page.locator('[data-correct-round="1"]').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('[data-card-rank]')).toHaveCount(4);
    await expect(page.getByText(/留下稽核紀錄/)).toBeVisible();
    await dialog.locator('[data-card-rank="jacky"]').nth(0).selectOption('K');
    await dialog.locator('[data-card-suit="jacky"]').nth(0).selectOption('spades');
    await dialog.locator('[data-card-rank="jacky"]').nth(1).selectOption('10');
    await dialog.locator('[data-card-suit="jacky"]').nth(1).selectOption('spades');
    await dialog.locator('[data-card-rank="brian"]').nth(0).selectOption('A');
    await dialog.locator('[data-card-suit="brian"]').nth(0).selectOption('clubs');
    await dialog.locator('[data-card-rank="brian"]').nth(1).selectOption('2');
    await dialog.locator('[data-card-suit="brian"]').nth(1).selectOption('clubs');
    await page.locator('#competition-correction-reason').fill('第一位點數牌由 8 更正為 K，花色牌由梅花 9 更正為黑桃 10');
    await page.locator('[data-confirm-correction]').click();

    await expect.poll(async () => (await readCompetition(page, fixture.event.draw!.id)).audit.length).toBe(1);
    const saved = await readCompetition(page, fixture.event.draw!.id);
    const corrected = saved.matches['preliminary:bear'].rounds['1'];
    expect(corrected.cards).toEqual([
      [
        { rank: 'K', suit: 'spades', use: 'point' },
        { rank: '10', suit: 'spades', use: 'suit' },
      ],
      [
        { rank: 'A', suit: 'clubs', use: 'point' },
        { rank: '2', suit: 'clubs', use: 'suit' },
      ],
    ]);
    expect(corrected.totals).toEqual([24, 0]);
    expect(saved.matches['preliminary:bear'].totals).toEqual([24, 0]);
    const correctionAudit = saved.audit[0];
    if (correctionAudit.type !== 'correction') throw new Error('expected a correction audit entry');
    expect(correctionAudit).toMatchObject({ type: 'correction', reason: '第一位點數牌由 8 更正為 K，花色牌由梅花 9 更正為黑桃 10', matchId: 'preliminary:bear', roundNumber: 1 });
    expect(correctionAudit.old.cards).not.toEqual(correctionAudit.new.cards);
    expect(correctionAudit.old.totals).toEqual([3, 0]);
    expect(correctionAudit.new.totals).toEqual([24, 0]);
    await expect(page.locator('[data-round-number="1"]')).toContainText('第一位點數牌由 8 更正為 K，花色牌由梅花 9 更正為黑桃 10');
  });

  test('host creates a missing competition from a revealed draw and starts the first match', async ({ page }) => {
    const event = eventFixture('e2e-start-no-node');
    delete event.competitionId;
    await openRevealedWithoutCompetition(page, event);
    await expect(page.locator('[data-start-competition]')).toBeEnabled();
    await page.locator('[data-start-competition]').click();
    await expect.poll(async () => (await readCompetition(page, event.draw!.id))?.status ?? '').toBe('NOT_STARTED');
    await clickNextMatch(page);
    await expect.poll(async () => (await readCompetition(page, event.draw!.id)).activeMatchId).toBe('preliminary:bear');
    await expect(page.locator('.competition-stage--match')).toBeVisible();
    await expect(page.locator('[data-card-player="jacky"]')).toBeVisible();
  });

  test('an arranged tiebreak becomes an active card match and can be completed', async ({ page }) => {
    const fixture = rankingFixture('e2e-tiebreak-active', 'TIEBREAK');
    await openFixture(page, fixture);
    await page.locator('[data-tiebreak-player-a]').selectOption('jacky');
    await page.locator('[data-tiebreak-player-b]').selectOption('berlin');
    await page.locator('[data-schedule-tiebreak]').click();
    await expect.poll(async () => {
      const next = await readCompetition(page, fixture.event.draw!.id);
      return Object.keys(next.matches).find((id) => id.startsWith('tiebreak')) ?? '';
    }).not.toBe('');
    const tiebreakId = await page.evaluate((key) => {
      const competition = JSON.parse(localStorage.getItem(key) || 'null') as Competition;
      return Object.keys(competition.matches).find((id) => id.startsWith('tiebreak')) ?? '';
    }, competitionKey(fixture.event.draw!.id));
    expect(tiebreakId).toMatch(/^tiebreak:/);
    await expect(page.locator('.competition-stage--match')).toBeVisible();
    await fillCards(page, {
      jacky: [{ rank: 'K', suit: 'spades', role: 'point' }, { rank: '8', suit: 'spades', role: 'suit' }],
      berlin: [{ rank: 'A', suit: 'clubs', role: 'point' }, { rank: '7', suit: 'clubs', role: 'suit' }],
    });
    await page.locator('[data-confirm-round]').click();
    await expect.poll(async () => (await readCompetition(page, fixture.event.draw!.id)).matches[tiebreakId].status).toBe('COMPLETED');
  });

  test('host confirms a completed tiebreak before entering the horse-draw stage', async ({ page }) => {
    const fixture = engineTieFixture('e2e-ranking-confirm');
    await openFixture(page, fixture);
    await expect(page.locator('.competition-stage--ranking')).toBeVisible();
    await page.locator('[data-tiebreak-player-a]').selectOption('jacky');
    await page.locator('[data-tiebreak-player-b]').selectOption('berlin');
    await page.locator('[data-schedule-tiebreak]').click();
    await expect(page.locator('.competition-stage--match')).toBeVisible();
    await fillCards(page, {
      jacky: [{ rank: 'K', suit: 'spades', role: 'point' }, { rank: '8', suit: 'spades', role: 'suit' }],
      berlin: [{ rank: 'A', suit: 'clubs', role: 'point' }, { rank: '7', suit: 'clubs', role: 'suit' }],
    });
    await page.locator('[data-confirm-round]').click();
    await expect.poll(async () => (await readCompetition(page, fixture.event.draw!.id)).matches['tiebreak:1'].status).toBe('COMPLETED');
    await expect(page.locator('[data-confirm-ranking]')).toBeEnabled();
    await page.locator('[data-confirm-ranking]').click();
    await expect.poll(async () => (await readCompetition(page, fixture.event.draw!.id)).status).toBe('HORSE_DRAW');
    await expect(page.locator('.competition-stage--horse-draw')).toBeVisible();
  });

  test('horse battle can finish, finalize the nine-person ranking, and publish awards', async ({ page }) => {
    const fixture = horseBattleFixture('e2e-horse-finalize');
    await openFixture(page, fixture);
    await expect(page.locator('.competition-stage--match')).toContainText('黑馬挑戰賽');
    await fillCards(page, {
      winnie: [{ rank: 'K', suit: 'spades', role: 'point' }, { rank: '8', suit: 'spades', role: 'suit' }],
      jimmy: [{ rank: 'A', suit: 'clubs', role: 'point' }, { rank: '7', suit: 'clubs', role: 'suit' }],
    });
    await page.locator('[data-confirm-round]').click();
    await expect.poll(async () => (await readCompetition(page, fixture.event.draw!.id)).matches.horse.status).toBe('COMPLETED');
    await expect(page.locator('[data-finalize-rankings]')).toBeVisible();
    await page.locator('[data-finalize-rankings]').click();
    await expect.poll(async () => (await readCompetition(page, fixture.event.draw!.id)).status).toBe('FINALIZED');
    await expect(page.locator('[data-confirm-awards]')).toBeVisible();
    await page.locator('[data-confirm-awards]').click();
    await expect.poll(async () => (await readCompetition(page, fixture.event.draw!.id)).status).toBe('AWARDS');
    await expect(page.locator('[data-award-rank]')).toHaveCount(9);
  });

  test('tie confirmation and one-time horse draw keep the ranking flow guarded', async ({ page }) => {
    const tieFixture = rankingFixture('e2e-tie-confirm', 'TIEBREAK');
    await openFixture(page, tieFixture);
    await expect(page.locator('.competition-stage--ranking')).toBeVisible();
    await page.locator('[data-tiebreak-player-a]').selectOption('jacky');
    await page.locator('[data-tiebreak-player-b]').selectOption('berlin');
    await page.locator('[data-schedule-tiebreak]').click();
    await expect.poll(async () => Object.keys((await readCompetition(page, tieFixture.event.draw!.id)).matches).filter((id) => id.startsWith('tiebreak')).length).toBe(1);

    const horseFixture = rankingFixture('e2e-horse-once', 'HORSE_DRAW');
    await page.evaluate(({ event, competition, eventKey, storedCompetitionKey }) => {
      localStorage.setItem(eventKey, JSON.stringify(event));
      localStorage.setItem(storedCompetitionKey, JSON.stringify(competition));
    }, { event: horseFixture.event, competition: horseFixture.competition, eventKey: EVENT_KEY, storedCompetitionKey: competitionKey(horseFixture.event.draw!.id) });
    await page.reload();
    await expect(page.locator('.competition-stage--horse-draw')).toBeVisible();
    await page.locator('[data-horse-rank-select]').selectOption('3');
    await page.locator('[data-confirm-horse-draw]').click();
    await expect.poll(async () => (await readCompetition(page, horseFixture.event.draw!.id)).status).toBe('HORSE_BATTLE');
    await page.reload();
    await expect(page.locator('.competition-stage--horse-draw')).toHaveCount(0);
    await expect(page.locator('.competition-panel')).toContainText(/黑馬挑戰賽/);
  });

  test('final awards preserve the two unknown amounts and map one award to each full name', async ({ page }) => {
    const fixture = rankingFixture('e2e-awards', 'AWARDS');
    await openFixture(page, fixture);
    await expect(page.locator('.competition-stage--awards')).toBeVisible();
    await expect(page.locator('[data-award-rank]')).toHaveCount(9);
    await expect(page.locator('[data-award-rank="1"]')).toContainText(/森福德的祕寶/);
    await expect(page.locator('[data-award-rank="2"]')).toContainText(/BB 幫你刷/);
    await expect(page.locator('[data-award-rank="1"]')).not.toContainText(/NT\$0|0 元/);
    await expect(page.locator('[data-award-rank="2"]')).not.toContainText(/NT\$0|0 元/);
    await expect(page.locator('.competition-awards-grid [data-award-rank]').filter({ hasText: 'Jacky' })).toHaveCount(1);
    await expect(page.locator('.competition-awards-grid [data-award-rank]').filter({ hasText: 'Winnie' })).toHaveCount(1);
    const names = await page.locator('[data-award-rank]').evaluateAll((cards) => cards.map((card) => card.textContent ?? '').filter(Boolean));
    expect(names).toHaveLength(9);
    expect(new Set(names).size).toBe(9);
  });

  test('participant view is read-only while host updates arrive in another demo tab', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1024, height: 900 } });
    const host = await context.newPage();
    const participant = await context.newPage();
    const fixture = twentyPointFixture('e2e-cross-tab');
    try {
      await openFixture(host, fixture, { role: 'host', displayName: '主持人' });
      await openFixture(participant, fixture, { role: 'participant', participantId: 'jacky', displayName: 'Jacky' });
      await expect(participant.locator('[data-card-player="jacky"]')).toHaveAttribute('disabled', '');
      await expect(participant.locator('[data-confirm-round]')).toHaveCount(0);
      await expect(participant.locator('.competition-readonly-note')).toContainText('唯讀');

      await fillCards(host, {
        jacky: [{ rank: '3', suit: 'spades', role: 'point' }, { rank: '9', suit: 'spades', role: 'suit' }],
        brian: [{ rank: 'A', suit: 'clubs', role: 'point' }, { rank: '8', suit: 'clubs', role: 'suit' }],
      });
      await host.locator('[data-confirm-round]').click();
      await expect(participant.locator('[data-round-number="3"]')).toBeVisible({ timeout: 10_000 });
      await expect(participant.locator('[data-card-player="jacky"]')).toHaveAttribute('disabled', '');
      await expect(participant.locator('.competition-score-card--first')).toContainText(/24|已達標/);
    } finally {
      await context.close();
    }
  });

  test('competition cards and final names have no horizontal overflow at 320/390/768/1440px', async ({ page }) => {
    const fixture = rankingFixture('e2e-responsive', 'AWARDS');
    await openFixture(page, fixture);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: width < 600 ? 844 : 1000 });
      const metrics = await page.evaluate(() => ({ width: innerWidth, documentWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth }));
      expect(metrics.documentWidth, `${width}px document overflow`).toBeLessThanOrEqual(metrics.width);
      expect(metrics.bodyWidth, `${width}px body overflow`).toBeLessThanOrEqual(metrics.width);
      await expect(page.locator('.competition-stage--awards')).toBeVisible();
      for (const name of ['Jacky', 'Brian', 'Berlin', 'Wei', 'Jimmy', 'Jasmine', 'Yoro', 'R2', 'Winnie']) await expect(page.locator('.competition-awards-grid [data-award-rank]').filter({ hasText: name })).toHaveCount(1);
    }
  });
});
