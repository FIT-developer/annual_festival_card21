import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyCompetitionCommand, createCompetition } from '../shared/competition';
import { initialEvent, type EventSnapshot } from '../shared/domain';

const mocks = vi.hoisted(() => ({
  authChanged: undefined as undefined | ((user: { uid: string } | null) => void),
  auth: {
    currentUser: { uid: 'host-main', getIdToken: async () => 'test-token' },
    authStateReady: async () => {},
  },
}));
vi.mock('firebase/app', () => ({ initializeApp: () => ({}) }));
vi.mock('firebase/auth', () => ({
  browserSessionPersistence: {},
  initializeAuth: () => mocks.auth,
  signInWithCustomToken: async () => {},
  signOut: async () => {},
  onAuthStateChanged: (_auth: unknown, callback: typeof mocks.authChanged) => {
    mocks.authChanged = callback;
    return () => {
      mocks.authChanged = undefined;
    };
  },
}));
vi.mock('firebase/database', () => ({
  getDatabase: () => ({}),
  ref: () => ({}),
  onValue: () => () => {},
}));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  const target = new EventTarget();
  vi.stubGlobal('document', Object.assign(target, { visibilityState: 'visible' }));
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      location: { search: '' },
      setInterval,
      clearInterval,
    }),
  );
  const sessionValues = new Map<string, string>([['festival:live:auth-uid:v1', 'host-main']]);
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => sessionValues.get(key) ?? null,
    setItem: (key: string, value: string) => { sessionValues.set(key, value); },
    removeItem: (key: string) => { sessionValues.delete(key); },
  });
  for (const key of [
    'VITE_FIREBASE_API_KEY',
    'VITE_FIREBASE_DATABASE_URL',
    'VITE_FIREBASE_PROJECT_ID',
    'VITE_FIREBASE_APP_ID',
    'VITE_API_BASE_URL',
  ])
    vi.stubEnv(key, key === 'VITE_API_BASE_URL' ? 'https://api.test' : 'test');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('repairs a missed public update, ignores older status, pauses hidden recovery and cleans up', async () => {
  const event: EventSnapshot = {
    ...initialEvent(1),
    phase: 'REVEALED',
    draw: {
      id: 'recovery-test',
      startedAt: 1,
      revealAt: 1,
      assignments: {
        jacky: 'bear',
        brian: 'bear',
        berlin: 'carp',
        wei: 'carp',
        jimmy: 'plum',
        jasmine: 'plum',
        yoro: 'bubble_tea',
        r2: 'bubble_tea',
        winnie: 'dark_horse',
      },
    },
  };
  const first = createCompetition(event, 1);
  const newer = applyCompetitionCommand(first, { type: 'start-next' }, 2);
  const fetchMock = vi
    .fn()
    .mockImplementationOnce(async () =>
      Response.json({ competition: first, serverTime: Date.now() }),
    )
    .mockImplementationOnce(async () =>
      Response.json({ competition: newer, serverTime: Date.now() }),
    )
    .mockImplementation(async () => Response.json({ competition: first, serverTime: Date.now() }));
  vi.stubGlobal('fetch', fetchMock);
  const { createGameClient } = await import('../src/services/client');
  const seen: number[] = [];
  const stop = createGameClient().watchCompetition('recovery-test', (value) => {
    if (value) seen.push(value.version);
  });
  mocks.authChanged?.(mocks.auth.currentUser);
  await vi.advanceTimersByTimeAsync(0);
  expect(seen).toEqual([first.version]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(seen).toEqual([first.version, newer.version]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(seen).toEqual([first.version, newer.version]);
  Object.assign(document, { visibilityState: 'hidden' });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  Object.assign(document, { visibilityState: 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchMock).toHaveBeenCalledTimes(4);
  stop();
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(fetchMock).toHaveBeenCalledTimes(4);
});
