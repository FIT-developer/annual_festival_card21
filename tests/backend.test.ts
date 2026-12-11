import { describe, expect, it } from 'vitest';
import { exportPKCS8, exportSPKI, generateKeyPair, importSPKI, jwtVerify } from 'jose';
import { createApp, deriveOpaquePassword, shuffleAssignments, type WorkerEnv } from '../worker/src';
import {
  acknowledgeMatchResult,
  applyCompetitionCommand,
  createCompetition,
  pendingResultMatch,
  type Card,
  type Competition,
  type CompetitionCommand,
} from '../shared/competition';
import { createOnlineGame } from '../shared/online-game';
import { DRAW_SLOTS, GAME_RULES_VERSION, PARTICIPANTS, type EventSnapshot } from '../shared/domain';
import { horseDrawFixture } from './e2e/online-fixtures';

type FakeRecord = Record<string, unknown>;

/** Match Firebase REST's omitted null nodes and dense numeric-key arrays. */
function firebaseJson(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    const items = value.map(firebaseJson);
    while (items.length && items.at(-1) === null) items.pop();
    return items.length ? items : null;
  }
  if (typeof value !== 'object') return value;
  const entries = Object.entries(value)
    .map(([key, item]) => [key, firebaseJson(item)] as const)
    .filter(([, item]) => item !== null);
  if (!entries.length) return null;
  if (entries.every(([key]) => /^(0|[1-9]\d*)$/.test(key))) {
    const max = Math.max(...entries.map(([key]) => Number(key)));
    if (max < entries.length * 2) {
      const items: unknown[] = Array(max + 1).fill(null);
      for (const [key, item] of entries) items[Number(key)] = item;
      return items;
    }
  }
  return Object.fromEntries(entries);
}

function ackPending(competition: Competition, now: number): Competition {
  const pending = pendingResultMatch(competition);
  if (!pending) return competition;
  let next = competition;
  for (const playerId of pending.players)
    next = acknowledgeMatchResult(next, playerId, pending.id, now);
  return next;
}

class FakeFirebase {
  event: unknown = null;
  private versions = new Map<string, number>();
  readonly users = new Map<string, string>();
  readonly rateLimits = new Map<string, unknown>();
  readonly competitions = new Map<string, unknown>();
  readonly onlineGames = new Map<string, unknown>();
  publicWriteFailures = 0;
  signInHook: (() => Promise<void>) | undefined;

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'admin-token', expires_in: 3600 });
    }
    if (url.includes('/accounts:signInWithPassword')) {
      const body = JSON.parse(String(init?.body)) as FakeRecord;
      const email = String(body.email);
      const uid = email.split('@')[0];
      if (!uid || String(body.password).length < 6)
        return Response.json({ error: { message: 'INVALID_PASSWORD' } }, { status: 400 });
      await this.signInHook?.();
      const idToken = `id-token:${uid}`;
      this.users.set(idToken, uid);
      return Response.json({ localId: uid, idToken });
    }
    if (url.includes('/accounts:lookup')) {
      const body = JSON.parse(String(init?.body)) as FakeRecord;
      const uid = this.users.get(String(body.idToken));
      return uid
        ? Response.json({ users: [{ localId: uid, disabled: false }] })
        : Response.json({ error: { message: 'INVALID_ID_TOKEN' } }, { status: 400 });
    }
    if (!url.includes('https://test-rtdb/')) throw new Error(`unexpected upstream URL ${url}`);
    const path = new URL(url).pathname.replace(/^\//, '').replace(/\.json$/, '');
    const isRate = path.startsWith('private/rateLimits/');
    const isCompetition = path.startsWith('competitions/');
    const isOnlineGame = path.startsWith('private/onlineGames/');
    const value = isRate
      ? (this.rateLimits.get(path) ?? null)
      : isCompetition
        ? (this.competitions.get(path) ?? null)
        : isOnlineGame
          ? (this.onlineGames.get(path) ?? null)
          : this.event;
    const version = this.versions.get(path) ?? 0;
    const headers = new Headers({ ETag: `"${version}"` });
    if (init?.method === 'PUT') {
      if (isCompetition && this.publicWriteFailures > 0) {
        this.publicWriteFailures -= 1;
        return Response.json({ error: 'temporary projection failure' }, { status: 503 });
      }
      const requested = new Headers(init.headers).get('if-match');
      if (requested !== `"${version}"`) return new Response(null, { status: 412 });
      const written = JSON.parse(String(init.body));
      if (isRate) this.rateLimits.set(path, written);
      else if (isCompetition) this.competitions.set(path, written);
      else if (isOnlineGame) this.onlineGames.set(path, written);
      else this.event = written;
      this.versions.set(path, version + 1);
      return new Response(JSON.stringify(written), {
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify(isCompetition || isOnlineGame ? firebaseJson(value) : value),
      { headers },
    );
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
  const request = (path: string, init: RequestInit = {}) =>
    new Request(`https://worker.test${path}`, {
      ...init,
      headers: { Origin: 'https://test.example', ...(init.headers ?? {}) },
    });
  const postJson = (path: string, value: unknown, headers: Record<string, string> = {}) =>
    request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(value),
    });
  return {
    firebase,
    env,
    app,
    request,
    postJson,
    advance: (ms: number) => {
      clock += ms;
    },
  };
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
    const login = await app.fetch(
      postJson('/api/auth/participant', { participantId: 'jacky', credential: '0123' }),
    );
    const token = String((await json(login)).customToken).replace('custom:', 'id-token:');
    const denied = await app.fetch(
      postJson('/api/event/draw', { expectedRound: 1 }, { authorization: `Bearer ${token}` }),
    );
    expect(denied.status).toBe(403);

    const hostLogin = await app.fetch(postJson('/api/auth/host', { credential: 'host0123' }));
    const hostToken = String((await json(hostLogin)).customToken).replace('custom:', 'id-token:');
    const notReady = await app.fetch(
      postJson('/api/event/draw', { expectedRound: 1 }, { authorization: `Bearer ${hostToken}` }),
    );
    expect(notReady.status).toBe(409);
  });

  it('marks check-in idempotently and transitions to READY at nine participants', async () => {
    const test = setup();
    for (const participant of PARTICIPANTS) {
      const login = await test.app.fetch(
        test.postJson('/api/auth/participant', {
          participantId: participant.id,
          credential: '0123',
        }),
      );
      expect(login.status).toBe(200);
    }
    const event = test.firebase.event as EventSnapshot;
    expect(event.phase).toBe('READY');
    expect(Object.keys(event.checkedIn)).toHaveLength(9);

    const token = 'id-token:participant-jacky';
    const duplicate = await test.app.fetch(
      test.postJson('/api/event/check-in', { expectedRound: 1 }, { authorization: `Bearer ${token}` }),
    );
    expect(duplicate.status).toBe(200);
    expect(Object.keys((test.firebase.event as EventSnapshot).checkedIn)).toHaveLength(9);
  });

  it('does not let a participant login that started before a new event check into the new event', async () => {
    const test = setup();
    let enteredSignIn!: () => void;
    const signInEntered = new Promise<void>((resolve) => { enteredSignIn = resolve; });
    let releaseSignIn!: () => void;
    const signInRelease = new Promise<void>((resolve) => { releaseSignIn = resolve; });
    test.firebase.signInHook = async () => {
      enteredSignIn();
      await signInRelease;
    };
    test.firebase.users.set('id-token:host-main', 'host-main');
    const staleLogin = test.app.fetch(
      test.postJson('/api/auth/participant', { participantId: 'jacky', credential: '0123' }),
    );
    await signInEntered;

    const opened = await test.app.fetch(
      test.postJson(
        '/api/event/new',
        { confirm: 'NEW_EVENT', expectedRound: 1 },
        { authorization: 'Bearer id-token:host-main' },
      ),
    );
    expect(opened.status).toBe(200);
    expect((test.firebase.event as EventSnapshot).round).toBe(2);

    releaseSignIn();
    expect((await staleLogin).status).toBe(200);
    expect((test.firebase.event as EventSnapshot).checkedIn).toEqual({});
  });

  it('accepts all nine simultaneous re-check-ins without losing a seat to CAS contention', async () => {
    const t = setup();
    for (const participant of PARTICIPANTS) t.firebase.users.set(`id-token:participant-${participant.id}`, `participant-${participant.id}`);
    const joined = await Promise.all(PARTICIPANTS.map(participant => t.app.fetch(t.postJson('/api/event/check-in', { expectedRound: 1 }, { authorization: `Bearer id-token:participant-${participant.id}` }))));
    expect(joined.map(response => response.status)).toEqual(Array(9).fill(200));
    expect((t.firebase.event as EventSnapshot).phase).toBe('READY');
    expect(Object.keys((t.firebase.event as EventSnapshot).checkedIn)).toHaveLength(9);
  });

  it('keeps shared-IP headroom for all participants, host, and a retry', async () => {
    const test = setup();
    for (const participant of PARTICIPANTS) {
      const response = await test.app.fetch(
        test.postJson('/api/auth/participant', {
          participantId: participant.id,
          credential: '0123',
        }),
      );
      expect(response.status).toBe(200);
    }
    expect(
      (await test.app.fetch(test.postJson('/api/auth/host', { credential: 'host0123' }))).status,
    ).toBe(200);
    expect(
      (
        await test.app.fetch(
          test.postJson('/api/auth/participant', { participantId: 'jacky', credential: '0123' }),
        )
      ).status,
    ).toBe(200);
  });

  it('binds the native global fetch before calling it through Worker clients', async () => {
    const test = setup();
    const originalFetch = globalThis.fetch;
    const nativeLikeFetch = function nativeLikeFetch(
      this: unknown,
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      return test.firebase.fetch(input, init);
    };
    globalThis.fetch = nativeLikeFetch as typeof fetch;
    try {
      const app = createApp(test.env, {
        adminAccessToken: async () => 'admin-token',
        mintCustomToken: async (uid) => `custom:${uid}`,
      });
      const response = await app.fetch(
        test.postJson('/api/auth/participant', { participantId: 'jacky', credential: '0123' }),
      );
      expect(response.status).toBe(200);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('performs exactly one race-safe draw and preserves assignment counts', async () => {
    const test = setup();
    for (const participant of PARTICIPANTS) {
      await test.app.fetch(
        test.postJson('/api/auth/participant', {
          participantId: participant.id,
          credential: '0123',
        }),
      );
    }
    const host = 'Bearer id-token:host-main';
    // The fake identity lookup accepts the deterministic token after a host login.
    await test.app.fetch(test.postJson('/api/auth/host', { credential: 'host0123' }));
    const [first, second] = await Promise.all([
      test.app.fetch(test.postJson('/api/event/draw', { expectedRound: 1 }, { authorization: host })),
      test.app.fetch(test.postJson('/api/event/draw', { expectedRound: 1 }, { authorization: host })),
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
    const reset = await test.app.fetch(
      test.postJson('/api/event/reset', { confirm: 'RESET', expectedRound: 1 }, host),
    );
    expect(reset.status).toBe(200);
    expect((test.firebase.event as EventSnapshot).round).toBe(2);
    const stale = await test.app.fetch(
      test.postJson('/api/event/reset', { confirm: 'RESET', expectedRound: 1 }, host),
    );
    expect(stale.status).toBe(409);
    expect((await json(stale)).error).toMatchObject({ code: 'ROUND_CONFLICT' });
  });

  it('rate limits the account/IP bucket before unbounded Firebase password attempts', async () => {
    const test = setup();
    const requests = await Promise.all(
      Array.from({ length: 6 }, () =>
        test.app.fetch(
          test.postJson('/api/auth/participant', { participantId: 'jacky', credential: '0000' }),
        ),
      ),
    );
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
    const response = await app.fetch(
      test.postJson('/api/auth/participant', { participantId: 'jacky', credential: '0123' }),
    );
    expect(response.status).toBe(200);
    const body = await json(response);
    const verified = await jwtVerify(
      String(body.customToken),
      await importSPKI(publicPem, 'RS256'),
      {
        algorithms: ['RS256'],
        audience:
          'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
        issuer: test.env.FIREBASE_CLIENT_EMAIL,
      },
    );
    expect(verified.payload.uid).toBe('participant-jacky');
    expect(verified.payload.claims).toEqual({ role: 'participant', participantId: 'jacky' });
    expect(verified.payload.role).toBeUndefined();
    expect(verified.payload.participantId).toBeUndefined();
  });

  it('uses rejection-sampled Fisher-Yates output with the exact slot multiset', () => {
    const assignments = shuffleAssignments({
      randomBytes: (length) => new Uint8Array(length).fill(7),
    });
    expect(Object.values(assignments).sort()).toEqual([...DRAW_SLOTS].sort());
    expect(Object.keys(assignments)).toEqual(PARTICIPANTS.map((participant) => participant.id));
  });
});

describe('competition Worker integration', () => {
  async function ready() {
    const test = setup();
    test.firebase.users.set('id-token:host-main', 'host-main');
    test.firebase.users.set('id-token:participant-jacky', 'participant-jacky');
    test.firebase.users.set('id-token:participant-brian', 'participant-brian');
    test.firebase.event = {
      id: 'annual-festival',
      title: 'test',
      round: 1,
      phase: 'REVEALED',
      updatedAt: 1,
      checkedIn: Object.fromEntries(PARTICIPANTS.map((p) => [p.id, { checkedInAt: 1 }])),
      draw: {
        id: 'draw-test',
        assignments: Object.fromEntries(PARTICIPANTS.map((p, i) => [p.id, DRAW_SLOTS[i]])),
        startedAt: 0,
        revealAt: 1,
      },
    };
    const post = (path: string, value: unknown, participant = false) =>
      test.app.fetch(
        test.postJson(path, value, {
          authorization: `Bearer id-token:${participant ? 'participant-jacky' : 'host-main'}`,
        }),
      );
    const postAs = (path: string, value: unknown, uid: 'jacky' | 'brian') =>
      test.app.fetch(
        test.postJson(path, value, { authorization: `Bearer id-token:participant-${uid}` }),
      );
    const start = () => post('/api/competition/start', { drawId: 'draw-test', expectedRound: 1 });
    const command = (competition: Competition, cmd: CompetitionCommand) =>
      post('/api/competition/command', {
        drawId: competition.drawId,
        expectedRound: 1,
        expectedVersion: competition.version,
        command: cmd,
      });
    return { ...test, post, postAs, start, command };
  }

  it('restricts writes to hosts, binds exactly one competition and blocks ordinary reset', async () => {
    const t = await ready();
    expect(
      (await t.post('/api/competition/start', { drawId: 'draw-test', expectedRound: 1 }, true))
        .status,
    ).toBe(403);
    const responses = await Promise.all([t.start(), t.start()]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    const a = (await responses[0].json()) as { competition: Competition };
    const b = (await responses[1].json()) as { competition: Competition };
    expect(a.competition).toEqual(b.competition);
    expect(t.firebase.competitions.size).toBe(1);
    expect((t.firebase.event as EventSnapshot).competitionId).toBe('draw-test');
    expect((await t.post('/api/event/reset', { confirm: 'RESET', expectedRound: 1 })).status).toBe(
      409,
    );
    expect(
      (
        await t.post(
          '/api/competition/command',
          {
            drawId: 'draw-test',
            expectedRound: 1,
            expectedVersion: 0,
            command: { type: 'start-next' },
          },
          true,
        )
      ).status,
    ).toBe(403);
    const read = await t.app.fetch(
      t.request('/api/competition/status?drawId=draw-test', {
        headers: { authorization: 'Bearer id-token:participant-jacky' },
      }),
    );
    expect(read.status).toBe(200);
  });

  it('opens a new event for the host while preserving active and finalized per-draw histories', async () => {
    const t = await ready();
    const initial = (await (await t.start()).json()) as { competition: Competition };
    const activeResponse = await t.command(initial.competition, { type: 'start-next' });
    expect(activeResponse.status).toBe(200);
    const activePublic = structuredClone(
      t.firebase.competitions.get('competitions/draw-test') as Competition,
    );
    const activePrivate = structuredClone(t.firebase.onlineGames.get('private/onlineGames/draw-test'));

    // A previous event may have already reached awards; it is still an
    // independent draw-keyed archive and must be left untouched as well.
    const awardsPublic = structuredClone(activePublic);
    awardsPublic.id = 'draw-awards';
    awardsPublic.drawId = 'draw-awards';
    awardsPublic.status = 'AWARDS';
    const awardsPrivate = structuredClone(activePrivate) as { competition: Competition };
    awardsPrivate.competition.id = 'draw-awards';
    awardsPrivate.competition.drawId = 'draw-awards';
    awardsPrivate.competition.status = 'AWARDS';
    t.firebase.competitions.set('competitions/draw-awards', awardsPublic);
    t.firebase.onlineGames.set('private/onlineGames/draw-awards', awardsPrivate);

    const denied = await t.post(
      '/api/event/new',
      { confirm: 'NEW_EVENT', expectedRound: 1 },
      true,
    );
    expect(denied.status).toBe(403);
    const unconfirmed = await t.post('/api/event/new', { confirm: 'NO', expectedRound: 1 });
    expect(unconfirmed.status).toBe(400);

    const opened = await t.post('/api/event/new', { confirm: 'NEW_EVENT', expectedRound: 1 });
    expect(opened.status).toBe(200);
    const event = t.firebase.event as EventSnapshot;
    expect(event).toMatchObject({
      id: 'annual-festival',
      phase: 'WAITING',
      round: 2,
      checkedIn: {},
      draw: null,
    });
    expect(event.competitionId).toBeUndefined();
    expect(t.firebase.competitions.get('competitions/draw-test')).toEqual(activePublic);
    expect(t.firebase.onlineGames.get('private/onlineGames/draw-test')).toEqual(activePrivate);
    expect(t.firebase.competitions.get('competitions/draw-awards')).toEqual(awardsPublic);
    expect(t.firebase.onlineGames.get('private/onlineGames/draw-awards')).toEqual(awardsPrivate);
  });

  it('serializes duplicate new-event requests and rejects the losing stale round', async () => {
    const t = await ready();
    const [first, second] = await Promise.all([
      t.post('/api/event/new', { confirm: 'NEW_EVENT', expectedRound: 1 }),
      t.post('/api/event/new', { confirm: 'NEW_EVENT', expectedRound: 1 }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect((t.firebase.event as EventSnapshot)).toMatchObject({
      phase: 'WAITING',
      round: 2,
      checkedIn: {},
      draw: null,
    });
    expect((t.firebase.event as EventSnapshot).competitionId).toBeUndefined();
  });

  it('rejects stale draw, check-in, competition reads, and competition writes after a new event', async () => {
    const t = await ready();
    const initial = (await (await t.start()).json()) as { competition: Competition };
    const active = (await (
      await t.command(initial.competition, { type: 'start-next' })
    ).json()) as { competition: Competition };
    const matchId = active.competition.activeMatchId!;
    const dealt = await t.post('/api/competition/deal', {
      drawId: 'draw-test',
      expectedRound: 1,
      expectedVersion: active.competition.version,
      matchId,
      roundNumber: 1,
      requestId: 'stale-event-deal',
    });
    expect(dealt.status).toBe(200);
    const dealtCompetition = ((await dealt.json()) as { competition: Competition }).competition;
    const roundId = dealtCompetition.onlineRound!.id;
    const oldPublic = structuredClone(
      t.firebase.competitions.get('competitions/draw-test') as Competition,
    );
    const oldPrivate = structuredClone(t.firebase.onlineGames.get('private/onlineGames/draw-test'));

    expect((await t.post('/api/event/new', { confirm: 'NEW_EVENT', expectedRound: 1 })).status).toBe(200);

    const staleStatus = t.app.fetch(
      t.request('/api/competition/status?drawId=draw-test', {
        headers: { authorization: 'Bearer id-token:participant-jacky' },
      }),
    );
    const staleHand = t.app.fetch(
      t.request('/api/competition/hand?drawId=draw-test', {
        headers: { authorization: 'Bearer id-token:participant-jacky' },
      }),
    );
    const responses = await Promise.all([
      t.post('/api/event/draw', { expectedRound: 1 }),
      t.post('/api/event/check-in', { expectedRound: 1 }, true),
      t.post('/api/competition/start', { drawId: 'draw-test', expectedRound: 1 }),
      t.post('/api/competition/command', {
        drawId: 'draw-test',
        expectedRound: 1,
        expectedVersion: dealtCompetition.version,
        command: { type: 'start-next' },
      }),
      t.post('/api/competition/deal', {
        drawId: 'draw-test',
        expectedRound: 1,
        expectedVersion: dealtCompetition.version,
        matchId,
        roundNumber: 1,
        requestId: 'stale-event-deal-replay',
      }),
      t.postAs(
        '/api/competition/choose',
        { drawId: 'draw-test', expectedRound: 1, roundId, pointIndex: 0 },
        'jacky',
      ),
      staleStatus,
      staleHand,
    ]);
    expect(responses.map((response) => response.status)).toEqual(Array(8).fill(409));
    expect(t.firebase.competitions.get('competitions/draw-test')).toEqual(oldPublic);
    expect(t.firebase.onlineGames.get('private/onlineGames/draw-test')).toEqual(oldPrivate);
  });

  it('requires all nine own-identity rule acknowledgements before the first match and clears them in a new event', async () => {
    const t = await ready();
    (t.firebase.event as EventSnapshot).rulesVersion = GAME_RULES_VERSION;
    (t.firebase.event as EventSnapshot).rulesRead = {};
    expect((await t.start()).status).toBe(409);
    expect((await t.post('/api/event/rules', { expectedRound: 1, rulesVersion: GAME_RULES_VERSION })).status).toBe(403);
    const first = await t.post('/api/event/rules', { expectedRound: 1, rulesVersion: GAME_RULES_VERSION, participantId: 'brian' }, true);
    expect(first.status).toBe(200);
    expect(Object.keys((t.firebase.event as EventSnapshot).rulesRead!)).toEqual(['jacky']);
    expect((await t.start()).status).toBe(409);
    for (const participant of PARTICIPANTS) t.firebase.users.set(`id-token:participant-${participant.id}`, `participant-${participant.id}`);
    const acknowledgements = await Promise.all(PARTICIPANTS.map(participant => t.app.fetch(t.postJson('/api/event/rules', { expectedRound: 1, rulesVersion: GAME_RULES_VERSION }, { authorization: `Bearer id-token:participant-${participant.id}` }))));
    expect(acknowledgements.map(response => response.status)).toEqual(Array(9).fill(200));
    expect(Object.keys((t.firebase.event as EventSnapshot).rulesRead!)).toHaveLength(9);
    expect((await t.start()).status).toBe(200);
    expect((await t.post('/api/event/new', { confirm: 'NEW_EVENT', expectedRound: 1 })).status).toBe(200);
    expect((t.firebase.event as EventSnapshot).rulesRead).toBeUndefined();
    expect((await t.post('/api/event/rules', { expectedRound: 1, rulesVersion: GAME_RULES_VERSION }, true)).status).toBe(409);
  });

  it('auto-flips, keeps the outcome secret until owner confirmation, then waits for host to start', async () => {
    const t = await ready();
    const fixture = horseDrawFixture('draw-test', 1_700_000_000_000);
    fixture.online.privateHorseDeck = [4, 1, 2, 3, 5, 6, 7, 8];
    t.firebase.event = fixture.event;
    t.firebase.competitions.set('competitions/draw-test', fixture.competition);
    t.firebase.onlineGames.set('private/onlineGames/draw-test', fixture.online);
    t.firebase.users.set('id-token:participant-winnie', 'participant-winnie');
    const horsePost = (path: string, value: unknown) => t.app.fetch(t.postJson(path, value, { authorization: 'Bearer id-token:participant-winnie' }));
    const selection = { drawId: 'draw-test', expectedRound: 1, cardIndex: 0, requestId: 'horse-reveal-selection' };
    const transition = { drawId: 'draw-test', expectedRound: 1 };
    expect((await t.post('/api/competition/horse-card', selection)).status).toBe(403);
    const drawn = await horsePost('/api/competition/horse-card', selection);
    expect(drawn.status).toBe(200);
    const drawnPublic = (await drawn.json() as { competition: Competition }).competition;
    expect(drawnPublic.status).toBe('HORSE_DRAW');
    expect(drawnPublic.horseDrawState).toMatchObject({ phase: 'DRAWN', cardIndex: 0 });
    expect(drawnPublic.horseDrawState).not.toHaveProperty('rank');
    expect(drawnPublic.horseDrawState).not.toHaveProperty('targetId');
    expect(drawnPublic.horseChallenge).toBeNull();
    expect(drawnPublic.matches.horse).toBeUndefined();
    expect(drawnPublic.audit.some(entry => entry.type === 'horse-draw')).toBe(false);
    expect(drawnPublic.horseDrawState!.revealAt! - drawnPublic.horseDrawState!.revealStartedAt!).toBe(2400);
    expect(drawnPublic.horseDrawState!.revealStartedAt! - drawnPublic.horseDrawState!.selectedAt).toBe(1000);
    // Private outcome: only the horse owner receives it.
    const outcomeOf = async (auth?: string) => {
      const response = await t.app.fetch(t.request('/api/competition/horse-outcome?drawId=draw-test', auth ? { headers: { authorization: auth } } : {}));
      return { status: response.status, body: await response.json() as { outcome: unknown } };
    };
    expect((await outcomeOf(`Bearer id-${'token'}:participant-winnie`)).body.outcome)
      .toMatchObject({ rank: 4, targetId: fixture.competition.ranking![3] });
    expect((await outcomeOf(`Bearer id-${'token'}:host-main`)).body.outcome).toBeNull();
    // Nobody can confirm early, and the host cannot start before confirmation.
    expect((await horsePost('/api/competition/horse-confirm', transition)).status).toBe(409);
    expect((await t.post('/api/competition/horse-confirm', transition)).status).toBe(403);
    expect((await t.post('/api/competition/horse-confirm', transition, true)).status).toBe(403);
    expect((await t.post('/api/competition/horse-start', transition)).status).toBe(409);
    expect((await horsePost('/api/competition/horse-start', transition)).status).toBe(403);
    t.advance(4000);
    const status = await t.app.fetch(t.request('/api/competition/status?drawId=draw-test', { headers: { authorization: `Bearer id-${'token'}:participant-winnie` } }));
    const completedReveal = (await status.json() as { competition: Competition }).competition;
    expect(completedReveal.status).toBe('HORSE_DRAW');
    expect(completedReveal.horseDrawState?.phase).toBe('REVEALED');
    expect(completedReveal.horseDrawState).not.toHaveProperty('rank');
    expect(completedReveal.horseDrawState).not.toHaveProperty('targetId');
    expect(completedReveal.activeMatchId).toBeNull();
    expect((await t.post('/api/competition/horse-start', transition)).status).toBe(409);
    const confirm = await horsePost('/api/competition/horse-confirm', transition);
    expect(confirm.status).toBe(200);
    const confirmed = (await confirm.json() as { competition: Competition }).competition;
    expect(confirmed.horseDrawState).toMatchObject({
      phase: 'CONFIRMED',
      rank: 4,
      targetId: fixture.competition.ranking![3],
    });
    expect(confirmed.horseDrawState?.confirmedAt).toBeTypeOf('number');
    const confirmReplay = await horsePost('/api/competition/horse-confirm', transition);
    expect(confirmReplay.status).toBe(200);
    expect((await confirmReplay.json() as { competition: Competition }).competition.version).toBe(confirmed.version);
    const start = await t.post('/api/competition/horse-start', transition);
    expect(start.status).toBe(200);
    const battle = (await start.json() as { competition: Competition }).competition;
    expect(battle.status).toBe('HORSE_BATTLE');
    expect(battle.horseChallenge).toMatchObject({ rank: 4, targetId: fixture.competition.ranking![3] });
    const replay = await t.post('/api/competition/horse-start', transition);
    expect(replay.status).toBe(200);
    expect((await replay.json() as { competition: Competition }).competition.version).toBe(battle.version);
    await t.post('/api/event/new', { confirm: 'NEW_EVENT', expectedRound: 1 });
    expect((await t.post('/api/competition/horse-start', transition)).status).toBe(409);
    expect((await horsePost('/api/competition/horse-confirm', transition)).status).toBe(409);
  });

  it('serializes competing writes, rejects stale versions and repairs a missing creation after claim', async () => {
    const t = await ready();
    (t.firebase.event as EventSnapshot).competitionId = 'draw-test';
    const initial = (await (await t.start()).json()) as { competition: Competition };
    const cmd: CompetitionCommand = { type: 'start-next' };
    const results = await Promise.all([
      t.command(initial.competition, cmd),
      t.command(initial.competition, cmd),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(1);
    expect((t.firebase.competitions.get('competitions/draw-test') as Competition).version).toBe(
      initial.competition.version + 1,
    );
    expect(
      (await t.post('/api/competition/start', { drawId: 'draw-test', expectedRound: 2 })).status,
    ).toBe(409);
  });

  it('rejects superseded manual round commands at the Worker boundary', async () => {
    const t = await ready();
    const initial = (await (await t.start()).json()) as { competition: Competition };
    const active = (await (
      await t.command(initial.competition, { type: 'start-next' })
    ).json()) as { competition: Competition };
    const matchId = active.competition.activeMatchId!;
    const cmd: CompetitionCommand & { scores: [number, number] } = {
      type: 'submit-round',
      matchId,
      roundNumber: 1,
      requestId: 'round-save-1',
      scores: [999, 999],
      cards: [
        { rank: 'K', suit: 'spades' },
        { rank: '2', suit: 'spades' },
        { rank: 'A', suit: 'clubs' },
        { rank: '3', suit: 'clubs' },
      ],
    };
    const responses = await Promise.all([
      t.command(active.competition, cmd),
      t.command(active.competition, cmd),
    ]);
    expect(responses.map((r) => r.status)).toEqual([400, 400]);
    const privateGame = t.firebase.onlineGames.get('private/onlineGames/draw-test') as {
      competition: Competition;
    };
    expect(privateGame.competition.version).toBe(active.competition.version);
    expect(privateGame.competition.matches[matchId].rounds).toEqual({});
  });

  it('keeps hands private and merges concurrent participant choices into one score', async () => {
    const t = await ready();
    const initial = (await (await t.start()).json()) as { competition: Competition };
    const active = (await (
      await t.command(initial.competition, { type: 'start-next' })
    ).json()) as { competition: Competition };
    const matchId = active.competition.activeMatchId!;
    const dealt = await t.post('/api/competition/deal', {
      drawId: 'draw-test',
      expectedRound: 1,
      expectedVersion: active.competition.version,
      matchId,
      roundNumber: 1,
      requestId: 'deal-1',
    });
    expect(dealt.status).toBe(200);
    const dealtBody = (await dealt.json()) as { competition: Competition };
    expect(dealtBody.competition.onlineRound?.phase).toBe('SELECTING');
    expect(JSON.stringify(dealtBody.competition)).not.toMatch(
      /hands|decks|choices|privateHorseDeck/,
    );

    const hostHand = await t.app.fetch(
      t.request('/api/competition/hand?drawId=draw-test', {
        headers: { authorization: 'Bearer id-token:host-main' },
      }),
    );
    expect(hostHand.status).toBe(200);
    expect(((await hostHand.json()) as { hand: unknown }).hand).toBeNull();
    const jackyHand = await t.app.fetch(
      t.request('/api/competition/hand?drawId=draw-test', {
        headers: { authorization: 'Bearer id-token:participant-jacky' },
      }),
    );
    const brianHand = await t.app.fetch(
      t.request('/api/competition/hand?drawId=draw-test', {
        headers: { authorization: 'Bearer id-token:participant-brian' },
      }),
    );
    expect(((await jackyHand.json()) as { hand: unknown }).hand).toMatchObject({
      roundId: `${matchId}:1`,
      cards: [{}, {}],
    });
    expect(((await brianHand.json()) as { hand: unknown }).hand).toMatchObject({
      roundId: `${matchId}:1`,
      cards: [{}, {}],
    });

    const chooseBody = {
      drawId: 'draw-test',
      expectedRound: 1,
      roundId: `${matchId}:1`,
      pointIndex: 0,
    };
    expect((await t.post('/api/competition/choose', chooseBody)).status).toBe(403);
    expect((await t.postAs('/api/competition/choose', chooseBody, 'jacky')).status).toBe(409);
    expect(
      (
        await t.post(
          '/api/competition/deal',
          {
            drawId: 'draw-test',
            expectedRound: 1,
            expectedVersion: active.competition.version,
            matchId,
            roundNumber: 1,
            requestId: 'participant-deal',
          },
          true,
        )
      ).status,
    ).toBe(403);
    t.firebase.users.set('id-token:participant-berlin', 'participant-berlin');
    const outsiderHand = await t.app.fetch(
      t.request('/api/competition/hand?drawId=draw-test', {
        headers: { authorization: 'Bearer id-token:participant-berlin' },
      }),
    );
    expect(((await outsiderHand.json()) as { hand: unknown }).hand).toBeNull();

    t.advance(2200);
    const [first, second] = await Promise.all([
      t.postAs(
        '/api/competition/choose',
        { drawId: 'draw-test', expectedRound: 1, roundId: `${matchId}:1`, pointIndex: 0 },
        'jacky',
      ),
      t.postAs(
        '/api/competition/choose',
        {
          drawId: 'draw-test',
          expectedRound: 1,
          roundId: `${matchId}:1`,
          pointIndex: 1,
          participantId: 'jacky',
        },
        'brian',
      ),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const saved = ((await second.json()) as { competition: Competition }).competition;
    expect(saved.onlineRound?.phase).toBe('REVEALED');
    expect(Object.keys(saved.matches[matchId].rounds)).toHaveLength(1);
    expect(saved.matches[matchId].rounds['1'].cards).toHaveLength(2);
    const replay = await t.postAs(
      '/api/competition/choose',
      { drawId: 'draw-test', expectedRound: 1, roundId: `${matchId}:1`, pointIndex: 1 },
      'brian',
    );
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as { competition: Competition }).competition.version).toBe(
      saved.version,
    );
  });

  it('merges three simultaneous tiebreak choices and reveals only after every actual owner completes', async () => {
    const t = await ready();
    const event = t.firebase.event as EventSnapshot;
    event.competitionId = 'draw-test';
    let competition = createCompetition(event, 1);
    for (let group = 0; group < 4; group++) {
      competition = applyCompetitionCommand(competition, { type: 'start-next' }, group * 10 + 2);
      const id = competition.activeMatchId!;
      if (group === 3)
        competition = applyCompetitionCommand(
          competition,
          {
            type: 'submit-round',
            matchId: id,
            roundNumber: 1,
            requestId: 'extra-points',
            cards: [
              { rank: '2', suit: 'spades' },
              { rank: 'Q', suit: 'hearts' },
              { rank: 'A', suit: 'clubs' },
              { rank: 'J', suit: 'diamonds' },
            ],
          },
          group * 10 + 3,
        );
      competition = applyCompetitionCommand(
        competition,
        {
          type: 'submit-round',
          matchId: id,
          roundNumber: competition.matches[id].nextRound,
          requestId: `finish-${group}`,
          cards: [
            { rank: 'K', suit: 'clubs' },
            { rank: 'K', suit: 'spades' },
            { rank: 'A', suit: 'diamonds' },
            { rank: '2', suit: 'clubs' },
          ],
        },
        group * 10 + 4,
      );
      competition = ackPending(competition, group * 10 + 5);
    }
    competition = applyCompetitionCommand(competition, { type: 'start-next' }, 45);
    const initialTotals = Object.values(competition.matches).map((match) => match.totals);
    t.firebase.onlineGames.set('private/onlineGames/draw-test', createOnlineGame(competition));
    t.firebase.competitions.set('competitions/draw-test', competition);
    const started = await t.command(competition, { type: 'start-group-tiebreak', score: 24 });
    expect(started.status).toBe(200);
    const active = ((await started.json()) as { competition: Competition }).competition;
    const groupId = active.activeTiebreakId!;
    expect(active.groupTiebreaks![groupId].players).toEqual(['jacky', 'berlin', 'jimmy']);
    const prefix: Card[] = [
      { rank: 'K', suit: 'spades' },
      { rank: 'Q', suit: 'clubs' },
      { rank: 'K', suit: 'hearts' },
      { rank: '2', suit: 'hearts' },
      { rank: '3', suit: 'spades' },
      { rank: '4', suit: 'diamonds' },
    ];
    const raw = t.firebase.onlineGames.get('private/onlineGames/draw-test') as ReturnType<
      typeof createOnlineGame
    >;
    const ranks: Card['rank'][] = [
      'A',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10',
      'J',
      'Q',
      'K',
    ];
    const suits: Card['suit'][] = ['clubs', 'diamonds', 'hearts', 'spades'];
    const prefixKeys = new Set(prefix.map((card) => `${card.rank}:${card.suit}`));
    raw.decks[groupId] = {
      cards: [
        ...prefix,
        ...suits
          .flatMap((suit) => ranks.map((rank) => ({ rank, suit })))
          .filter((card) => !prefixKeys.has(`${card.rank}:${card.suit}`)),
      ],
      shuffleNumber: 0,
    };
    const dealt = await t.post('/api/competition/deal', {
      drawId: 'draw-test',
      expectedRound: 1,
      expectedVersion: active.version,
      matchId: groupId,
      roundNumber: 1,
      requestId: 'deal-three',
    });
    expect(dealt.status).toBe(200);
    const selecting = ((await dealt.json()) as { competition: Competition }).competition;
    const roundId = selecting.onlineRound!.id;
    for (const id of ['jacky', 'berlin', 'jimmy'])
      t.firebase.users.set(`id-token:participant-${id}`, `participant-${id}`);
    const own = await t.app.fetch(
      t.request('/api/competition/hand?drawId=draw-test', {
        headers: { authorization: 'Bearer id-token:participant-berlin' },
      }),
    );
    expect(((await own.json()) as { hand: { cards: Card[] } }).hand.cards).toEqual([
      prefix[1],
      prefix[4],
    ]);
    t.advance(5000);
    const choose = (id: string) =>
      t.app.fetch(
        t.postJson(
          '/api/competition/choose',
          { drawId: 'draw-test', expectedRound: 1, roundId, pointIndex: 0, participantId: 'jacky' },
          { authorization: `Bearer id-token:participant-${id}` },
        ),
      );
    const partial = await Promise.all([choose('jacky'), choose('berlin')]);
    expect(partial.map((response) => response.status)).toEqual([200, 200]);
    const beforeLast = t.firebase.competitions.get('competitions/draw-test') as Competition;
    expect(beforeLast.onlineRound?.phase).toBe('SELECTING');
    expect(Object.keys(beforeLast.groupTiebreaks![groupId].rounds ?? {})).toHaveLength(0);
    expect(JSON.stringify(beforeLast)).not.toMatch(/hands|choices|decks/);
    const last = await choose('jimmy');
    expect(last.status).toBe(200);
    const final = ((await last.json()) as { competition: Competition }).competition;
    expect(final.onlineRound?.phase).toBe('REVEALED');
    expect(final.groupTiebreaks![groupId].buckets).toEqual([['jacky'], ['jimmy'], ['berlin']]);
    expect(Object.values(final.matches).map((match) => match.totals)).toEqual(initialTotals);
    const retry = await choose('jimmy');
    expect(retry.status).toBe(200);
    expect(((await retry.json()) as { competition: Competition }).competition.version).toBe(
      final.version,
    );
  });

  it('supports eight simultaneous participant choices without exhausting private CAS retries', async () => {
    const t = await ready();
    const event = t.firebase.event as EventSnapshot;
    event.competitionId = 'draw-test';
    let competition = createCompetition(event, 1);
    for (let index = 0; index < 4; index++) {
      competition = applyCompetitionCommand(competition, { type: 'start-next' }, index * 10 + 2);
      const id = competition.activeMatchId!;
      competition = applyCompetitionCommand(
        competition,
        {
          type: 'submit-round',
          matchId: id,
          roundNumber: 1,
          requestId: `maximum-seed-${index}`,
          cards: [
            { rank: 'K', suit: 'spades' },
            { rank: 'Q', suit: 'spades' },
            { rank: 'A', suit: 'clubs' },
            { rank: '2', suit: 'clubs' },
          ],
        },
        index * 10 + 3,
      );
      competition = ackPending(competition, index * 10 + 4);
    }
    competition = applyCompetitionCommand(competition, { type: 'start-next' }, 45);
    // Maximum-size synthetic tie group isolates the concurrent-write boundary.
    for (const match of Object.values(competition.matches)) {
      match.totals = [0, 0];
      match.scores = [0, 0];
    }
    t.firebase.onlineGames.set('private/onlineGames/draw-test', createOnlineGame(competition));
    t.firebase.competitions.set('competitions/draw-test', competition);
    const response = await t.command(competition, { type: 'start-group-tiebreak', score: 0 });
    expect(response.status).toBe(200);
    const active = ((await response.json()) as { competition: Competition }).competition;
    const groupId = active.activeTiebreakId!;
    const players = active.groupTiebreaks![groupId].players;
    expect(players).toHaveLength(8);
    const dealt = await t.post('/api/competition/deal', {
      drawId: 'draw-test',
      expectedRound: 1,
      expectedVersion: active.version,
      matchId: groupId,
      roundNumber: 1,
      requestId: 'deal-eight',
    });
    expect(dealt.status).toBe(200);
    const selecting = ((await dealt.json()) as { competition: Competition }).competition;
    const roundId = selecting.onlineRound!.id;
    expect(selecting.onlineRound!.deckRemaining).toBe(36);
    t.advance(9000);
    for (const id of players)
      t.firebase.users.set(`id-token:participant-${id}`, `participant-${id}`);
    const responses = await Promise.all(
      players.map((id) =>
        t.app.fetch(
          t.postJson(
            '/api/competition/choose',
            { drawId: 'draw-test', expectedRound: 1, roundId, pointIndex: 0 },
            { authorization: `Bearer id-token:participant-${id}` },
          ),
        ),
      ),
    );
    expect(responses.map((item) => item.status)).toEqual(Array(8).fill(200));
    const final = t.firebase.competitions.get('competitions/draw-test') as Competition;
    expect(final.onlineRound?.phase).toBe('REVEALED');
    expect(Object.values(final.onlineRound?.ready ?? {})).toHaveLength(8);
    expect(Object.keys(final.groupTiebreaks![groupId].rounds)).toHaveLength(1);
    expect(
      Object.values(final.matches).every((match) => match.totals.every((value) => value === 0)),
    ).toBe(true);
  });

  it('keeps a private update when projection publication fails and repairs it on status', async () => {
    const t = await ready();
    const initial = (await (await t.start()).json()) as { competition: Competition };
    const active = (await (
      await t.command(initial.competition, { type: 'start-next' })
    ).json()) as { competition: Competition };
    const matchId = active.competition.activeMatchId!;
    t.firebase.publicWriteFailures = 1;
    const dealt = await t.post('/api/competition/deal', {
      drawId: 'draw-test',
      expectedRound: 1,
      expectedVersion: active.competition.version,
      matchId,
      roundNumber: 1,
      requestId: 'projection-failure-deal',
    });
    expect(dealt.status).toBe(200);
    expect(
      (t.firebase.onlineGames.get('private/onlineGames/draw-test') as { competition: Competition })
        .competition.version,
    ).toBe(active.competition.version + 1);
    expect((t.firebase.competitions.get('competitions/draw-test') as Competition).version).toBe(
      active.competition.version,
    );
    const repaired = await t.app.fetch(
      t.request('/api/competition/status?drawId=draw-test', {
        headers: { authorization: 'Bearer id-token:participant-jacky' },
      }),
    );
    expect(repaired.status).toBe(200);
    expect((t.firebase.competitions.get('competitions/draw-test') as Competition).version).toBe(
      active.competition.version + 1,
    );
  });

  it('lets only the two players acknowledge a result before the host advances', async () => {
    const t = await ready();
    const event = t.firebase.event as EventSnapshot;
    event.competitionId = 'draw-test';
    let competition = createCompetition(event, 1);
    competition = applyCompetitionCommand(competition, { type: 'start-next' }, 2);
    competition = applyCompetitionCommand(
      competition,
      {
        type: 'submit-round',
        matchId: 'preliminary:bear',
        roundNumber: 1,
        requestId: 'ack-seed',
        cards: [
          { rank: 'K', suit: 'spades' },
          { rank: '2', suit: 'hearts' },
          { rank: 'A', suit: 'clubs' },
          { rank: '3', suit: 'diamonds' },
        ],
      },
      3,
    );
    t.firebase.onlineGames.set('private/onlineGames/draw-test', createOnlineGame(competition));
    t.firebase.competitions.set('competitions/draw-test', competition);
    const ackBody = { drawId: 'draw-test', expectedRound: 1, matchId: 'preliminary:bear' };

    // Host and non-players cannot acknowledge.
    expect((await t.post('/api/competition/match-ack', ackBody)).status).toBe(403);
    t.firebase.users.set('id-token:participant-winnie', 'participant-winnie');
    const spectator = await t.app.fetch(
      t.postJson('/api/competition/match-ack', ackBody, {
        authorization: 'Bearer id-token:participant-winnie',
      }),
    );
    expect(spectator.status).toBe(409);

    const first = await t.postAs('/api/competition/match-ack', ackBody, 'jacky');
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { competition: Competition };
    expect(Object.keys(firstBody.competition.matches['preliminary:bear'].resultAck ?? {})).toEqual([
      'jacky',
    ]);
    // Idempotent repeat keeps the same version.
    const repeat = await t.postAs('/api/competition/match-ack', ackBody, 'jacky');
    expect(((await repeat.json()) as { competition: Competition }).competition.version).toBe(
      firstBody.competition.version,
    );
    // Host cannot advance at 1/2 without force.
    expect((await t.command(firstBody.competition, { type: 'start-next' })).status).toBe(409);

    const second = await t.postAs('/api/competition/match-ack', ackBody, 'brian');
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { competition: Competition };
    expect(
      Object.keys(secondBody.competition.matches['preliminary:bear'].resultAck ?? {}).sort(),
    ).toEqual(['brian', 'jacky']);
    const advanced = await t.command(secondBody.competition, { type: 'start-next' });
    expect(advanced.status).toBe(200);
    expect(
      ((await advanced.json()) as { competition: Competition }).competition.activeMatchId,
    ).toBe('preliminary:carp');
  });

  it('cannot race a reset into leaving a competition bound to a different draw', async () => {
    const t = await ready();
    const [start, reset] = await Promise.all([
      t.start(),
      t.post('/api/event/reset', { confirm: 'RESET', expectedRound: 1 }),
    ]);
    expect([start.status, reset.status].sort()).toEqual([200, 409]);
    const event = t.firebase.event as EventSnapshot;
    if (start.status === 200) {
      expect(event.competitionId).toBe('draw-test');
      expect(event.round).toBe(1);
    } else {
      expect(event.draw).toBeNull();
      expect(t.firebase.competitions.size).toBe(0);
    }
  });
});
