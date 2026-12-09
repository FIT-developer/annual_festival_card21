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

  it('keeps participant clients read-only and refuses reset after the competition claim', async () => {
    const event = seedEvent();
    const participant = new DemoGameClient();
    setPrivateSession(participant, { role: 'participant', participantId: 'jacky', displayName: 'Jacky' });
    await expect(participant.startCompetition(event)).rejects.toThrow('主持人身份');
    await expect(participant.reset()).rejects.toThrow('主持人身份');

    const host = new DemoGameClient();
    setPrivateSession(host, { role: 'host', displayName: '主持人' });
    await host.startCompetition(event);
    await expect(host.reset()).rejects.toThrow('競賽已建立');
    expect((JSON.parse(local.getItem(EVENT_KEY)!) as EventSnapshot).competitionId).toBe('draw-test');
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
