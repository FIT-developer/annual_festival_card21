import { describe, expect, it } from 'vitest';
import { exportPKCS8, exportSPKI, generateKeyPair, importSPKI, jwtVerify } from 'jose';
import { createApp, deriveOpaquePassword, shuffleAssignments, type WorkerEnv } from '../worker/src';
import { DRAW_SLOTS, PARTICIPANTS, type EventSnapshot } from '../shared/domain';

type FakeRecord = Record<string, unknown>;

class FakeFirebase {
  event: unknown = null;
  private version = 0;
  readonly users = new Map<string, string>();
  readonly rateLimits = new Map<string, unknown>();

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'admin-token', expires_in: 3600 });
    }
    if (url.includes('/accounts:signInWithPassword')) {
      const body = JSON.parse(String(init?.body)) as FakeRecord;
      const email = String(body.email);
      const uid = email.split('@')[0];
      if (!uid || String(body.password).length < 6) return Response.json({ error: { message: 'INVALID_PASSWORD' } }, { status: 400 });
      const idToken = `id-token:${uid}`;
      this.users.set(idToken, uid);
      return Response.json({ localId: uid, idToken });
    }
    if (url.includes('/accounts:lookup')) {
      const body = JSON.parse(String(init?.body)) as FakeRecord;
      const uid = this.users.get(String(body.idToken));
      return uid ? Response.json({ users: [{ localId: uid, disabled: false }] }) : Response.json({ error: { message: 'INVALID_ID_TOKEN' } }, { status: 400 });
    }
    if (!url.includes('https://test-rtdb/')) throw new Error(`unexpected upstream URL ${url}`);
    const path = new URL(url).pathname.replace(/^\//, '').replace(/\.json$/, '');
    const isRate = path.startsWith('private/rateLimits/');
    const value = isRate ? this.rateLimits.get(path) ?? null : this.event;
    const headers = new Headers({ ETag: `"${this.version}"` });
    if (init?.method === 'PUT') {
      const requested = new Headers(init.headers).get('if-match');
      if (requested !== `"${this.version}"`) return new Response(null, { status: 412 });
      const written = JSON.parse(String(init.body));
      if (isRate) this.rateLimits.set(path, written);
      else this.event = written;
      this.version += 1;
      return new Response(JSON.stringify(written), { headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify(value), { headers });
  }
}

function setup() {
  const firebase = new FakeFirebase();
  let clock = 1_700_000_000_000;
  const env: WorkerEnv = {
    FIREBASE_PROJECT_ID: 'test-project',
    FIREBASE_DATABASE_URL: 'https://test-rtdb',
    FIREBASE_WEB_API_KEY: 'test-key',
    FIREBASE_CLIENT_EMAIL: 'test@example.iam.gserviceaccount.com',
    FIREBASE_PRIVATE_KEY: 'unused-by-injected-token-seams',
    CREDENTIAL_PEPPER: 'pepper-used-by-test',
    ALLOWED_ORIGINS: 'https://test.example',
  };
  const app = createApp(env, {
    fetch: firebase.fetch.bind(firebase),
    now: () => clock,
    adminAccessToken: async () => 'admin-token',
    mintCustomToken: async (uid) => `custom:${uid}`,
    randomBytes: (length) => new Uint8Array(length).fill(1),
  });
  const request = (path: string, init: RequestInit = {}) => new Request(`https://worker.test${path}`, {
    ...init,
    headers: { Origin: 'https://test.example', ...(init.headers ?? {}) },
  });
  const postJson = (path: string, value: unknown, headers: Record<string, string> = {}) => request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(value),
  });
  return { firebase, env, app, request, postJson, advance: (ms: number) => { clock += ms; } };
}

async function json(response: Response): Promise<FakeRecord> {
  return response.json() as Promise<FakeRecord>;
}

describe('annual festival Worker', () => {
  it('uses the documented opaque HMAC credential derivation', async () => {
    const first = await deriveOpaquePassword('participant-jacky', '0123', 'pepper');
    const second = await deriveOpaquePassword('participant-jacky', '0123', 'pepper');
    const different = await deriveOpaquePassword('participant-jacky', '0124', 'pepper');
    expect(first).toBe(second);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(different);
  });

  it('rejects a participant trying to draw and refuses draw before all check-ins', async () => {
    const { app, postJson } = setup();
    const login = await app.fetch(postJson('/api/auth/participant', { participantId: 'jacky', credential: '0123' }));
    const token = String((await json(login)).customToken).replace('custom:', 'id-token:');
    const denied = await app.fetch(postJson('/api/event/draw', {}, { authorization: `Bearer ${token}` }));
    expect(denied.status).toBe(403);

    const hostLogin = await app.fetch(postJson('/api/auth/host', { credential: 'host0123' }));
    const hostToken = String((await json(hostLogin)).customToken).replace('custom:', 'id-token:');
    const notReady = await app.fetch(postJson('/api/event/draw', {}, { authorization: `Bearer ${hostToken}` }));
    expect(notReady.status).toBe(409);
  });

  it('marks check-in idempotently and transitions to READY at nine participants', async () => {
    const test = setup();
    for (const participant of PARTICIPANTS) {
      const login = await test.app.fetch(test.postJson('/api/auth/participant', { participantId: participant.id, credential: '0123' }));
      expect(login.status).toBe(200);
    }
    const event = test.firebase.event as EventSnapshot;
    expect(event.phase).toBe('READY');
    expect(Object.keys(event.checkedIn)).toHaveLength(9);

    const token = 'id-token:participant-jacky';
    const duplicate = await test.app.fetch(test.postJson('/api/event/check-in', {}, { authorization: `Bearer ${token}` }));
    expect(duplicate.status).toBe(200);
    expect(Object.keys((test.firebase.event as EventSnapshot).checkedIn)).toHaveLength(9);
  });

  it('keeps shared-IP headroom for all participants, host, and a retry', async () => {
    const test = setup();
    for (const participant of PARTICIPANTS) {
      const response = await test.app.fetch(test.postJson('/api/auth/participant', { participantId: participant.id, credential: '0123' }));
      expect(response.status).toBe(200);
    }
    expect((await test.app.fetch(test.postJson('/api/auth/host', { credential: 'host0123' }))).status).toBe(200);
    expect((await test.app.fetch(test.postJson('/api/auth/participant', { participantId: 'jacky', credential: '0123' }))).status).toBe(200);
  });

  it('binds the native global fetch before calling it through Worker clients', async () => {
    const test = setup();
    const originalFetch = globalThis.fetch;
    const nativeLikeFetch = function nativeLikeFetch(this: unknown, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      return test.firebase.fetch(input, init);
    };
    globalThis.fetch = nativeLikeFetch as typeof fetch;
    try {
      const app = createApp(test.env, {
        adminAccessToken: async () => 'admin-token',
        mintCustomToken: async (uid) => `custom:${uid}`,
      });
      const response = await app.fetch(test.postJson('/api/auth/participant', { participantId: 'jacky', credential: '0123' }));
      expect(response.status).toBe(200);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('performs exactly one race-safe draw and preserves assignment counts', async () => {
    const test = setup();
    for (const participant of PARTICIPANTS) {
      await test.app.fetch(test.postJson('/api/auth/participant', { participantId: participant.id, credential: '0123' }));
    }
    const host = 'Bearer id-token:host-main';
    // The fake identity lookup accepts the deterministic token after a host login.
    await test.app.fetch(test.postJson('/api/auth/host', { credential: 'host0123' }));
    const [first, second] = await Promise.all([
      test.app.fetch(test.postJson('/api/event/draw', {}, { authorization: host })),
      test.app.fetch(test.postJson('/api/event/draw', {}, { authorization: host })),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const event = test.firebase.event as EventSnapshot;
    expect(event.phase).toBe('DRAWING');
    expect(event.draw?.id).toBeTruthy();
    expect(event.draw?.startedAt).toBe(1_700_000_001_500);
    expect(Object.values(event.draw!.assignments).sort()).toEqual([...DRAW_SLOTS].sort());
    expect((await json(first)).event).toEqual((await json(second)).event);
  });

  it('rejects stale reset requests after the round has changed', async () => {
    const test = setup();
    await test.app.fetch(test.postJson('/api/auth/host', { credential: 'host0123' }));
    const host = { authorization: 'Bearer id-token:host-main' };
    const reset = await test.app.fetch(test.postJson('/api/event/reset', { confirm: 'RESET', expectedRound: 1 }, host));
    expect(reset.status).toBe(200);
    expect((test.firebase.event as EventSnapshot).round).toBe(2);
    const stale = await test.app.fetch(test.postJson('/api/event/reset', { confirm: 'RESET', expectedRound: 1 }, host));
    expect(stale.status).toBe(409);
    expect((await json(stale)).error).toMatchObject({ code: 'ROUND_CONFLICT' });
  });

  it('rate limits the account/IP bucket before unbounded Firebase password attempts', async () => {
    const test = setup();
    const requests = await Promise.all(Array.from({ length: 6 }, () => test.app.fetch(test.postJson('/api/auth/participant', { participantId: 'jacky', credential: '0000' }))));
    expect(requests.filter((response) => response.status === 200)).toHaveLength(5);
    expect(requests.some((response) => response.status === 429)).toBe(true);
  });

  it('mints a Firebase-compatible RS256 custom token with nested claims', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
    const privatePem = await exportPKCS8(privateKey);
    const publicPem = await exportSPKI(publicKey);
    const test = setup();
    test.env.FIREBASE_PRIVATE_KEY = privatePem;
    const app = createApp(test.env, {
      fetch: test.firebase.fetch.bind(test.firebase),
      adminAccessToken: async () => 'admin-token',
    });
    const response = await app.fetch(test.postJson('/api/auth/participant', { participantId: 'jacky', credential: '0123' }));
    expect(response.status).toBe(200);
    const body = await json(response);
    const verified = await jwtVerify(String(body.customToken), await importSPKI(publicPem, 'RS256'), {
      algorithms: ['RS256'],
      audience: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
      issuer: test.env.FIREBASE_CLIENT_EMAIL,
    });
    expect(verified.payload.uid).toBe('participant-jacky');
    expect(verified.payload.claims).toEqual({ role: 'participant', participantId: 'jacky' });
    expect(verified.payload.role).toBeUndefined();
    expect(verified.payload.participantId).toBeUndefined();
  });

  it('uses rejection-sampled Fisher-Yates output with the exact slot multiset', () => {
    const assignments = shuffleAssignments({ randomBytes: (length) => new Uint8Array(length).fill(7) });
    expect(Object.values(assignments).sort()).toEqual([...DRAW_SLOTS].sort());
    expect(Object.keys(assignments)).toEqual(PARTICIPANTS.map((participant) => participant.id));
  });
});
