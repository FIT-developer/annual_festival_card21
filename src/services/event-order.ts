import type { EventSnapshot } from '../../shared/domain';

/** An older HTTP response must never replace a newer realtime update. */
export function acceptsSnapshot(current: EventSnapshot, incoming: EventSnapshot): boolean {
  if (incoming.round !== current.round) return incoming.round > current.round;
  if (incoming.updatedAt !== current.updatedAt) return incoming.updatedAt > current.updatedAt;
  if (current.phase === 'REVEALED' && incoming.phase === 'DRAWING') return false;
  return true;
}
