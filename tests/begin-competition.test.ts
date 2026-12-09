import { describe, expect, it, vi } from 'vitest';
import { beginOpeningMatch } from '../src/services/begin-competition';
import { applyCompetitionCommand, createCompetition, type CompetitionCommand } from '../shared/competition';
import { DRAW_SLOTS, PARTICIPANTS, initialEvent, type EventSnapshot, type GroupId, type ParticipantId } from '../shared/domain';

function fixture() {
  const event: EventSnapshot = {
    ...initialEvent(100), phase: 'REVEALED',
    checkedIn: Object.fromEntries(PARTICIPANTS.map(p => [p.id, {checkedInAt: 100}])),
    draw: {id:'opening-draw',startedAt:0,revealAt:0,assignments:Object.fromEntries(PARTICIPANTS.map((p,i)=>[p.id,DRAW_SLOTS[i]])) as Record<ParticipantId,GroupId>},
  };
  const waiting = createCompetition(event,100);
  const active = applyCompetitionCommand(waiting,{type:'start-next'},101);
  return {event,waiting,active};
}

describe('begin opening match', () => {
  it('uses the existing draw and starts exactly the first bear match', async () => {
    const {event,waiting,active} = fixture();
    const original = structuredClone(event);
    const client = {startCompetition:vi.fn().mockResolvedValue(waiting),competitionCommand:vi.fn().mockResolvedValue(active)};
    expect(await beginOpeningMatch(client,event)).toEqual(active);
    expect(client.startCompetition).toHaveBeenCalledWith(event);
    expect(client.competitionCommand).toHaveBeenCalledExactlyOnceWith(waiting,{type:'start-next'});
    expect(active.matches['preliminary:bear'].players).toEqual(['jacky','brian']);
    expect(event).toEqual(original);
  });

  it('opens an already-started competition without starting or skipping another match', async () => {
    const {event,active} = fixture();
    const completed = applyCompetitionCommand(active,{type:'submit-round',matchId:active.activeMatchId!,roundNumber:1,requestId:'first-win',cards:[[{rank:'K',suit:'spades'},{rank:'2',suit:'hearts'}],[{rank:'A',suit:'clubs'},{rank:'3',suit:'diamonds'}]]},102);
    for (const competition of [active,completed]) {
      const client = {startCompetition:vi.fn().mockResolvedValue(competition),competitionCommand:vi.fn()};
      expect(await beginOpeningMatch(client,event)).toEqual(competition);
      expect(client.competitionCommand).not.toHaveBeenCalled();
    }
  });

  it('recovers a lost response after the first match committed without sending another start-next', async () => {
    const {event,waiting,active} = fixture();
    const client = {startCompetition:vi.fn().mockResolvedValueOnce(waiting).mockResolvedValueOnce(active),competitionCommand:vi.fn().mockRejectedValue(new Error('response lost'))};
    expect(await beginOpeningMatch(client,event)).toEqual(active);
    expect(client.competitionCommand).toHaveBeenCalledTimes(1);
  });

  it('keeps the original failure when the match has not started or confirmation fails', async () => {
    const {event,waiting} = fixture();
    const error = new Error('cannot save match');
    for (const confirmFails of [false,true]) {
      const start = vi.fn().mockResolvedValueOnce(waiting);
      if (confirmFails) start.mockRejectedValueOnce(new Error('confirmation offline'));
      else start.mockResolvedValueOnce(waiting);
      const client = {startCompetition:start,competitionCommand:vi.fn().mockRejectedValue(error)};
      await expect(beginOpeningMatch(client,event)).rejects.toBe(error);
      expect(client.competitionCommand).toHaveBeenCalledTimes(1);
    }
  });

  it('does not send a match command if creating the competition fails', async () => {
    const {event} = fixture();
    const client = {startCompetition:vi.fn().mockRejectedValue(new Error('not host')),competitionCommand:vi.fn()};
    await expect(beginOpeningMatch(client,event)).rejects.toThrow('not host');
    expect(client.competitionCommand).not.toHaveBeenCalled();
  });

  it('concurrent host actions both settle on one opening match', async () => {
    const {event,waiting} = fixture();
    let current = waiting;
    const client = {
      startCompetition:vi.fn(async()=>current),
      competitionCommand:vi.fn(async(snapshot:typeof current,command:CompetitionCommand)=>{
        if (snapshot.version!==current.version) throw new Error('stale version');
        current=applyCompetitionCommand(current,command,101);
        return current;
      }),
    };
    const [first,second] = await Promise.all([beginOpeningMatch(client,event),beginOpeningMatch(client,event)]);
    expect(first).toEqual(second);
    expect(current.version).toBe(1);
    expect(Object.keys(current.matches)).toEqual(['preliminary:bear']);
  });
});
