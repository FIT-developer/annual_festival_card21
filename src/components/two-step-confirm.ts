import { useCallback, useEffect, useRef, useState } from 'react';

/** How long an armed "確定送出？" button stays armed before reverting. */
export const TWO_STEP_CONFIRM_MS = 4000;

/**
 * Two-step guard for irreversible submissions: the first press only arms
 * the button, the second press (within the window) actually submits.
 * Changing the reset key (e.g. picking a different card) or letting the
 * window lapse disarms it again.
 */
export function useTwoStepConfirm(resetKey: string) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const disarm = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    setArmed(false);
  }, []);

  useEffect(() => {
    disarm();
  }, [resetKey, disarm]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  /** Returns true when this press should submit; arms otherwise. */
  const press = useCallback((): boolean => {
    if (armed) {
      disarm();
      return true;
    }
    setArmed(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setArmed(false), TWO_STEP_CONFIRM_MS);
    return false;
  }, [armed, disarm]);

  return { armed, press, disarm };
}
