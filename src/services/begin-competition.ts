import type { Competition } from '../../shared/competition';
import type { EventSnapshot } from '../../shared/domain';
import type { GameClient } from './game-client';

type CompetitionStarter = Pick<GameClient, 'startCompetition' | 'competitionCommand'>;

/** Explicit host action: retain this draw and open its first match, once. */
export async function beginOpeningMatch(
  client: CompetitionStarter,
  event: EventSnapshot,
): Promise<Competition> {
  const competition = await client.startCompetition(event);
  if (competition.status !== 'NOT_STARTED') return competition;
  try {
    return await client.competitionCommand(competition, { type: 'start-next' });
  } catch (error) {
    // A second host or a lost response may already have started the match.
    // Read the existing competition; never use another start-next to recover.
    try {
      const latest = await client.startCompetition(event);
      if (latest.status !== 'NOT_STARTED') return latest;
    } catch {
      // Preserve the original action error if the confirmation read also fails.
    }
    throw error;
  }
}
