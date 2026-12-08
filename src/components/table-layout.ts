import type { ParticipantId } from '../../shared/domain';
import { getRingPoint, type Point } from './animation';

const SEATS = [
  { id: 'host', label: '主持人', type: 'host' },
  { id: 'winnie', label: 'Winnie', type: 'participant' },
  { id: 'r2', label: 'R2', type: 'participant' },
  { id: 'yoro', label: 'Yoro', type: 'participant' },
  { id: 'jasmine', label: 'Jasmine', type: 'participant' },
  { id: 'jimmy', label: 'Jimmy', type: 'participant' },
  { id: 'wei', label: 'Wei', type: 'participant' },
  { id: 'berlin', label: 'Berlin', type: 'participant' },
  { id: 'brian', label: 'Brian', type: 'participant' },
  { id: 'jacky', label: 'Jacky', type: 'participant' },
] as const;

export const SEAT_RING_RADIUS = 46;
// Keep room for the larger horse badge and full names on narrow screens.
export const DISH_RING_RADIUS = 27;
export const NAME_RING_RADIUS = 52.5;

/** Every chair owns an equal sector; its dish and name share its radial direction. */
export const SEAT_LAYOUT = SEATS.map((seat, index) => {
  const name = getRingPoint(index, SEATS.length, NAME_RING_RADIUS);
  return { ...seat, ...getRingPoint(index, SEATS.length, SEAT_RING_RADIUS), labelX: name.x, labelY: name.y };
});

export function getSeatTarget(participantId: ParticipantId | undefined): Point {
  const index = SEATS.findIndex((seat) => seat.id === participantId);
  return index < 0 ? { x: 50, y: 50 } : getRingPoint(index, SEATS.length, DISH_RING_RADIUS);
}
