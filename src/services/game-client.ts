import type { EventSnapshot, ParticipantId, Role, Session } from '../../shared/domain';

export interface GameClient {
  readonly mode: 'live' | 'demo' | 'unconfigured';
  getSession(): Promise<Session | null>;
  login(role: Role, participantId: ParticipantId | undefined, credential: string): Promise<Session>;
  logout(): Promise<void>;
  watchEvent(onSnapshot: (event: EventSnapshot) => void, onError?: (error: Error) => void): () => void;
  draw(): Promise<EventSnapshot>;
  checkIn(): Promise<EventSnapshot>;
  reset(): Promise<EventSnapshot>;
  /** Only provided by the explicit local demo client. */
  fillDemoSeats?(): Promise<void>;
  serverNow(): number;
}

export { createGameClient } from './client';
