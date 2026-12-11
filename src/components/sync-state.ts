import type { EventSnapshot, Session } from '../../shared/domain';

/** How long a signed-in sync may take before offering a retry. */
export const SYNC_TIMEOUT_MS = 10_000;

export type AppScreen = 'loading' | 'landing' | 'syncing' | 'game';

/**
 * Which top-level screen to show. A signed-in session whose event snapshot
 * has not arrived yet is "syncing" — it must never fall back to the landing
 * page, which would look like being logged out.
 */
export function resolveAppScreen(input: {
  booting: boolean;
  session: Session | null;
  event: EventSnapshot | null;
}): AppScreen {
  if (input.booting) return 'loading';
  if (!input.session) return 'landing';
  if (!input.event) return 'syncing';
  return 'game';
}

export function syncTimedOut(startedAt: number, now: number): boolean {
  return now - startedAt >= SYNC_TIMEOUT_MS;
}
