import { useEffect, useRef, type RefObject } from 'react';
import type { Competition } from '../../shared/competition';

/**
 * Mobile "match in progress" focus mode: while a match, tiebreak, the
 * horse draw, or the award ceremony needs operating or watching, the page chrome (header, banner,
 * view tabs, host desk, panel heading) moves after the action area and a
 * compact sticky status bar takes its place. Desktop keeps the rich layout;
 * the reordering is CSS-only under the mobile breakpoint.
 */
export function isCompetitionFocusStatus(status: Competition['status'] | undefined): boolean {
  return (
    status === 'PRELIMINARY' ||
    status === 'TIEBREAK' ||
    status === 'HORSE_DRAW' ||
    status === 'HORSE_BATTLE' ||
    status === 'FINALIZED' ||
    status === 'AWARDS'
  );
}

/**
 * Scroll the action area back to the top exactly once per stage transition
 * (deal -> selecting -> revealed -> result acknowledgement -> next match).
 * The initial mount never scrolls, and manual scrolling between transitions
 * is left alone. Mobile only; reduced motion gets an instant jump.
 */
export function useFocusAutoScroll(
  stageKey: string,
  targetRef: RefObject<HTMLElement | null>,
  reducedMotion: boolean,
) {
  const previousKey = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousKey.current;
    previousKey.current = stageKey;
    if (previous === null || previous === stageKey) return;
    if (!window.matchMedia('(max-width: 768px)').matches) return;
    const target = targetRef.current;
    if (!target) return;
    target.scrollIntoView({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' });
  }, [stageKey, targetRef, reducedMotion]);
}
