export const PARTICIPANTS = [
  { id: 'jacky', name: 'Jacky', seatOrder: 0 },
  { id: 'brian', name: 'Brian', seatOrder: 1 },
  { id: 'berlin', name: 'Berlin', seatOrder: 2 },
  { id: 'wei', name: 'Wei', seatOrder: 3 },
  { id: 'jimmy', name: 'Jimmy', seatOrder: 4 },
  { id: 'jasmine', name: 'Jasmine', seatOrder: 5 },
  { id: 'yoro', name: 'Yoro', seatOrder: 6 },
  { id: 'r2', name: 'R2', seatOrder: 7 },
  { id: 'winnie', name: 'Winnie', seatOrder: 8 },
] as const;

export type ParticipantId = typeof PARTICIPANTS[number]['id'];
export type GroupId = 'bear' | 'carp' | 'plum' | 'bubble_tea' | 'dark_horse';
export type Phase = 'WAITING' | 'READY' | 'DRAWING' | 'REVEALED';
export type Role = 'participant' | 'host';

export const GROUPS: { id: GroupId; name: string; shortName: string; color: string }[] = [
  { id: 'bear', name: '黑熊組', shortName: '黑熊', color: '#a76c38' },
  { id: 'carp', name: '鯉魚組', shortName: '鯉魚', color: '#ee714d' },
  { id: 'plum', name: '梅花組', shortName: '梅花', color: '#e3768c' },
  { id: 'bubble_tea', name: '珍奶組', shortName: '珍奶', color: '#cb902c' },
  { id: 'dark_horse', name: '黑馬', shortName: '黑馬', color: '#9a79b3' },
];
export const DRAW_SLOTS: GroupId[] = ['bear', 'bear', 'carp', 'carp', 'plum', 'plum', 'bubble_tea', 'bubble_tea', 'dark_horse'];
export const DRAW_DURATION_MS = 14000;
export const EVENT_ID = 'annual-festival';
export const GAME_RULES_VERSION = '2026-12-10-v1';

export interface EventSnapshot {
  id: string;
  title: string;
  phase: Phase;
  round: number;
  checkedIn: Partial<Record<ParticipantId, { checkedInAt: number }>>;
  draw: null | {
    id: string;
    assignments: Record<ParticipantId, GroupId>;
    startedAt: number;
    revealAt: number;
  };
  updatedAt: number;
  /** Claimed atomically before creating a competition; prevents grouping reset races. */
  competitionId?: string;
  /** Present on newly drawn events; legacy ongoing events remain playable. */
  rulesVersion?: string;
  rulesRead?: Partial<Record<ParticipantId, { readAt: number }>>;
}

export interface Session {
  role: Role;
  participantId?: ParticipantId;
  displayName: string;
}

export function isParticipantId(value: unknown): value is ParticipantId {
  return PARTICIPANTS.some((p) => p.id === value);
}

export function initialEvent(now = Date.now()): EventSnapshot {
  return { id: EVENT_ID, title: '決戰 21 點 × 黑馬逆襲', phase: 'WAITING', round: 1, checkedIn: {}, draw: null, updatedAt: now };
}

export function visiblePhase(event: EventSnapshot, now = Date.now()): Phase {
  return event.phase === 'DRAWING' && event.draw && now >= event.draw.revealAt ? 'REVEALED' : event.phase;
}

export function checkedInCount(event: EventSnapshot): number {
  return PARTICIPANTS.filter((p) => !!event.checkedIn?.[p.id]).length;
}

export function rulesReadCount(event: EventSnapshot): number {
  return PARTICIPANTS.filter(participant => !!event.rulesRead?.[participant.id]).length;
}

export function validateAssignments(value: unknown): value is Record<ParticipantId, GroupId> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 9) return false;
  if (!PARTICIPANTS.every((p) => GROUPS.some((g) => record[p.id] === g.id))) return false;
  return GROUPS.every((g) => Object.values(record).filter((v) => v === g.id).length === (g.id === 'dark_horse' ? 1 : 2));
}
