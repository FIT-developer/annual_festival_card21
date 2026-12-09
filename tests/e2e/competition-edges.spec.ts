import { expect, test, type Page } from '@playwright/test';
import {
  applyCompetitionCommand,
  createCompetition,
  type Card,
  type CardPair,
  type Competition,
  type FourCards,
  scoreCards,
  type Suit,
} from '../../shared/competition';
import { PARTICIPANTS, type EventSnapshot, type GroupId, type ParticipantId, type Session } from '../../shared/domain';

const EVENT_KEY = 'festival:demo:event:v1';
const SESSION_KEY = 'festival:demo:session:v1';
const competitionKey = (drawId: string) => `festival:demo:competition:${drawId}:v1`;

const ASSIGNMENTS: Record<ParticipantId, GroupId> = {
  jacky: 'bear', brian: 'bear', berlin: 'carp', wei: 'carp', jimmy: 'plum',
  jasmine: 'plum', yoro: 'bubble_tea', r2: 'bubble_tea', winnie: 'dark_horse',
};

type DemoFixture = { event: EventSnapshot; competition: Competition };

function card(rank: Card['rank'], suit: Suit, use: 'point' | 'suit'): Card {
  return { rank, suit, use };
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

function submit(competition: Competition, cards: FourCards, requestId: string, now = Date.now()): Competition {
  if (!competition.activeMatchId) throw new Error('fixture requires an active match');
  const match = competition.matches[competition.activeMatchId];
  return applyCompetitionCommand(competition, {
    type: 'submit-round', matchId: match.id, roundNumber: match.nextRound, cards, requestId,
  }, now);
}

function completePreliminaries(drawId: string, rounds: FourCards[][], now = Date.now()): DemoFixture {
  const event = eventFixture(drawId, now);
  let competition = createCompetition(event, now);
  for (const [matchIndex, matchRounds] of rounds.entries()) {
    competition = applyCompetitionCommand(competition, { type: 'start-next' }, now + matchIndex * 10 + 1);
    for (const [roundIndex, cards] of matchRounds.entries()) {
      competition = submit(competition, cards, `edge-prelim-${matchIndex + 1}-${roundIndex + 1}`, now + matchIndex * 10 + roundIndex + 2);
    }
  }
  return { event, competition };
}

function allTiedPrelimFixture(drawId: string): DemoFixture {
  const winningRound: FourCards = [pair('K', 'spades', 'Q', 'spades'), pair('A', 'clubs', '2', 'clubs')];
  return completePreliminaries(drawId, [
    [winningRound], [winningRound], [winningRound], [winningRound],
  ]);
}

/** Four completed prelims with descending, non-tied scores for UI-only ranking checks. */
function noTiePrelimFixture(drawId: string): DemoFixture {
  return completePreliminaries(drawId, [
    [[pair('K', 'spades', 'Q', 'spades'), pair('A', 'clubs', '2', 'clubs')]],
    [
      [pair('A', 'spades', '2', 'hearts'), pair('3', 'diamonds', '4', 'hearts')],
      [pair('Q', 'clubs', '5', 'hearts'), pair('A', 'diamonds', '6', 'hearts')],
      [pair('K', 'spades', '7', 'hearts'), pair('A', 'clubs', '8', 'hearts')],
    ],
    [
      [pair('A', 'clubs', '2', 'hearts'), pair('4', 'diamonds', '5', 'hearts')],
      [pair('K', 'spades', '6', 'spades'), pair('2', 'clubs', '7', 'clubs')],
    ],
    [
      [pair('A', 'clubs', '2', 'hearts'), pair('2', 'diamonds', '3', 'hearts')],
      [pair('Q', 'spades', '4', 'diamonds'), pair('2', 'clubs', '5', 'diamonds')],
      [pair('Q', 'hearts', '6', 'spades'), pair('A', 'diamonds', '7', 'spades')],
    ],
  ]);
}

function horseBattleFixture(drawId: string): DemoFixture {
  const fixture = noTiePrelimFixture(drawId);
  const order: ParticipantId[] = ['jacky', 'berlin', 'jimmy', 'yoro', 'jasmine', 'wei', 'r2', 'brian'];
  let competition = applyCompetitionCommand(fixture.competition, { type: 'confirm-ranking', order }, Date.now());
  competition = applyCompetitionCommand(competition, { type: 'horse-draw', rank: 3 }, Date.now() + 1);
  competition = submit(competition, [pair('K', 'spades', 'Q', 'spades'), pair('A', 'clubs', '2', 'clubs')], 'edge-horse-complete', Date.now() + 2);
  return { event: fixture.event, competition };
}

function tiebreakCompletedFixture(drawId: string): DemoFixture {
  const fixture = allTiedPrelimFixture(drawId);
  let competition = applyCompetitionCommand(fixture.competition, { type: 'create-tiebreak', players: ['jacky', 'berlin'] }, Date.now());
  competition = submit(competition, [pair('K', 'spades', 'Q', 'spades'), pair('A', 'clubs', '2', 'clubs')], 'edge-tiebreak-complete', Date.now() + 1);
  return { event: fixture.event, competition };
}

function fourthPrelimFixture(drawId: string): DemoFixture {
  const fixture = allTiedPrelimFixture(drawId);
  const sameCompletedAt = Date.now();
  for (const match of Object.values(fixture.competition.matches)) match.completedAt = sameCompletedAt;
  return fixture;
}

function previousMatchActiveFixture(drawId: string): DemoFixture {
  const now = Date.now();
  const event = eventFixture(drawId, now);
  let competition = createCompetition(event, now);
  competition = applyCompetitionCommand(competition, { type: 'start-next' }, now + 1);
  competition = submit(competition, [pair('K', 'spades', 'Q', 'spades'), pair('A', 'clubs', '2', 'clubs')], 'edge-history-bear', now + 2);
  competition = applyCompetitionCommand(competition, { type: 'start-next' }, now + 3);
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

async function readCompetition(page: Page, drawId: string): Promise<Competition> {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) || 'null') as Competition, competitionKey(drawId));
}

type CardDraft = { rank: Card['rank']; suit: Suit; role: 'point' | 'suit' };

async function fillCards(page: Page, cardsByPlayer: Partial<Record<ParticipantId, [CardDraft, CardDraft]>>) {
  for (const [participantId, cards] of Object.entries(cardsByPlayer) as [ParticipantId, [CardDraft, CardDraft]][]) {
    for (let index = 0; index < cards.length; index += 1) {
      const draft = cards[index];
      await page.locator(`[data-card-rank="${participantId}"]`).nth(index).selectOption(String(draft.rank));
      await page.locator(`[data-card-suit="${participantId}"]`).nth(index).selectOption(draft.suit);
      await page.locator(`[data-card-role="${participantId}-${index + 1}-${draft.role}"]`).click();
    }
  }
}

async function expectLatestCorrectionButton(page: Page, scopeSelector: string) {
  const scope = page.locator(scopeSelector);
  await expect(scope).toBeVisible();
  await expect(scope.locator('[data-correct-round="1"]')).toBeVisible();
  await scope.locator('[data-correct-round="1"]').click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

test.describe('v2.2 competition edge regressions', () => {
  test('host can schedule the lower zero-score tie group, not only the top tie group', async ({ page }) => {
    const fixture = allTiedPrelimFixture('edge-lower-tie-group');
    await openFixture(page, fixture);
    await expect(page.locator('.competition-stage--ranking')).toBeVisible();
    await expect(page.locator('.competition-leaderboard')).toContainText('Brian');
    await expect(page.locator('.competition-leaderboard')).toContainText('Wei');

    await page.locator('[data-tiebreak-player-a]').selectOption('brian');
    await page.locator('[data-tiebreak-player-b]').selectOption('wei');
    await page.locator('[data-schedule-tiebreak]').click();
    await expect.poll(async () => (await readCompetition(page, fixture.event.draw!.id)).activeMatchId).toBe('tiebreak:1');
    const scheduled = await readCompetition(page, fixture.event.draw!.id);
    expect(scheduled.matches['tiebreak:1'].players).toEqual(['brian', 'wei']);
    await expect(page.locator('.competition-stage--match')).toContainText(/Brian|Wei/);
  });

  test('no-tie rankings expose confirmation and advance directly to horse draw', async ({ page }) => {
    const fixture = noTiePrelimFixture('edge-no-ties');
    await openFixture(page, fixture);
    await expect(page.locator('.competition-stage--ranking')).toBeVisible();
    await expect(page.locator('[data-schedule-tiebreak]')).toHaveCount(0);
    await expect(page.locator('[data-confirm-ranking]')).toBeEnabled();
    await page.locator('[data-confirm-ranking]').click();
    await expect.poll(async () => (await readCompetition(page, fixture.event.draw!.id)).status).toBe('HORSE_DRAW');
    await expect(page.locator('.competition-stage--horse-draw')).toBeVisible();
  });

  test('the fourth completed preliminary remains correctable before ranking lock', async ({ page }) => {
    const fixture = fourthPrelimFixture('edge-fourth-prelim-correction');
    await openFixture(page, fixture);
    await expect(page.locator('.competition-stage--ranking')).toBeVisible();
    await expectLatestCorrectionButton(page, '.competition-latest-result');
  });

  test('the latest completed tiebreak remains correctable before ranking confirmation', async ({ page }) => {
    const fixture = tiebreakCompletedFixture('edge-tiebreak-correction');
    await openFixture(page, fixture);
    await expect(page.locator('.competition-stage--ranking')).toBeVisible();
    await expectLatestCorrectionButton(page, '.competition-latest-result');
  });

  test('the completed horse battle remains correctable before final ranking lock', async ({ page }) => {
    const fixture = horseBattleFixture('edge-horse-correction');
    await openFixture(page, fixture);
    await expect(page.locator('.competition-stage--match')).toContainText('黑馬挑戰賽');
    await expectLatestCorrectionButton(page, '.competition-stage--match .competition-history');
  });

  test('previous match history stays visible while the next preliminary is active', async ({ page }) => {
    const fixture = previousMatchActiveFixture('edge-history-during-active');
    await openFixture(page, fixture);
    await expect(page.locator('.competition-stage--match')).toContainText('鯉魚組');
    await expect(page.locator('[data-completed-match="preliminary:bear"]')).toBeVisible();
    await expect(page.locator('[data-completed-match="preliminary:bear"]')).toContainText(/Jacky.*24|24.*Jacky/);
  });
});

test('a correction draft cannot overwrite a newer correction from another host tab', async ({ page }) => {
  const fixture = horseBattleFixture('edge-stale-correction');
  await openFixture(page, fixture);
  await page.locator('.competition-stage--match [data-correct-round="1"]').click();
  const firstDialog = page.getByRole('dialog');
  await firstDialog.locator('[data-correction-reason]').fill('第一個裝置尚未確認的舊內容');
  const otherHost = await page.context().newPage();
  try {
    await openFixture(otherHost, fixture);
    await otherHost.locator('.competition-stage--match [data-correct-round="1"]').click();
    const secondDialog = otherHost.getByRole('dialog');
    await secondDialog.locator('[data-card-rank="winnie"]').first().selectOption('J');
    await secondDialog.locator('[data-correction-reason]').fill('另一裝置已核對正確牌面');
    await secondDialog.locator('[data-confirm-correction]').click();
    await expect(secondDialog).toBeHidden();
    await expect(firstDialog.locator('[data-stale-correction]')).toBeVisible();
    await expect(firstDialog.locator('[data-confirm-correction]')).toBeDisabled();
    const current = await readCompetition(page, fixture.event.draw!.id);
    expect(current.matches.horse.totals).toEqual([20,0]);
    expect(current.audit.filter(record=>record.type==='correction')).toHaveLength(1);
  } finally {
    await otherHost.close();
  }
});
