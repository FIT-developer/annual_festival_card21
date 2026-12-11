import type { EventSnapshot, ParticipantId, Role, Session } from '../../shared/domain';
import type { HorseOutcome, OwnHand } from '../../shared/online-game';
import type { Competition, CompetitionCommand } from '../../shared/competition';

export interface GameClient {
  readonly mode: 'live' | 'demo' | 'unconfigured';
  getSession(): Promise<Session | null>;
  login(role: Role, participantId: ParticipantId | undefined, credential: string): Promise<Session>;
  logout(): Promise<void>;
  watchEvent(onSnapshot: (event: EventSnapshot) => void, onError?: (error: Error) => void): () => void;
  watchCompetition(
    drawId: string,
    onSnapshot: (competition: Competition | null) => void,
    onError?: (error: Error) => void,
  ): () => void;
  draw(expectedRound: number): Promise<EventSnapshot>;
  checkIn(expectedRound: number): Promise<EventSnapshot>;
  acknowledgeRules(expectedRound: number): Promise<EventSnapshot>;
  /** Start a fresh event only for the round the host explicitly confirmed. */
  reset(expectedRound: number): Promise<EventSnapshot>;
  startCompetition(event: EventSnapshot): Promise<Competition>;
  competitionCommand(competition: Competition, command: CompetitionCommand): Promise<Competition>;
  /** Only provided by the explicit local demo client. */
  fillDemoSeats?(): Promise<void>;
  dealRound(competition: Competition, requestId: string): Promise<Competition>;
  getOwnHand(drawId: string): Promise<OwnHand | null>;
  completeHand(competition: Competition, roundId: string, pointIndex: 0 | 1): Promise<Competition>;
  /** Acknowledge the completed match result as one of its two players. */
  acknowledgeMatchResult(competition: Competition, matchId: string): Promise<Competition>;
  drawHorseCard(competition: Competition, cardIndex: number, requestId: string): Promise<Competition>;
  confirmHorseChallenge(competition: Competition): Promise<Competition>;
  getHorseOutcome(drawId: string): Promise<HorseOutcome | null>;
  startHorseBattle(competition: Competition): Promise<Competition>;
  serverNow(): number;
}

export { createGameClient } from './client';
