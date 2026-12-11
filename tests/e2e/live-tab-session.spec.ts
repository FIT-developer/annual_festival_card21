import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { initialEvent, type Session } from '../../shared/domain';
import { podiumFixture } from './group-tiebreak-fixtures';

// Exercise the real Firebase Auth SDK/persistence in one browser context.
// Identity Toolkit, Worker and RTDB I/O are isolated substitutes: no cloud writes.
test.skip(Boolean(process.env.PLAYWRIGHT_BASE_URL && !/localhost|127\.0\.0\.1/.test(process.env.PLAYWRIGHT_BASE_URL)), 'Local Vite module interception only');

function token(uid: string) {
  const now = Math.floor(Date.now() / 1000);
  return [
    { alg: 'RS256', typ: 'JWT' },
    { iss: 'https://securetoken.google.com/test-project', aud: 'test-project', auth_time: now, user_id: uid, sub: uid, iat: now, exp: now + 3600, firebase: { identities: {}, sign_in_provider: 'custom' } },
  ].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.') + '.test-signature';
}

function uidFromToken(value: string) {
  return JSON.parse(Buffer.from(value.split('.')[1], 'base64url').toString()).sub as string;
}

function sessionFor(uid: string): Session {
  if (uid === 'host-main') return { role: 'host', displayName: '主持人' };
  const id = uid.replace('participant-', '') as 'brian' | 'r2';
  return { role: 'participant', participantId: id, displayName: id === 'r2' ? 'R2' : 'Brian' };
}

async function mockLiveServices(context: BrowserContext) {
  const fixture = podiumFixture('e2e-live-tab-session');
  fixture.event.round = 7;
  fixture.competition.eventRound = 7;
  const state = { event: fixture.event, writes: [] as Array<{ path: string; uid: string; body: Record<string, unknown> }> };
  await context.route('**/node_modules/.vite/deps/firebase_database.js*', route => route.fulfill({ contentType: 'application/javascript', body: `
    export const getDatabase = () => ({});
    export const ref = (_database, path) => ({ path });
    export function onValue(target, callback) {
      if (target.path === '.info/serverTimeOffset') { callback({ val: () => 0 }); return () => {}; }
      let alive = true; let prior = '';
      const poll = async () => {
        try { const event = await (await fetch('/__test/live-event')).json();
          const value = target.path.endsWith('/checkedIn') ? event.checkedIn : target.path.startsWith('competitions/') ? null : event;
          const serialized = JSON.stringify(value);
          if (alive && serialized !== prior) { prior = serialized; callback({ val: () => value }); }
        } catch {}
      };
      void poll(); const timer = setInterval(poll, 150);
      return () => { alive = false; clearInterval(timer); };
    }
  ` }));
  await context.route('**/__test/live-event', route => route.fulfill({ json: state.event }));
  await context.route(/https:\/\/identitytoolkit\.googleapis\.com\//, async route => {
    const body = route.request().postDataJSON();
    if (route.request().url().includes('accounts:signInWithCustomToken')) {
      const uid = String(body.token).replace('test-custom:', '');
      await route.fulfill({ json: { idToken: token(uid), refreshToken: `test-refresh:${uid}`, expiresIn: '3600', isNewUser: false, localId: uid } });
    } else if (route.request().url().includes('accounts:lookup')) {
      const uid = uidFromToken(body.idToken);
      await route.fulfill({ json: { users: [{ localId: uid, email: `${uid}@test.invalid`, emailVerified: false, providerUserInfo: [], lastLoginAt: String(Date.now()), createdAt: String(Date.now()) }] } });
    } else await route.abort();
  });
  await context.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const body = request.method() === 'POST' ? request.postDataJSON() : {};
    let uid = '';
    const authorization = request.headers().authorization;
    if (authorization) uid = uidFromToken(authorization.replace('Bearer ', ''));
    if (path.startsWith('/api/auth/')) {
      uid = path.endsWith('/host') ? 'host-main' : `participant-${body.participantId}`;
      await route.fulfill({ json: { customToken: `test-custom:${uid}`, session: sessionFor(uid), serverTime: Date.now() } });
      return;
    }
    if (!uid) { await route.fulfill({ status: 401, json: { error: { message: '請先登入。' } } }); return; }
    if (request.method() === 'POST') state.writes.push({ path, uid, body });
    if (path === '/api/session') await route.fulfill({ json: { session: sessionFor(uid), serverTime: Date.now() } });
    else if (path === '/api/event/status') await route.fulfill({ json: { event: state.event, serverTime: Date.now() } });
    else if (path === '/api/competition/status') await route.fulfill({ json: { competition: fixture.competition, serverTime: Date.now() } });
    else if (path === '/api/event/new') {
      if (uid !== 'host-main' || body.expectedRound !== state.event.round) { await route.fulfill({ status: 409, json: { error: { message: '活動場次已變更。' } } }); return; }
      state.event = { ...initialEvent(), round: state.event.round + 1 };
      await route.fulfill({ json: { event: state.event, serverTime: Date.now() } });
    } else if (path === '/api/event/check-in') {
      if (body.expectedRound !== state.event.round) { await route.fulfill({ status: 409, json: { error: { message: '活動場次已變更。' } } }); return; }
      const id = sessionFor(uid).participantId!;
      state.event = { ...state.event, checkedIn: { ...state.event.checkedIn, [id]: { checkedInAt: Date.now() } }, updatedAt: Date.now() };
      await route.fulfill({ json: { event: state.event, serverTime: Date.now() } });
    } else await route.abort();
  });
  // Block all remaining real RTDB/token traffic; the test owns its substitutes.
  await context.route(/https:\/\/.*(?:firebasedatabase\.app|firebaseio\.com|securetoken\.googleapis\.com)\//, route => route.abort());
  return state;
}

async function login(page: Page, role: 'host' | 'brian' | 'r2') {
  await page.goto('./');
  await page.getByRole('button', { name: role === 'host' ? '我是主持人' : '我是參賽者' }).click();
  const modal = page.getByRole('dialog');
  if (role !== 'host') await modal.getByRole('button', { name: new RegExp(role === 'r2' ? 'R2' : 'Brian') }).click();
  await modal.locator('#credential').fill(role === 'host' ? 'host0123' : '0123');
  await modal.getByRole('button', { name: role === 'host' ? '進入主持台' : '入座', exact: true }).click();
  await expect(page.locator('.game-header__account')).toContainText(role === 'host' ? '主持人' : role === 'r2' ? 'R2' : 'Brian');
}

test('formal Firebase sessions stay with Brian and R2 through other-tab login, reload and logout', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    await mockLiveServices(context);
    const r2 = await context.newPage();
    const brian = await context.newPage();
    await login(r2, 'r2');
    await login(brian, 'brian');
    await r2.reload();
    await expect(r2.locator('.game-header__account')).toContainText('R2');
    await brian.reload();
    await expect(brian.locator('.game-header__account')).toContainText('Brian');
    await brian.getByRole('button', { name: '登出', exact: true }).click();
    await expect(brian.locator('.landing-shell')).toBeVisible();
    await r2.reload();
    await expect(r2.locator('.game-header__account')).toContainText('R2');
  } finally { await context.close(); }
});

test('formal players rejoin the next event from the original screen with their own identities and visible round', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const state = await mockLiveServices(context);
    const host = await context.newPage();
    const r2 = await context.newPage();
    const brian = await context.newPage();
    await login(host, 'host');
    await login(r2, 'r2');
    await login(brian, 'brian');
    await host.getByRole('button', { name: '開啟全新一場', exact: true }).click();
    await host.getByRole('dialog').getByRole('button', { name: '開啟全新一場', exact: true }).click();
    await Promise.all([r2, brian].map(page => expect(page.locator('.round-pill')).toHaveText('第 8 場')));
    await r2.getByRole('button', { name: '報到入座', exact: true }).click();
    await brian.getByRole('button', { name: '報到入座', exact: true }).click();
    await Promise.all([r2, brian].map(page => expect(page.locator('.participant-status')).toContainText('已入席')));
    expect(state.writes.filter(item => item.path === '/api/event/check-in').map(item => [item.uid, item.body.expectedRound])).toEqual([['participant-r2', 8], ['participant-brian', 8]]);
    await r2.reload();
    await brian.reload();
    await expect(r2.locator('.game-header__account')).toContainText('R2');
    await expect(brian.locator('.game-header__account')).toContainText('Brian');
    await Promise.all([r2, brian].map(page => expect(page.locator('.participant-status')).toContainText('已入席')));
  } finally { await context.close(); }
});
