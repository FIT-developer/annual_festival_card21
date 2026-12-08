import { checkedInCount, DRAW_DURATION_MS, DRAW_SLOTS, initialEvent, PARTICIPANTS, visiblePhase, type EventSnapshot, type GroupId, type ParticipantId, type Role, type Session } from '../../shared/domain';
import type { GameClient } from './game-client';

const EVENT_KEY = 'festival:demo:event:v1';
const SESSION_KEY = 'festival:demo:session:v1';

/** Explicit, isolated local preview. It never authenticates or writes to Firebase. */
export class DemoGameClient implements GameClient {
  readonly mode = 'demo' as const;
  private listeners = new Set<(event: EventSnapshot) => void>();
  private channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('festival-demo');
  private timer?: ReturnType<typeof setTimeout>;
  private session: Session | null = null;

  constructor() {
    try { this.session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null') as Session | null; } catch { /* fresh demo session */ }
    if (this.channel) this.channel.onmessage = () => this.deliver();
    window.addEventListener('storage', (event) => { if (event.key === EVENT_KEY) this.deliver(); });
  }

  serverNow = () => Date.now();
  getSession = async () => this.session;

  private read(): EventSnapshot {
    try {
      const event = JSON.parse(localStorage.getItem(EVENT_KEY) || 'null') as EventSnapshot | null;
      if (event?.id && typeof event.round === 'number') return { ...event, checkedIn: event.checkedIn || {}, draw: event.draw || null };
    } catch { /* damaged demo storage starts fresh */ }
    return initialEvent();
  }

  private save(event: EventSnapshot) {
    localStorage.setItem(EVENT_KEY, JSON.stringify(event));
    this.channel?.postMessage('updated');
    this.deliver();
    return event;
  }

  private deliver() {
    const event = this.read();
    event.phase = visiblePhase(event);
    clearTimeout(this.timer);
    if (event.phase === 'DRAWING' && event.draw) this.timer = setTimeout(() => this.deliver(), Math.max(0, event.draw.revealAt - Date.now()) + 20);
    for (const listener of this.listeners) listener(event);
  }

  async login(role: Role, participantId: ParticipantId | undefined, credential: string) {
    if ((role === 'host' && credential !== 'host1111') || (role === 'participant' && credential !== '1111')) throw new Error('密碼輸入不正確，請再試一次。');
    const participant = PARTICIPANTS.find((p) => p.id === participantId);
    if (role === 'participant' && !participant) throw new Error('請先選擇你的姓名。');
    this.session = { role, participantId: role === 'participant' ? participantId : undefined, displayName: role === 'host' ? '主持人' : participant!.name };
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(this.session));
    if (role === 'participant') await this.checkIn();
    return this.session;
  }

  async logout() { this.session = null; sessionStorage.removeItem(SESSION_KEY); }

  watchEvent(onSnapshot: (event: EventSnapshot) => void) {
    this.listeners.add(onSnapshot); this.deliver();
    return () => { this.listeners.delete(onSnapshot); if (!this.listeners.size) clearTimeout(this.timer); };
  }

  async checkIn() {
    if (this.session?.role !== 'participant' || !this.session.participantId) throw new Error('請先以參賽者身份登入。');
    const event = this.read();
    if (!event.draw && !event.checkedIn[this.session.participantId]) {
      event.checkedIn[this.session.participantId] = { checkedInAt: Date.now() };
      event.updatedAt = Date.now();
      event.phase = checkedInCount(event) === 9 ? 'READY' : 'WAITING';
      return this.save(event);
    }
    return event;
  }

  async fillDemoSeats() {
    this.requireHost();
    const event = this.read();
    if (event.draw) throw new Error('請先重設這次示範。');
    for (const p of PARTICIPANTS) event.checkedIn[p.id] = { checkedInAt: Date.now() };
    event.phase = 'READY'; event.updatedAt = Date.now(); this.save(event);
  }

  async draw() {
    this.requireHost();
    const event = this.read();
    if (event.draw) return event;
    if (checkedInCount(event) !== 9) throw new Error('等九位夥伴全部入座，就可以開始分菜。');
    const slots = [...DRAW_SLOTS];
    for (let i = slots.length - 1; i > 0; i--) {
      const limit = Math.floor(0x100000000 / (i + 1)) * (i + 1);
      let random: number;
      do { random = crypto.getRandomValues(new Uint32Array(1))[0]; } while (random >= limit);
      const j = random % (i + 1); [slots[i], slots[j]] = [slots[j], slots[i]];
    }
    const assignments = Object.fromEntries(PARTICIPANTS.map((p, i) => [p.id, slots[i]])) as Record<ParticipantId, GroupId>;
    const startedAt = Date.now() + 1200;
    event.draw = { id: crypto.randomUUID(), assignments, startedAt, revealAt: startedAt + DRAW_DURATION_MS };
    event.phase = 'DRAWING'; event.updatedAt = Date.now();
    return this.save(event);
  }

  async reset() {
    this.requireHost(); const old = this.read(); const event = initialEvent(); event.round = old.round + 1;
    return this.save(event);
  }

  private requireHost() { if (this.session?.role !== 'host') throw new Error('這個操作需要主持人身份。'); }
}
