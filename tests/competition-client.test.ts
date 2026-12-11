import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DemoGameClient } from '../src/services/demo';
import { DRAW_SLOTS, initialEvent, PARTICIPANTS, type EventSnapshot, type GroupId, type ParticipantId, type Session } from '../shared/domain';
import type { Competition, CompetitionCommand } from '../shared/competition';

const EVENT_KEY = 'festival:demo:event:v1';
const COMPETITION_KEY = 'festival:demo:competition:draw-test:v1';

class MemoryStorage implements Storage {
  private values = new Map<string, string>();

  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(String(key)) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(String(key)); }
  setItem(key: string, value: string) { this.values.set(String(key), String(value)); }
}

class WindowTarget {
  private listeners = new Map<string, Set<(event: Event) => void>>();

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
    if (!listener) return;
    const callback = typeof listener === 'function' ? listener : (event: Event) => listener.handleEvent(event);
    let callbacks = this.listeners.get(type);
    if (!callbacks) { callbacks = new Set(); this.listeners.set(type, callbacks); }
    callbacks.add(callback);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
    if (!listener) return;
    const callback = typeof listener === 'function' ? listener : (event: Event) => listener.handleEvent(event);
    this.listeners.get(type)?.delete(callback);
  }

  emit(type: string, event: Event) {
    for (const callback of this.listeners.get(type) ?? []) callback(event);
  }
}

class FakeBroadcastChannel {
  static instances = new Set<FakeBroadcastChannel>();
  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(readonly name: string) { FakeBroadcastChannel.instances.add(this); }

  postMessage(data: unknown) {
    for (const channel of FakeBroadcastChannel.instances) {
      if (channel === this || channel.name !== this.name) continue;
      channel.onmessage?.({ data } as MessageEvent);
    }
  }

  close() { FakeBroadcastChannel.instances.delete(this); }
}

function setPrivateSession(client: DemoGameClient, session: Session) {
  (client as unknown as { session: Session }).session = session;
}

function revealedEvent(): EventSnapshot {
  const assignments = Object.fromEntries(PARTICIPANTS.map((participant, index) => [participant.id, DRAW_SLOTS[index]])) as Record<ParticipantId, GroupId>;
  return {
    ...initialEvent(100),
    phase: 'REVEALED',
    draw: { id: 'draw-test', assignments, startedAt: 0, revealAt: 0 },
  };
}

function seedEvent(event = revealedEvent()) {
  localStorage.setItem(EVENT_KEY, JSON.stringify(event));
  return event;
}

let local: MemoryStorage;
let session: MemoryStorage;

beforeEach(() => {
  local = new MemoryStorage();
  session = new MemoryStorage();
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('sessionStorage', session);
  vi.stubGlobal('window', new WindowTarget());
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  // Exercise the deterministic fallback as well as the browser path in the
  // application; Web Locks is optional in supported demo browsers.
  vi.stubGlobal('navigator', {});
});

afterEach(() => {
  FakeBroadcastChannel.instances.clear();
  vi.unstubAllGlobals();
});

describe('DemoGameClient competition integration', () => {
  it('persists a competition by draw and restores it after a client reload', async () => {
    const event = seedEvent();
    const host = new DemoGameClient();
    setPrivateSession(host, { role: 'host', displayName: '主持人' });
    const observed: Array<Competition | null> = [];
    const stop = host.watchCompetition('draw-test', (value) => observed.push(value));

    expect(observed).toEqual([null]);
    const created = await host.startCompetition(event);
    expect(created.drawId).toBe('draw-test');
    expect(JSON.parse(local.getItem(COMPETITION_KEY)!)).toEqual(created);
    expect(observed.at(-1)).toEqual(created);

    stop();
    const reloaded = new DemoGameClient();
    setPrivateSession(reloaded, { role: 'host', displayName: '主持人' });
    const restored: Array<Competition | null> = [];
    reloaded.watchCompetition('draw-test', (value) => restored.push(value));
    expect(restored).toEqual([created]);
  });

  it('synchronizes competition writes between same-origin demo clients', async () => {
    const event = seedEvent();
    const host = new DemoGameClient();
    const viewer = new DemoGameClient();
    setPrivateSession(host, { role: 'host', displayName: '主持人' });
    setPrivateSession(viewer, { role: 'host', displayName: '主持人' });
    const observed: Array<Competition | null> = [];
    viewer.watchCompetition('draw-test', (value) => observed.push(value));

    const created = await host.startCompetition(event);
    expect(observed.at(-1)).toEqual(created);
    const command: CompetitionCommand = { type: 'start-next' };
    const next = await host.competitionCommand(created, command);
    expect(next.version).toBeGreaterThan(created.version);
    expect(observed.at(-1)).toEqual(next);
  });

  it('allows only hosts to start a fresh event and preserves the previous competition', async () => {
    const event = seedEvent();
    const participant = new DemoGameClient();
    setPrivateSession(participant, { role: 'participant', participantId: 'jacky', displayName: 'Jacky' });
    await expect(participant.startCompetition(event)).rejects.toThrow('主持人身份');
    await expect(participant.reset(event.round)).rejects.toThrow('主持人身份');

    const host = new DemoGameClient();
    setPrivateSession(host, { role: 'host', displayName: '主持人' });
    const created = await host.startCompetition(event);
    const active = await host.competitionCommand(created, { type: 'start-next' });
    const dealt = await host.dealRound(active, 'old-event-deal');
    const oldPublic = local.getItem(COMPETITION_KEY);
    const oldPrivate = local.getItem('festival:demo:online:draw-test:v1');
    const hostSession = await host.getSession();
    const participantSession = await participant.getSession();
    const next = await host.reset(event.round);
    expect(next).toMatchObject({ phase: 'WAITING', round: 2, checkedIn: {}, draw: null });
    expect(next.competitionId).toBeUndefined();
    expect(local.getItem(COMPETITION_KEY)).toBe(oldPublic);
    expect(local.getItem('festival:demo:online:draw-test:v1')).toBe(oldPrivate);
    expect(await host.getSession()).toEqual(hostSession);
    expect(await participant.getSession()).toEqual(participantSession);

    await expect(host.reset(event.round)).rejects.toThrow('場次已變更');
    await expect(host.startCompetition(event)).rejects.toThrow('輪次已變更');
    await expect(host.dealRound(dealt, 'stale-deal')).rejects.toThrow('輪次已變更');
    await expect(host.competitionCommand(dealt, { type: 'start-next' })).rejects.toThrow('輪次已變更');
    await expect(participant.completeHand(dealt, dealt.onlineRound!.id, 0)).rejects.toThrow('輪次已變更');
    await expect(participant.drawHorseCard(dealt, 0, 'stale-horse')).rejects.toThrow('輪次已變更');
    await expect(participant.getOwnHand('draw-test')).rejects.toThrow('輪次已變更');
    expect(local.getItem(COMPETITION_KEY)).toBe(oldPublic);
    expect(local.getItem('festival:demo:online:draw-test:v1')).toBe(oldPrivate);

    const joined = await participant.checkIn(next.round);
    expect(Object.keys(joined.checkedIn)).toEqual(['jacky']);
    await host.fillDemoSeats();
    const newDraw = await host.draw(next.round);
    expect(newDraw.round).toBe(2);
    expect(newDraw.draw!.id).not.toBe(event.draw!.id);
    expect(newDraw.competitionId).toBeUndefined();
  });

  it('rejects queued check-in and draw from an older event after a new event wins the lock', async () => {
    const event = seedEvent();
    const host = new DemoGameClient();
    const participant = new DemoGameClient();
    setPrivateSession(host, { role: 'host', displayName: '主持人' });
    setPrivateSession(participant, { role: 'participant', participantId: 'jacky', displayName: 'Jacky' });
    const pending: Array<() => Promise<void>> = [];
    vi.stubGlobal('navigator', { locks: { request: (_key: string, task: () => unknown) => new Promise((resolve, reject) => {
      pending.push(async () => { try { resolve(await task()); } catch (error) { reject(error); } });
    }) } });

    const newEvent = host.reset(event.round);
    const staleJoin = participant.checkIn(event.round);
    const staleDraw = host.draw(event.round);
    const staleFill = host.fillDemoSeats();
    const staleResults = Promise.allSettled([staleJoin, staleDraw, staleFill]);
    for (const run of pending) await run();
    await expect(newEvent).resolves.toMatchObject({ round: 2, checkedIn: {}, draw: null });
    expect((await staleResults).every(result => result.status === 'rejected')).toBe(true);
    expect(JSON.parse(local.getItem(EVENT_KEY)!)).toMatchObject({ round: 2, checkedIn: {}, draw: null });
  });

  it('returns an idempotent start and rejects a stale command version', async () => {
    const event = seedEvent();
    const host = new DemoGameClient();
    setPrivateSession(host, { role: 'host', displayName: '主持人' });
    const first = await host.startCompetition(event);
    const repeated = await host.startCompetition(event);
    expect(repeated).toEqual(first);

    const command: CompetitionCommand = { type: 'start-next' };
    const next = await host.competitionCommand(first, command);
    expect(next.version).toBe(first.version + 1);
    await expect(host.competitionCommand(first, command)).rejects.toThrow('競賽資料已更新');
  });
});
