import { initializeApp } from 'firebase/app';
import { browserLocalPersistence, getAuth, onAuthStateChanged, setPersistence, signInWithCustomToken, signOut } from 'firebase/auth';
import { getDatabase, onValue, ref } from 'firebase/database';
import { checkedInCount, initialEvent, isParticipantId, PARTICIPANTS, type EventSnapshot, type ParticipantId, type Role, type Session } from '../../shared/domain';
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

class UnconfiguredClient implements GameClient {
  readonly mode = 'unconfigured' as const;
  getSession = async () => null;
  login = async (): Promise<Session> => { throw new Error('活動尚未開放，請聯絡主持人。'); };
  logout = async () => {};
  watchEvent(onSnapshot: (event: EventSnapshot) => void) { onSnapshot(initialEvent()); return () => {}; }
  draw = async (): Promise<EventSnapshot> => { throw new Error('活動尚未開放。'); };
  checkIn = this.draw;
  reset = this.draw;
  serverNow = () => Date.now();
}

class FirebaseGameClient implements GameClient {
  readonly mode = 'live' as const;
  private app = initializeApp(settings);
  private auth = getAuth(this.app);
  private database = getDatabase(this.app);
  private persistence = setPersistence(this.auth, browserLocalPersistence);
  private offset = 0;
  private currentEvent = initialEvent(0);

  serverNow = () => Date.now() + this.offset;

  private async request<T>(path: string, body?: unknown, needsAuth = true): Promise<T> {
    const started = Date.now();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    let requestUid: string | undefined;
    if (needsAuth) {
      await this.auth.authStateReady();
      if (!this.auth.currentUser) throw new Error('請先登入，再繼續操作。');
      requestUid = this.auth.currentUser.uid;
      headers.Authorization = `Bearer ${await this.auth.currentUser.getIdToken()}`;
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
    if (needsAuth && requestUid !== this.auth.currentUser?.uid) throw new Error('登入身份已變更，請重新操作。');
    if (!response.ok) throw new Error(data.error?.message || '操作未完成，請稍後再試。');
    if (typeof data.serverTime === 'number') this.offset = data.serverTime - (started + Date.now()) / 2;
    return data as T;
  }

  async getSession(): Promise<Session | null> {
    await this.persistence;
    await this.auth.authStateReady();
    if (!this.auth.currentUser) return null;
    return (await this.request<{ session: Session }>('/api/session')).session;
  }

  async login(role: Role, participantId: ParticipantId | undefined, credential: string): Promise<Session> {
    await this.persistence;
    const data = await this.request<{ customToken: string; session: Session }>(`/api/auth/${role}`, { participantId, credential }, false);
    await signInWithCustomToken(this.auth, data.customToken);
    return data.session;
  }

  async logout() { await signOut(this.auth); }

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
      this.currentEvent = initialEvent(0);
      if (user) {
        stopClock = onValue(ref(this.database, '.info/serverTimeOffset'), (snap) => {
          if (typeof snap.val() === 'number') this.offset = snap.val() as number;
        });
        stopData = onValue(ref(this.database, 'events/annual-festival'), (snap) => {
          if (authGeneration === generation) deliver(normalizeEvent(snap.val()));
        }, (error) => onError?.(new Error(('code' in error && error.code === 'PERMISSION_DENIED') ? '登入已失效，請重新登入。' : '連線暫時中斷，正在等待重新連線。')));
        void this.request<{ event: EventSnapshot }>('/api/event/status').then((r) => { if (authGeneration === generation) deliver(normalizeEvent(r.event)); }).catch((e: Error) => { if (!closed && authGeneration === generation) onError?.(e); });
      } else {
        stopData = onValue(ref(this.database, 'events/annual-festival/checkedIn'), (snap) => {
          const event = initialEvent();
          event.checkedIn = (snap.val() || {}) as EventSnapshot['checkedIn'];
          event.phase = checkedInCount(event) === 9 ? 'READY' : 'WAITING';
          if (authGeneration === generation) deliver(event);
        }, () => onError?.(new Error('暫時無法取得入座進度，請稍後重試。')));
      }
    });
    return () => { closed = true; generation++; stopAuth(); stopData(); stopClock(); clearTimeout(revealTimer); };
  }

  async draw() {
    const data = await this.request<{ event: EventSnapshot }>('/api/event/draw', {});
    const event = normalizeEvent(data.event);
    if (acceptsSnapshot(this.currentEvent, event)) this.currentEvent = event;
    return this.currentEvent;
  }

  async checkIn() {
    const data = await this.request<{ event: EventSnapshot }>('/api/event/check-in', {});
    const event = normalizeEvent(data.event);
    if (acceptsSnapshot(this.currentEvent, event)) this.currentEvent = event;
    return this.currentEvent;
  }

  async reset() {
    const data = await this.request<{ event: EventSnapshot }>('/api/event/reset', { confirm: 'RESET', expectedRound: this.currentEvent.round });
    const event = normalizeEvent(data.event);
    if (acceptsSnapshot(this.currentEvent, event)) this.currentEvent = event;
    return this.currentEvent;
  }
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
