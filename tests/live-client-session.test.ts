import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialEvent, type EventSnapshot } from '../shared/domain';

type FakeUser = {
  uid: string;
  getIdToken: () => Promise<string>;
};

type FakeAuth = {
  currentUser: FakeUser | null;
  authStateReady: () => Promise<void>;
};

const mocks = vi.hoisted(() => {
  const authQueue: FakeAuth[] = [];
  const callbacks = new Map<FakeAuth, (user: FakeUser | null) => void>();
  const browserSessionPersistence = { name: 'session' };
  const initializeAuth = vi.fn((_app: unknown, _options: unknown) => {
    const auth = authQueue.shift();
    if (!auth) throw new Error('No fake auth queued');
    return auth;
  });
  return { authQueue, callbacks, browserSessionPersistence, initializeAuth };
});

vi.mock('firebase/app', () => ({ initializeApp: vi.fn(() => ({})) }));
vi.mock('firebase/auth', () => ({
  browserSessionPersistence: mocks.browserSessionPersistence,
  initializeAuth: mocks.initializeAuth,
  onAuthStateChanged: (auth: FakeAuth, callback: (user: FakeUser | null) => void) => {
    mocks.callbacks.set(auth, callback);
    return () => mocks.callbacks.delete(auth);
  },
  signInWithCustomToken: async (auth: FakeAuth, token: string) => {
    const uid = token.replace(/^uid:/, '');
    const user = { uid, getIdToken: async () => `id-token:${uid}` };
    auth.currentUser = user;
    mocks.callbacks.get(auth)?.(user);
    return { user };
  },
  signOut: async (auth: FakeAuth) => {
    auth.currentUser = null;
    mocks.callbacks.get(auth)?.(null);
  },
}));
vi.mock('firebase/database', () => ({
  getDatabase: vi.fn(() => ({})),
  onValue: vi.fn(() => () => {}),
  ref: vi.fn(() => ({})),
}));

class MemoryStorage {
  private values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
  removeItem(key: string) { this.values.delete(key); }
  entries() { return [...this.values.entries()]; }
}

function fakeAuth(uid: string | null): FakeAuth {
  return {
    currentUser: uid ? { uid, getIdToken: async () => `id-token:${uid}` } : null,
    authStateReady: async () => {},
  };
}

function event(round: number): EventSnapshot {
  return { ...initialEvent(100 + round), round };
}

let storage: MemoryStorage;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.authQueue.length = 0;
  mocks.callbacks.clear();
  storage = new MemoryStorage();
  vi.stubGlobal('sessionStorage', storage);
  vi.stubGlobal('window', { location: { search: '' }, setInterval, clearInterval, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} });
  for (const key of ['VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_DATABASE_URL', 'VITE_FIREBASE_PROJECT_ID', 'VITE_FIREBASE_APP_ID']) vi.stubEnv(key, 'test');
  vi.stubEnv('VITE_API_BASE_URL', 'https://api.test');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function loadClient(auth: FakeAuth) {
  mocks.authQueue.push(auth);
  const { createGameClient } = await import('../src/services/client');
  return createGameClient();
}

describe('formal Firebase tab session', () => {
  it('uses session persistence and keeps Brian and R2 identity markers in separate tabs', async () => {
    const brianAuth = fakeAuth(null);
    const client = await loadClient(brianAuth);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ customToken: 'uid:participant-brian', session: { role: 'participant', participantId: 'brian', displayName: 'Brian' } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(client.login('participant', 'brian', '1111')).resolves.toMatchObject({ participantId: 'brian' });
    expect(storage.entries()).toContainEqual(['festival:live:auth-uid:v1', 'participant-brian']);
    expect(mocks.initializeAuth).toHaveBeenCalledWith(expect.anything(), { persistence: mocks.browserSessionPersistence });

    // A new tab has its own sessionStorage and its own Firebase session auth.
    const r2Storage = new MemoryStorage();
    vi.stubGlobal('sessionStorage', r2Storage);
    const r2Auth = fakeAuth(null);
    vi.resetModules();
    mocks.authQueue.push(r2Auth);
    const { createGameClient: createR2Client } = await import('../src/services/client');
    const r2Client = createR2Client();
    fetchMock
      .mockResolvedValueOnce(Response.json({ customToken: 'uid:participant-r2', session: { role: 'participant', participantId: 'r2', displayName: 'R2' } }));
    await expect(r2Client.login('participant', 'r2', '1111')).resolves.toMatchObject({ participantId: 'r2' });
    expect(r2Storage.entries()).toContainEqual(['festival:live:auth-uid:v1', 'participant-r2']);
    expect(storage.entries()).toContainEqual(['festival:live:auth-uid:v1', 'participant-brian']);

    vi.stubGlobal('sessionStorage', storage);
    await client.logout();
    expect(storage.getItem('festival:live:auth-uid:v1')).toBeNull();
    expect(r2Storage.getItem('festival:live:auth-uid:v1')).toBe('participant-r2');
  });

  it('rejects a restored Firebase user when the tab marker expects another identity', async () => {
    storage.setItem('festival:live:auth-uid:v1', 'participant-r2');
    const client = await loadClient(fakeAuth('participant-brian'));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(client.getSession()).rejects.toThrow('請重新登入');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('waits for authenticated status before the first write and preserves a stale UI round', async () => {
    storage.setItem('festival:live:auth-uid:v1', 'host-main');
    const client = await loadClient(fakeAuth('host-main'));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ event: event(2), serverTime: 200 }))
      .mockResolvedValueOnce(Response.json({ error: { message: '活動輪次已變更' } }, { status: 409 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(client.draw(1)).rejects.toThrow('活動輪次已變更');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/api/event/status');
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.test/api/event/draw');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toMatchObject({ expectedRound: 1 });
  });
});
