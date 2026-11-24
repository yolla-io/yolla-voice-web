/** RFC 3261 timers for a reliable transport (WebSocket): all values in milliseconds. */
export interface SIPTimers {
  t1: number;
  /** INVITE client transaction timeout (Calling state). */
  timerB: number;
  /** Non-INVITE client transaction timeout. */
  timerF: number;
  /** Wait for ACK after a non-2xx answer to an INVITE (server side). */
  timerH: number;
  /** Wait for the 487 after CANCEL. */
  cancelWait: number;
  /**
   * INVITE client: the wait for a final response after a provisional one, restarted by each provisional.
   * Timer B stops at the first provisional, so without this an INVITE answered with `100` only would wait forever.
   */
  timerC: number;
}

function makeTimers(overrides: Partial<Pick<SIPTimers, 't1' | 'timerC'>> = {}): SIPTimers {
  const t1 = overrides.t1 ?? 500;
  const t64 = t1 * 64;
  return {
    t1,
    timerB: t64,
    timerF: t64,
    timerH: t64,
    cancelWait: t64,
    timerC: overrides.timerC ?? 180_000,
  };
}

export const standardTimers: SIPTimers = makeTimers();
