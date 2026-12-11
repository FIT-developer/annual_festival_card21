import { checkedInCount, DRAW_DURATION_MS, DRAW_SLOTS, GAME_RULES_VERSION, initialEvent, PARTICIPANTS, rulesReadCount, visiblePhase, type EventSnapshot, type GroupId, type ParticipantId, type Role, type Session } from '../../shared/domain';
import { createCompetition, normalizeCompetition, type Competition, type CompetitionCommand } from '../../shared/competition';
import { acknowledgeMatchResult, applyHostCommand, createOnlineGame, normalizeOnlineGame, projectCompetition, dealRound as dealOnlineRound, confirmChoice, drawHorseCard as drawOnlineHorseCard, getOwnHand as selectOwnHand, type OnlineGame, type OwnHand } from '../../shared/online-game';
import { revealHorseCard as revealOnlineHorseCard, confirmHorseChallenge as confirmOnlineHorseChallenge, getHorseOutcome as selectHorseOutcome, startHorseBattle as startOnlineHorseBattle, advanceHorseReveal, type HorseOutcome } from '../../shared/online-game';
import type { GameClient } from './game-client';

const EVENT_KEY = 'festival:demo:event:v1';
const SESSION_KEY = 'festival:demo:session:v1';
const COMPETITION_KEY_PREFIX = 'festival:demo:competition:';
const COMPETITION_KEY_SUFFIX = ':v1';
const DEMO_MUTATION_LOCK = 'festival-demo-mutation';

function competitionKey(drawId: string): string {
  return `${COMPETITION_KEY_PREFIX}${drawId}${COMPETITION_KEY_SUFFIX}`;
}

function drawIdFromCompetitionKey(key: string | null): string | null {
  if (!key || !key.startsWith(COMPETITION_KEY_PREFIX) || !key.endsWith(COMPETITION_KEY_SUFFIX)) return null;
  const drawId = key.slice(COMPETITION_KEY_PREFIX.length, -COMPETITION_KEY_SUFFIX.length);
  return /^[A-Za-z0-9_-]{1,100}$/.test(drawId) ? drawId : null;
}

function isCompetitionDrawId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,100}$/.test(value);
}

type DemoChannelMessage =
  | { type: 'event' }
  | { type: 'competition'; drawId: string };

/** Explicit, isolated local preview. It never authenticates or writes to Firebase. */
export class DemoGameClient implements GameClient {
  readonly mode = 'demo' as const;
  private listeners = new Set<(event: EventSnapshot) => void>();
  private competitionListeners = new Map<string, Set<(competition: Competition | null) => void>>();
  private horseRevealTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('festival-demo');
  private timer?: ReturnType<typeof setTimeout>;
  private session: Session | null = null;

  constructor() {
    try { this.session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null') as Session | null; } catch { /* fresh demo session */ }
    if (this.channel) {
      this.channel.onmessage = (message: MessageEvent<DemoChannelMessage | 'updated'>) => {
        if (message.data === 'updated' || message.data?.type === 'event') this.deliver();
        else if (message.data?.type === 'competition') this.deliverCompetition(message.data.drawId);
      };
    }
    window.addEventListener('storage', (event) => {
      if (event.key === EVENT_KEY) this.deliver();
      else {
        const drawId = drawIdFromCompetitionKey(event.key);
        if (drawId) this.deliverCompetition(drawId);
      }
    });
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
    event.updatedAt = Math.max(Date.now(), event.updatedAt, this.read().updatedAt + 1);
    localStorage.setItem(EVENT_KEY, JSON.stringify(event));
    this.channel?.postMessage({ type: 'event' } satisfies DemoChannelMessage);
    this.deliver();
    return event;
  }

  private readCompetition(drawId: string): Competition | null {
    if (!isCompetitionDrawId(drawId)) return null;
    try {
      return normalizeCompetition(JSON.parse(localStorage.getItem(competitionKey(drawId)) || 'null'));
    } catch {
      return null;
    }
  }

  private saveCompetition(competition: Competition): Competition {
    if (new TextEncoder().encode(JSON.stringify(competition)).byteLength > 512 * 1024) throw new Error('競賽紀錄已達容量上限，請保留現有戰績並聯絡管理者。');
    localStorage.setItem(competitionKey(competition.drawId), JSON.stringify(competition));
    this.channel?.postMessage({ type: 'competition', drawId: competition.drawId } satisfies DemoChannelMessage);
    this.deliverCompetition(competition.drawId);
    return competition;
  }

  private onlineKey(drawId: string) { return `festival:demo:online:${drawId}:v1`; }

  private readOnline(drawId: string): OnlineGame | null {
    const raw = localStorage.getItem(this.onlineKey(drawId));
    if (raw === null) return null;
    try { const state = normalizeOnlineGame(JSON.parse(raw)); if (!state) throw new Error('invalid state'); return state; }
    catch { throw new Error('示範牌局紀錄格式需要檢查，已保留原資料。'); }
  }

  private ensureOnline(competition: Competition): OnlineGame {
    const current = this.readOnline(competition.drawId);
    if (current) {
      if (current.competition.version < competition.version) throw new Error('牌局紀錄已更新，請重新整理並核對目前進度。');
      return current;
    }
    return createOnlineGame(competition);
  }

  private saveOnline(state: OnlineGame): Competition {
    if (new TextEncoder().encode(JSON.stringify(state)).byteLength > 1024 * 1024) throw new Error('牌局紀錄已達容量上限，請保留現有資料。');
    localStorage.setItem(this.onlineKey(state.competition.drawId), JSON.stringify(state));
    return this.saveCompetition(projectCompetition(state));
  }

  private requireBinding(competition: Competition) {
    const event = this.read();
    if (!event.draw || event.draw.id !== competition.drawId || event.round !== competition.eventRound || event.competitionId !== competition.drawId) throw new Error('分組輪次已變更，請重新整理。');
  }

  private deliverCompetition(drawId: string) {
    clearTimeout(this.horseRevealTimers.get(drawId));
    this.horseRevealTimers.delete(drawId);
    const listeners = this.competitionListeners.get(drawId);
    if (!listeners?.size) return;
    const competition = this.readCompetition(drawId);
    const horseState = competition?.horseDrawState;
    const horseNextAt = horseState?.phase === 'DRAWN'
      ? horseState.revealStartedAt ?? Date.now()
      : horseState?.phase === 'FLIPPING' ? horseState.revealAt : undefined;
    if (horseNextAt) {
      this.horseRevealTimers.set(drawId, setTimeout(() => {
        void this.withMutationLock(() => {
          const event = this.read();
          if (event.draw?.id !== drawId || event.competitionId !== drawId) return;
          const state = this.readOnline(drawId);
          if (!state) return;
          const next = state.horsePresentation?.phase === 'DRAWN' && state.horsePresentation.revealAt === undefined
            ? revealOnlineHorseCard(state, state.competition.horseId, Date.now())
            : advanceHorseReveal(state, Date.now());
          if (next.competition.version !== state.competition.version) this.saveOnline(next);
        }).catch(() => {});
      }, Math.max(0, horseNextAt - Date.now()) + 30));
    }
    for (const listener of listeners) listener(competition);
  }

  private async withMutationLock<T>(task: () => T | Promise<T>): Promise<T> {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (locks) return await locks.request(DEMO_MUTATION_LOCK, () => Promise.resolve(task()));
    // The fallback intentionally performs the read/modify/write synchronously
    // until the first await.  It keeps the single-tab demo deterministic on
    // browsers without Web Locks; Firebase/Worker remains authoritative live.
    try { return Promise.resolve(task()); } catch (error) { return Promise.reject(error); }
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
    if (role === 'participant') await this.checkIn(this.read().round);
    return this.session;
  }

  async logout() { this.session = null; sessionStorage.removeItem(SESSION_KEY); }

  watchEvent(onSnapshot: (event: EventSnapshot) => void) {
    this.listeners.add(onSnapshot);
    // Demo-only test hook: ?demo-event-delay-ms=12000 holds the first event
    // snapshot back so the signed-in syncing screen can be exercised.
    const delay = Number(new URLSearchParams(window.location.search).get('demo-event-delay-ms'));
    let delayTimer: ReturnType<typeof setTimeout> | undefined;
    if (Number.isFinite(delay) && delay > 0) delayTimer = setTimeout(() => this.deliver(), delay);
    else this.deliver();
    return () => {
      this.listeners.delete(onSnapshot);
      if (delayTimer) clearTimeout(delayTimer);
      if (!this.listeners.size) clearTimeout(this.timer);
    };
  }

  watchCompetition(drawId: string, onSnapshot: (competition: Competition | null) => void, onError?: (error: Error) => void) {
    if (!isCompetitionDrawId(drawId)) {
      onSnapshot(null);
      onError?.(new Error('分組識別碼格式不正確。'));
      return () => {};
    }
    let listeners = this.competitionListeners.get(drawId);
    if (!listeners) {
      listeners = new Set();
      this.competitionListeners.set(drawId, listeners);
    }
    listeners.add(onSnapshot);
    this.deliverCompetition(drawId);
    return () => {
      const current = this.competitionListeners.get(drawId);
      current?.delete(onSnapshot);
      if (current && current.size === 0) this.competitionListeners.delete(drawId);
      if (!this.competitionListeners.has(drawId)) {
        clearTimeout(this.horseRevealTimers.get(drawId));
        this.horseRevealTimers.delete(drawId);
      }
    };
  }

  async checkIn(expectedRound: number) {
    return this.withMutationLock(() => {
      if (this.session?.role !== 'participant' || !this.session.participantId) throw new Error('請先以參賽者身份登入。');
      const event = this.read();
      this.assertRound(event, expectedRound);
      if (!event.draw && !event.checkedIn[this.session.participantId]) {
        event.checkedIn[this.session.participantId] = { checkedInAt: Date.now() };
        event.updatedAt = Date.now();
        event.phase = checkedInCount(event) === 9 ? 'READY' : 'WAITING';
        return this.save(event);
      }
      return event;
    });
  }

  async fillDemoSeats() {
    const expectedRound = this.read().round;
    await this.withMutationLock(() => {
      this.requireHost();
      const event = this.read();
      this.assertRound(event, expectedRound);
      if (event.draw) throw new Error('請先重設這次示範。');
      for (const p of PARTICIPANTS) event.checkedIn[p.id] = { checkedInAt: Date.now() };
      event.phase = 'READY'; event.updatedAt = Date.now(); this.save(event);
    });
  }

  async draw(expectedRound: number) {
    return this.withMutationLock(() => {
      this.requireHost();
      const event = this.read();
      this.assertRound(event, expectedRound);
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
      event.phase = 'DRAWING'; event.rulesVersion = GAME_RULES_VERSION; event.rulesRead = {}; event.updatedAt = Date.now();
      return this.save(event);
    });
  }

  async acknowledgeRules(expectedRound: number) {
    return this.withMutationLock(() => {
      if (this.session?.role !== 'participant' || !this.session.participantId) throw new Error('只有參賽者可以確認已閱讀玩法。');
      const event = this.read();
      this.assertRound(event, expectedRound);
      if (!event.draw || Date.now() < event.draw.revealAt || event.rulesVersion !== GAME_RULES_VERSION) throw new Error('分組揭曉後才能確認本場玩法。');
      if (event.rulesRead?.[this.session.participantId]) return event;
      event.rulesRead = { ...event.rulesRead, [this.session.participantId]: { readAt: Date.now() } };
      event.updatedAt = Date.now();
      return this.save(event);
    });
  }

  async reset(expectedRound: number) {
    return this.withMutationLock(() => {
      this.requireHost();
      const old = this.read();
      this.assertRound(old, expectedRound);
      const event = initialEvent(); event.round = old.round + 1;
      return this.save(event);
    });
  }

  private assertRound(event: EventSnapshot, expectedRound: number) {
    if (!Number.isInteger(expectedRound) || expectedRound < 1 || event.round !== expectedRound)
      throw new Error('活動場次已變更，請確認目前場次後再操作。');
  }

  async startCompetition(event: EventSnapshot): Promise<Competition> {
    return this.withMutationLock(() => {
      this.requireHost();
      const requestedDrawId = event.draw?.id;
      if (!requestedDrawId || !isCompetitionDrawId(requestedDrawId)) throw new Error('目前沒有可開始的分組。');
      const current = this.read();
      if (!current.draw || current.draw.id !== requestedDrawId || current.round !== event.round) {
        throw new Error('分組輪次已變更，請重新整理。');
      }
      if (visiblePhase(current, Date.now()) !== 'REVEALED') throw new Error('分菜揭曉後才能開始競賽。');
      if (current.rulesVersion === GAME_RULES_VERSION && rulesReadCount(current) !== 9) throw new Error(`還有 ${9 - rulesReadCount(current)} 位尚未確認玩法，請等全員準備好。`);
      if (current.competitionId && current.competitionId !== requestedDrawId) throw new Error('競賽已綁定其他分組。');

      // Claim the event before creating the separate per-draw record.  A
      // missing competition after this claim is safe to repair on retry, while
      // reset is prevented from clearing the draw in the meantime.
      let claimed = current;
      if (!claimed.competitionId) {
        claimed = { ...claimed, phase: 'REVEALED', competitionId: requestedDrawId, updatedAt: Date.now() };
        this.save(claimed);
      }
      const existing = this.readCompetition(requestedDrawId);
      if (existing) return this.saveOnline(this.ensureOnline(existing));
      if (localStorage.getItem(competitionKey(requestedDrawId)) !== null) throw new Error('示範競賽紀錄格式需要檢查，已保留原資料。');
      return this.saveOnline(createOnlineGame(createCompetition(claimed, Date.now())));
    });
  }

  async competitionCommand(competition: Competition, command: CompetitionCommand): Promise<Competition> {
    return this.withMutationLock(() => {
      this.requireHost(); this.requireBinding(competition);
      const published = this.readCompetition(competition.drawId);
      if (!published) throw new Error('請先開始本輪對決。');
      const current = this.ensureOnline(published);
      if (competition.version !== current.competition.version) throw new Error('競賽資料已更新，請確認最新內容後再提交。');
      return this.saveOnline(applyHostCommand(current, command, Date.now()));
    });
  }

  async dealRound(competition: Competition, requestId: string): Promise<Competition> {
    return this.withMutationLock(() => {
      this.requireHost(); this.requireBinding(competition);
      const published = this.readCompetition(competition.drawId);
      if (!published) throw new Error('請先開始本輪對決。');
      const current = this.ensureOnline(published);
      const matchId = competition.activeTiebreakId ?? competition.activeMatchId;
      const match = matchId ? competition.groupTiebreaks?.[matchId] ?? competition.matches[matchId] : null;
      if (!matchId || !match) throw new Error('目前沒有可發牌的對決。');
      const next = dealOnlineRound(current,{matchId,roundNumber:match.nextRound,requestId},Date.now());
      if (next.competition.version !== current.competition.version && competition.version !== current.competition.version) throw new Error('牌局已更新，請確認最新內容後再發牌。');
      return this.saveOnline(next);
    });
  }

  async getOwnHand(drawId: string): Promise<OwnHand | null> {
    if (!this.session) throw new Error('請先登入。');
    if (!isCompetitionDrawId(drawId)) throw new Error('分組識別碼格式不正確。');
    if (this.read().draw?.id !== drawId) throw new Error('分組輪次已變更，請重新整理。');
    const state = this.readOnline(drawId);
    return state ? selectOwnHand(state, this.session) : null;
  }

  async completeHand(competition: Competition, roundId: string, pointIndex: 0 | 1): Promise<Competition> {
    return this.withMutationLock(() => {
      if (this.session?.role !== 'participant' || !this.session.participantId) throw new Error('只有本場參賽者可以完成選牌。');
      this.requireBinding(competition);
      const published = this.readCompetition(competition.drawId);
      if (!published) throw new Error('目前沒有可完成的對決。');
      const current = this.ensureOnline(published);
      return this.saveOnline(confirmChoice(current,this.session.participantId,roundId,pointIndex,Date.now()));
    });
  }

  async acknowledgeMatchResult(competition: Competition, matchId: string): Promise<Competition> {
    return this.withMutationLock(() => {
      if (this.session?.role !== 'participant' || !this.session.participantId) throw new Error('只有本場玩家可以確認結果。');
      this.requireBinding(competition);
      const published = this.readCompetition(competition.drawId);
      if (!published) throw new Error('目前沒有可確認的對決。');
      const current = this.ensureOnline(published);
      return this.saveOnline(acknowledgeMatchResult(current, this.session.participantId, matchId, Date.now()));
    });
  }

  async drawHorseCard(competition: Competition, cardIndex: number, requestId: string): Promise<Competition> {
    return this.withMutationLock(() => {
      if (this.session?.role !== 'participant' || !this.session.participantId) throw new Error('只有黑馬本人可以抽取挑戰牌。');
      this.requireBinding(competition);
      const published = this.readCompetition(competition.drawId);
      if (!published) throw new Error('目前沒有可抽牌的競賽。');
      const current = this.ensureOnline(published);
      return this.saveOnline(drawOnlineHorseCard(current,this.session.participantId,cardIndex,requestId,Date.now()));
    });
  }

  async confirmHorseChallenge(competition: Competition): Promise<Competition> {
    return this.withMutationLock(() => {
      if (this.session?.role !== 'participant' || !this.session.participantId) throw new Error('只有黑馬本人可以確認挑戰。');
      this.requireBinding(competition);
      const published = this.readCompetition(competition.drawId);
      if (!published) throw new Error('目前沒有可確認的黑馬挑戰。');
      return this.saveOnline(confirmOnlineHorseChallenge(this.ensureOnline(published), this.session.participantId, Date.now()));
    });
  }

  async getHorseOutcome(drawId: string): Promise<HorseOutcome | null> {
    if (!this.session) throw new Error('請先登入。');
    if (!isCompetitionDrawId(drawId)) throw new Error('分組識別碼格式不正確。');
    if (this.read().draw?.id !== drawId) throw new Error('分組輪次已變更，請重新整理。');
    const state = this.readOnline(drawId);
    return state ? selectHorseOutcome(state, this.session) : null;
  }

  async startHorseBattle(competition: Competition): Promise<Competition> {
    return this.withMutationLock(() => {
      this.requireHost(); this.requireBinding(competition);
      const published = this.readCompetition(competition.drawId);
      if (!published) throw new Error('目前沒有可開始的黑馬挑戰賽。');
      return this.saveOnline(startOnlineHorseBattle(this.ensureOnline(published), Date.now()));
    });
  }

  private requireHost() { if (this.session?.role !== 'host') throw new Error('這個操作需要主持人身份。'); }
}
