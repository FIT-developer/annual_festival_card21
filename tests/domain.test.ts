import { describe, expect, it } from 'vitest';
import { checkedInCount, initialEvent, isParticipantId, PARTICIPANTS, validateAssignments, visiblePhase, type GroupId, type ParticipantId } from '../shared/domain';

const assignment = (): Record<ParticipantId, GroupId> => ({ jacky: 'bear', brian: 'carp', berlin: 'plum', wei: 'bubble_tea', jimmy: 'bear', jasmine: 'carp', yoro: 'plum', r2: 'bubble_tea', winnie: 'dark_horse' });

describe('event invariants', () => {
  it('starts a fresh round without participants or results', () => {
    const event = initialEvent(123);
    expect(event).toMatchObject({ phase: 'WAITING', round: 1, checkedIn: {}, draw: null, updatedAt: 123 });
    expect(checkedInCount(event)).toBe(0);
  });

  it('counts only known unique participants and excludes the host', () => {
    const event = initialEvent();
    event.checkedIn.jacky = { checkedInAt: 1 };
    event.checkedIn.jacky = { checkedInAt: 2 };
    Object.assign(event.checkedIn, { host: { checkedInAt: 3 } });
    expect(checkedInCount(event)).toBe(1);
    expect(isParticipantId('host')).toBe(false);
    expect(PARTICIPANTS.map((p) => p.name)).toEqual(['Jacky', 'Brian', 'Berlin', 'Wei', 'Jimmy', 'Jasmine', 'Yoro', 'R2', 'Winnie']);
  });

  it('accepts exactly four pairs and one horse', () => {
    expect(validateAssignments(assignment())).toBe(true);
  });

  it('rejects missing, duplicate-count, extra and unknown identities', () => {
    const incomplete: Partial<Record<ParticipantId, GroupId>> = assignment();
    delete incomplete.jacky;
    expect(validateAssignments(incomplete)).toBe(false);
    expect(validateAssignments({ ...assignment(), winnie: 'bear' })).toBe(false);
    expect(validateAssignments({ ...assignment(), host: 'dark_horse' })).toBe(false);
    expect(validateAssignments({ ...assignment(), jacky: 'unknown' })).toBe(false);
    expect(validateAssignments(null)).toBe(false);
    expect(validateAssignments([])).toBe(false);
  });

  it('rejoins the same draw at the reveal boundary without altering assignments', () => {
    const event = initialEvent();
    event.phase = 'DRAWING';
    event.draw = { id: 'draw-1', assignments: assignment(), startedAt: 1000, revealAt: 15000 };
    expect(visiblePhase(event, 14999)).toBe('DRAWING');
    expect(visiblePhase(event, 15000)).toBe('REVEALED');
    expect(visiblePhase(event, 1000000)).toBe('REVEALED');
    expect(event.phase).toBe('DRAWING');
    expect(event.draw.id).toBe('draw-1');
    expect(event.draw.assignments).toEqual(assignment());
  });
});
