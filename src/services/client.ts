import { initializeApp } from 'firebase/app';
import { browserSessionPersistence, initializeAuth, onAuthStateChanged, signInWithCustomToken, signOut } from 'firebase/auth';
import { getDatabase, onValue, ref } from 'firebase/database';
import { checkedInCount, GAME_RULES_VERSION, initialEvent, isParticipantId, PARTICIPANTS, type EventSnapshot, type ParticipantId, type Role, type Session } from '../../shared/domain';
import { normalizeCompetition, type Competition, type CompetitionCommand } from '../../shared/competition';
import type { HorseOutcome, OwnHand } from '../../shared/online-game';
import type { GameClient } from './game-client';
import { DemoGameClient } from './demo';
import { acceptsSnapshot } from './event-order';

const settings = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};
const apiUrl = import.meta.env.VITE_API_BASE_URL?.replace(/\/$/, '');

// Firebase's session persistence is tab-scoped, but an auth state restored by
// the SDK is still not enough to identify which login this tab intended to
// keep. Store that expectation separately so a stale/foreign auth state can
// never be adopted as the current application session.
const TAB_IDENTITY_KEY = 'festival:live:auth-uid:v1';
const IDENTITY_CHANGED_MESSAGE = '登入身份已變更，請重新登入。';

function identityChangedError(): Error {
  return new Error(IDENTITY_CHANGED_MESSAGE);
}

function pendingEvent(now = Date.now()): EventSnapshot {
  // round 0 is deliberately not a server event. It prevents an action from
  // using the public pre-login round (or the old initialEvent round) before an
  // authenticated /api/event/status snapshot has confirmed this tab's round.
  return { ...initialEvent(now), round: 0 };
}

class UnconfiguredClient implements GameClient {
  readonly mode = 'unconfigured' as const;
  getSession = async () => null;
  login = async (): Promise<Session> => { throw new Error('活動尚未開放，請聯絡主持人。'); };
  logout = async () => {};
  watchEvent(onSnapshot: (event: EventSnapshot) => void) { onSnapshot(initialEvent()); return () => {}; }
  watchCompetition(_drawId: string, onSnapshot: (competition: Competition | null) => void) { onSnapshot(null); return () => {}; }
  draw = async (): Promise<EventSnapshot> => { throw new Error('活動尚未開放。'); };
  checkIn = this.draw;
  acknowledgeRules = this.draw;
  reset = this.draw;
  startCompetition = async (_event: EventSnapshot): Promise<Competition> => { throw new Error('活動尚未開放。'); };
  competitionCommand = async (_competition: Competition, _command: CompetitionCommand): Promise<Competition> => { throw new Error('活動尚未開放。'); };
  dealRound = async (): Promise<Competition> => { throw new Error('活動尚未開放。'); };
  getOwnHand = async (): Promise<OwnHand | null> => null;
  completeHand = this.dealRound;
  acknowledgeMatchResult = this.dealRound;
  drawHorseCard = this.dealRound;
  confirmHorseChallenge = this.dealRound;
  getHorseOutcome = async (): Promise<HorseOutcome | null> => null;
  startHorseBattle = this.dealRound;
  serverNow = () => Date.now();
}

class FirebaseGameClient implements GameClient {
  readonly mode = 'live' as const;
  private app = initializeApp(settings, 'festival-tab-session-v1');
  // Do not use getAuth() + setPersistence(browserLocalPersistence) here. The
  // default/local Firebase auth store is shared by tabs and can restore the
  // last account that signed in elsewhere before this tab gets a chance to
  // establish its own identity. A named app also isolates this persistence
  // namespace from legacy builds that used the default app/local store.
  private auth = initializeAuth(this.app, { persistence: browserSessionPersistence });
  private database = getDatabase(this.app);
  private offset = 0;
  private currentEvent = pendingEvent(0);
  private eventStatusUid: string | undefined;
  private eventStatusPromise: Promise<EventSnapshot> | undefined;
  private eventStatusPromiseUid: string | undefined;
  private authTransition = false;
  private fallbackTabUid: string | null = null;

  serverNow = () => Date.now() + this.offset;

  private tabUid(): string | null {
    try {
      if (typeof sessionStorage !== 'undefined') return sessionStorage.getItem(TAB_IDENTITY_KEY);
    } catch {
      // A blocked storage implementation should not make the fallback less
      // safe: this instance-local value still prevents adopting a new user.
    }
    return this.fallbackTabUid;
  }

  private setTabUid(uid: string) {
    this.fallbackTabUid = uid;
    try { sessionStorage.setItem(TAB_IDENTITY_KEY, uid); } catch { /* use the instance fallback */ }
  }

  private clearTabUid() {
    this.fallbackTabUid = null;
    try { sessionStorage.removeItem(TAB_IDENTITY_KEY); } catch { /* already cleared in memory */ }
  }

  private resetEventState() {
    this.currentEvent = pendingEvent();
    this.eventStatusUid = undefined;
    this.eventStatusPromise = undefined;
    this.eventStatusPromiseUid = undefined;
  }

  private authenticatedUid(): string {
    const uid = this.auth.currentUser?.uid;
    const expectedUid = this.tabUid();
    if (!uid) {
      if (expectedUid) throw identityChangedError();
      throw new Error('請先登入，再繼續操作。');
    }
    if (!expectedUid || expectedUid !== uid) throw identityChangedError();
    return uid;
  }

  private assertCurrentUid(uid: string) {
    if (this.auth.currentUser?.uid !== uid || this.tabUid() !== uid) throw identityChangedError();
  }

  /**
   * Fetch a server-authoritative event once per authenticated identity. Writes
   * wait for this promise when the realtime listener has not yet delivered a
   * confirmed status snapshot. The request's caller-provided round is never
   * replaced with the fetched round.
   */
  private async authenticatedEvent(): Promise<EventSnapshot> {
    await this.auth.authStateReady();
    const uid = this.authenticatedUid();
    if (this.eventStatusUid === uid && this.currentEvent.round >= 1) return this.currentEvent;

    if (!this.eventStatusPromise || this.eventStatusPromiseUid !== uid) {
      this.eventStatusPromiseUid = uid;
      const promise = this.request<{ event: EventSnapshot }>('/api/event/status').then((response) => {
        this.assertCurrentUid(uid);
        const incoming = normalizeEvent(response.event);
        if (acceptsSnapshot(this.currentEvent, incoming)) this.currentEvent = incoming;
        this.eventStatusUid = uid;
        return this.currentEvent;
      });
      this.eventStatusPromise = promise;
      void promise.then(() => {
        if (this.eventStatusPromise === promise) {
          this.eventStatusPromise = undefined;
          this.eventStatusPromiseUid = undefined;
        }
      }, () => {
        if (this.eventStatusPromise === promise) {
          this.eventStatusPromise = undefined;
          this.eventStatusPromiseUid = undefined;
        }
      });
    }

    await this.eventStatusPromise;
    this.assertCurrentUid(uid);
    if (this.eventStatusUid !== uid || this.currentEvent.round < 1) throw new Error('活動狀態尚未同步，請重新整理後再試。');
    return this.currentEvent;
  }

  private async request<T>(path: string, body?: unknown, needsAuth = true): Promise<T> {
    const started = Date.now();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    let requestUid: string | undefined;
    if (needsAuth) {
      await this.auth.authStateReady();
      requestUid = this.authenticatedUid();
      const user = this.auth.currentUser;
      if (!user) throw identityChangedError();
      headers.Authorization = `Bearer ${await user.getIdToken()}`;
      // The auth state can change while Firebase refreshes/returns the token.
      // Do not send a request carrying the old user's token after that point.
      if (requestUid !== this.auth.currentUser?.uid || this.tabUid() !== requestUid) throw identityChangedError();
    }
    let response: Response;
    try {
      response = await fetch(`${apiUrl}${path}`, {
        method: body === undefined ? 'GET' : 'POST', headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
    } catch { throw new Error('暫時連不上活動，請確認網路後再試一次。'); }
    const data = await response.json().catch(() => ({})) as { error?: { message?: string }; serverTime?: number };
    if (needsAuth) {
      if (requestUid !== this.auth.currentUser?.uid || this.tabUid() !== requestUid) throw identityChangedError();
    }
    if (!response.ok) throw new Error(data.error?.message || '操作未完成，請稍後再試。');
    if (typeof data.serverTime === 'number') this.offset = data.serverTime - (started + Date.now()) / 2;
    return data as T;
  }

  async getSession(): Promise<Session | null> {
    await this.auth.authStateReady();
    if (!this.auth.currentUser) {
      if (this.tabUid()) throw identityChangedError();
      return null;
    }
    this.authenticatedUid();
    return (await this.request<{ session: Session }>('/api/session')).session;
  }

  async login(role: Role, participantId: ParticipantId | undefined, credential: string): Promise<Session> {
    this.authTransition = true;
    try {
      const data = await this.request<{ customToken: string; session: Session }>(`/api/auth/${role}`, { participantId, credential }, false);
      const signedIn = await signInWithCustomToken(this.auth, data.customToken);
      const uid = signedIn.user.uid;
      this.setTabUid(uid);
      this.assertCurrentUid(uid);
      return data.session;
    } finally {
      this.authTransition = false;
    }
  }

  async logout() {
    this.authTransition = true;
    try {
      await signOut(this.auth);
      this.clearTabUid();
      this.resetEventState();
    } finally {
      this.authTransition = false;
    }
  }

  watchEvent(onSnapshot: (event: EventSnapshot) => void, onError?: (error: Error) => void): () => void {
    let stopData = () => {};
    let stopClock = () => {};
    let revealTimer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let generation = 0;
    const deliver = (event: EventSnapshot) => {
      if (closed) return;
      if (!acceptsSnapshot(this.currentEvent, event)) return;
      this.currentEvent = event;
      onSnapshot(event);
      clearTimeout(revealTimer);
      if (event.phase === 'DRAWING' && event.draw) {
        // Any authenticated viewer can finalize the already locked result.
        revealTimer = setTimeout(() => {
          void this.request<{ event: EventSnapshot }>('/api/event/status').then((r) => {
            const incoming = normalizeEvent(r.event);
            if (!closed && acceptsSnapshot(this.currentEvent, incoming)) { this.currentEvent = incoming; onSnapshot(this.currentEvent); }
          }).catch((e: Error) => onError?.(e));
        }, Math.max(0, event.draw.revealAt - this.serverNow()) + 250);
      }
    };
    const stopAuth = onAuthStateChanged(this.auth, (user) => {
      const authGeneration = ++generation;
      stopData(); stopClock(); clearTimeout(revealTimer);
      if (closed) return;
      this.resetEventState();
      // Login/logout callbacks can run before the tab identity marker is
      // written/cleared. Do not briefly subscribe as the wrong user (or as a
      // public viewer) during that transition; App will resubscribe after the
      // operation updates its session state.
      if (this.authTransition) return;
      if (user) {
        if (this.auth.currentUser?.uid !== user.uid || this.tabUid() !== user.uid) {
          onError?.(identityChangedError());
          return;
        }
        const userUid = user.uid;
        stopClock = onValue(ref(this.database, '.info/serverTimeOffset'), (snap) => {
          if (typeof snap.val() === 'number') this.offset = snap.val() as number;
        });
        stopData = onValue(ref(this.database, 'events/annual-festival'), (snap) => {
          if (authGeneration === generation && this.auth.currentUser?.uid === userUid && this.tabUid() === userUid) deliver(normalizeEvent(snap.val()));
        }, (error) => {
          if (authGeneration !== generation || this.auth.currentUser?.uid !== userUid || this.tabUid() !== userUid) return;
          onError?.(new Error(('code' in error && error.code === 'PERMISSION_DENIED') ? '登入已失效，請重新登入。' : '連線暫時中斷，正在等待重新連線。'));
        });
        void this.authenticatedEvent().then((event) => {
          if (!closed && authGeneration === generation && this.auth.currentUser?.uid === userUid && this.tabUid() === userUid) deliver(event);
        }).catch((e: Error) => {
          if (!closed && authGeneration === generation && this.auth.currentUser?.uid === userUid && this.tabUid() === userUid) onError?.(e);
        });
      } else {
        if (this.tabUid()) {
          onError?.(identityChangedError());
          return;
        }
        stopData = onValue(ref(this.database, 'events/annual-festival/checkedIn'), (snap) => {
          const event = initialEvent();
          event.checkedIn = (snap.val() || {}) as EventSnapshot['checkedIn'];
          event.phase = checkedInCount(event) === 9 ? 'READY' : 'WAITING';
          if (authGeneration === generation && !this.tabUid()) deliver(event);
        }, () => {
          if (authGeneration === generation && !this.tabUid()) onError?.(new Error('暫時無法取得入座進度，請稍後重試。'));
        });
      }
    });
    return () => { closed = true; generation++; stopAuth(); stopData(); stopClock(); clearTimeout(revealTimer); };
  }

  watchCompetition(
    drawId: string,
    onSnapshot: (competition: Competition | null) => void,
    onError?: (error: Error) => void,
  ): () => void {
    let stopData = () => {};
    let stopRecovery = () => {};
    let closed = false;
    let generation = 0;
    let current: Competition | null = null;
    let horseRevealTimer: ReturnType<typeof setTimeout> | undefined;
    let recoverHorseReveal = () => {};

    if (!isCompetitionDrawId(drawId)) {
      onSnapshot(null);
      onError?.(new Error('分組識別碼格式不正確。'));
      return () => { closed = true; generation++; };
    }

    const deliver = (incoming: Competition | null, authGeneration: number, allowMissing = true) => {
      if (closed || authGeneration !== generation) return;
      if (incoming && (incoming.drawId !== drawId || !isCompetitionDrawId(incoming.drawId))) return;
      // A late status response with no node must not erase a newer realtime
      // snapshot.  A realtime null is still allowed to clear the subscription.
      if (!incoming && !allowMissing && current) return;
      if (incoming && current && incoming.version < current.version) return;
      current = incoming;
      onSnapshot(incoming);
      clearTimeout(horseRevealTimer);
      const horseState = incoming?.horseDrawState;
      if (horseState && (horseState.phase === 'DRAWN' || horseState.phase === 'FLIPPING')) {
        const nextAt = horseState.phase === 'DRAWN' ? horseState.revealStartedAt : horseState.revealAt;
        if (nextAt) horseRevealTimer = setTimeout(() => recoverHorseReveal(), Math.max(0, nextAt - this.serverNow()) + 50);
      }
    };

    const stopAuth = onAuthStateChanged(this.auth, (user) => {
      const authGeneration = ++generation;
      stopData();
      stopRecovery();
      clearTimeout(horseRevealTimer);
      recoverHorseReveal = () => {};
      if (closed) return;
      current = null;
      if (this.authTransition) return;
      if (!user) {
        if (this.tabUid()) {
          onSnapshot(null);
          onError?.(identityChangedError());
          return;
        }
        onSnapshot(null);
        return;
      }

      const userUid = user.uid;
      if (this.auth.currentUser?.uid !== userUid || this.tabUid() !== userUid) {
        onSnapshot(null);
        onError?.(identityChangedError());
        return;
      }
      stopData = onValue(
        ref(this.database, `competitions/${drawId}`),
        (snap) => {
          if (authGeneration !== generation || this.auth.currentUser?.uid !== userUid || this.tabUid() !== userUid) return;
          deliver(normalizeCompetition(snap.val()), authGeneration);
        },
        (error) => {
          if (closed || authGeneration !== generation || this.auth.currentUser?.uid !== userUid || this.tabUid() !== userUid) return;
          onError?.(new Error(('code' in error && error.code === 'PERMISSION_DENIED') ? '登入已失效，請重新登入。' : '競賽同步中斷，正在等待重新連線。'));
        },
      );

      // Realtime Database is the live source.  The status request covers the
      // initial permission/cache gap and also lets the Worker finalize a
      // response that arrived before the listener was attached.
      let recovering = false;
      const recover = async (initial = false) => {
        if (closed || authGeneration !== generation || this.auth.currentUser?.uid !== userUid || this.tabUid() !== userUid || recovering) return;
        if (!initial && (document.visibilityState === 'hidden' || current?.status === 'AWARDS')) return;
        recovering = true;
        try {
          const response = await this.request<{ competition: unknown }>(`/api/competition/status?drawId=${encodeURIComponent(drawId)}`);
          if (closed || authGeneration !== generation || this.auth.currentUser?.uid !== userUid || this.tabUid() !== userUid) return;
          deliver(normalizeCompetition(response.competition), authGeneration, false);
        } catch (error) {
          if (initial && !closed && authGeneration === generation && this.auth.currentUser?.uid === userUid && this.tabUid() === userUid)
            onError?.(error instanceof Error ? error : new Error('競賽資料暫時無法取得，請稍後再試。'));
        } finally {
          recovering = false;
        }
      };
      recoverHorseReveal = () => { void recover(); };
      void recover(true);
      // A private commit may succeed while publication to the public node
      // fails. Recover without requiring players to reload the waiting screen.
      const recoveryTimer = window.setInterval(() => void recover(), 10_000);
      const onReturn = () => void recover();
      document.addEventListener('visibilitychange', onReturn);
      window.addEventListener('online', onReturn);
      stopRecovery = () => {
        window.clearInterval(recoveryTimer);
        clearTimeout(horseRevealTimer);
        document.removeEventListener('visibilitychange', onReturn);
        window.removeEventListener('online', onReturn);
      };
    });

    return () => {
      closed = true;
      generation++;
      stopAuth();
      stopData();
      stopRecovery();
      clearTimeout(horseRevealTimer);
    };
  }

  private requiredRound(expectedRound: number | undefined): number {
    if (!Number.isInteger(expectedRound) || (expectedRound as number) < 1) {
      throw new Error('請提供活動場次，重新整理後再試。');
    }
    return expectedRound as number;
  }

  async draw(expectedRound?: number) {
    const requestedRound = this.requiredRound(expectedRound);
    await this.authenticatedEvent();
    // Keep the UI-observed round exactly as supplied. If another tab reset the
    // event while this click was in flight, the Worker must reject this stale
    // request; never retry it against a different round automatically.
    const data = await this.request<{ event: EventSnapshot }>('/api/event/draw', { expectedRound: requestedRound });
    const event = normalizeEvent(data.event);
    if (acceptsSnapshot(this.currentEvent, event)) this.currentEvent = event;
    return this.currentEvent;
  }

  async checkIn(expectedRound?: number) {
    const requestedRound = this.requiredRound(expectedRound);
    await this.authenticatedEvent();
    // See draw(): this is intentionally not rewritten to currentEvent.round.
    const data = await this.request<{ event: EventSnapshot }>('/api/event/check-in', { expectedRound: requestedRound });
    const event = normalizeEvent(data.event);
    if (acceptsSnapshot(this.currentEvent, event)) this.currentEvent = event;
    return this.currentEvent;
  }

  async acknowledgeRules(expectedRound: number) {
    const requestedRound = this.requiredRound(expectedRound);
    await this.authenticatedEvent();
    const data = await this.request<{ event: EventSnapshot }>('/api/event/rules', { expectedRound: requestedRound, rulesVersion: GAME_RULES_VERSION });
    const event = normalizeEvent(data.event);
    if (acceptsSnapshot(this.currentEvent, event)) this.currentEvent = event;
    return this.currentEvent;
  }

  async reset(expectedRound: number) {
    const data = await this.request<{ event: EventSnapshot }>('/api/event/new', { confirm: 'NEW_EVENT', expectedRound });
    const event = normalizeEvent(data.event);
    if (acceptsSnapshot(this.currentEvent, event)) this.currentEvent = event;
    return this.currentEvent;
  }

  async startCompetition(event: EventSnapshot): Promise<Competition> {
    const drawId = event.draw?.id;
    if (!drawId || !isCompetitionDrawId(drawId)) throw new Error('目前沒有可開始的分組。');
    const data = await this.request<{ competition: unknown }>('/api/competition/start', {
      drawId,
      expectedRound: event.round,
    });
    const competition = normalizeCompetition(data.competition);
    if (!competition || competition.drawId !== drawId || competition.eventRound !== event.round) {
      throw new Error('競賽資料格式無效，請重新整理後再試。');
    }
    return competition;
  }

  async competitionCommand(competition: Competition, command: CompetitionCommand): Promise<Competition> {
    if (!isCompetitionDrawId(competition.drawId)) throw new Error('分組識別碼格式不正確。');
    const data = await this.request<{ competition: unknown }>('/api/competition/command', {
      drawId: competition.drawId,
      expectedRound: competition.eventRound,
      expectedVersion: competition.version,
      command,
    });
    const next = normalizeCompetition(data.competition);
    if (!next || next.drawId !== competition.drawId || next.eventRound !== competition.eventRound) {
      throw new Error('競賽資料格式無效，請重新整理後再試。');
    }
    return next;
  }

  async dealRound(competition: Competition, requestId: string): Promise<Competition> {
    const matchId = competition.activeTiebreakId ?? competition.activeMatchId;
    const match = matchId ? competition.groupTiebreaks?.[matchId] ?? competition.matches[matchId] : null;
    if (!matchId || !match) throw new Error('目前沒有可發牌的對決。');
    const data = await this.request<{competition: unknown}>('/api/competition/deal', {
      drawId: competition.drawId, expectedRound: competition.eventRound,
      expectedVersion: competition.version, matchId, roundNumber: match.nextRound, requestId,
    });
    return this.checkedCompetition(data.competition, competition);
  }

  async getOwnHand(drawId: string): Promise<OwnHand | null> {
    if (!isCompetitionDrawId(drawId)) throw new Error('分組識別碼格式不正確。');
    return (await this.request<{hand: OwnHand | null}>(`/api/competition/hand?drawId=${encodeURIComponent(drawId)}`)).hand;
  }

  async completeHand(competition: Competition, roundId: string, pointIndex: 0 | 1): Promise<Competition> {
    const data = await this.request<{competition: unknown}>('/api/competition/choose', {
      drawId: competition.drawId, expectedRound: competition.eventRound, roundId, pointIndex,
    });
    return this.checkedCompetition(data.competition, competition);
  }

  async acknowledgeMatchResult(competition: Competition, matchId: string): Promise<Competition> {
    const data = await this.request<{competition: unknown}>('/api/competition/match-ack', {
      drawId: competition.drawId, expectedRound: competition.eventRound, matchId,
    });
    return this.checkedCompetition(data.competition, competition);
  }

  async drawHorseCard(competition: Competition, cardIndex: number, requestId: string): Promise<Competition> {
    const data = await this.request<{competition: unknown}>('/api/competition/horse-card', {
      drawId: competition.drawId, expectedRound: competition.eventRound, cardIndex, requestId,
    });
    return this.checkedCompetition(data.competition, competition);
  }

  async confirmHorseChallenge(competition: Competition): Promise<Competition> {
    const data = await this.request<{ competition: unknown }>('/api/competition/horse-confirm', {
      drawId: competition.drawId, expectedRound: competition.eventRound,
    });
    return this.checkedCompetition(data.competition, competition);
  }

  async getHorseOutcome(drawId: string): Promise<HorseOutcome | null> {
    if (!isCompetitionDrawId(drawId)) throw new Error('分組識別碼格式不正確。');
    return (await this.request<{ outcome: HorseOutcome | null }>(`/api/competition/horse-outcome?drawId=${encodeURIComponent(drawId)}`)).outcome;
  }

  async startHorseBattle(competition: Competition): Promise<Competition> {
    const data = await this.request<{ competition: unknown }>('/api/competition/horse-start', {
      drawId: competition.drawId, expectedRound: competition.eventRound,
    });
    return this.checkedCompetition(data.competition, competition);
  }

  private checkedCompetition(raw: unknown, expected: Competition): Competition {
    const next = normalizeCompetition(raw);
    if (!next || next.drawId !== expected.drawId || next.eventRound !== expected.eventRound) throw new Error('競賽資料格式無效，請重新整理後再試。');
    return next;
  }
}

function isCompetitionDrawId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,100}$/.test(value);
}

export function normalizeEvent(raw: unknown): EventSnapshot {
  const event = initialEvent();
  if (!raw || typeof raw !== 'object') return event;
  const data = raw as Partial<EventSnapshot>;
  return { ...event, ...data, checkedIn: data.checkedIn || {}, draw: data.draw || null };
}

let singleton: GameClient | undefined;
export function createGameClient(): GameClient {
  if (singleton) return singleton;
  if (new URLSearchParams(window.location.search).get('demo') === '1') singleton = new DemoGameClient();
  else if (settings.apiKey && settings.databaseURL && settings.projectId && settings.appId && apiUrl) singleton = new FirebaseGameClient();
  else singleton = new UnconfiguredClient();
  return singleton;
}
