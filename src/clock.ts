/**
 * Clocks (issue #62). Schedules, cache ages and rescan intervals use a monotonic clock: the wall clock
 * can jump (NTP step, manual change, a VM resumed), and a difference of two wall-clock times then
 * turns negative (nothing is due until the clock catches up) or huge (everything is due at once). The
 * wall clock serves only the times shown to the user.
 */

/**
 * Milliseconds on a monotonic clock (`performance.now()`: since the process started, never set back).
 * Only differences mean something: it starts near 0, so 0 cannot mean "never" (use {@link NEVER}).
 */
export const monotonicNow = (): number => performance.now();

/** A time before any other on the monotonic clock: "never happened" (any elapsed time is infinite). */
export const NEVER = Number.NEGATIVE_INFINITY;

/** The two clocks of the monitor, injectable for the tests. */
export interface Clock {
  /** Monotonic milliseconds ({@link monotonicNow}): schedule and ages. */
  now(): number;
  /** Milliseconds since the epoch (`Date.now()`): the times shown in the tooltips. */
  wallNow(): number;
}

export const SYSTEM_CLOCK: Clock = { now: monotonicNow, wallNow: () => Date.now() };
