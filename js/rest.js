// The rest timer's arithmetic, kept apart from the screen so it can be tested without one.
//
// Like js/emom.js and js/iso.js, nothing here cares how often it is called: every reading comes
// off the wall clock, so a phone that was locked for two minutes reads exactly where it should.

/** How much one tap on the rest bar moves the rest. */
export const REST_STEP_SECONDS = 15;

/** The shortest and longest rest the buttons will set. */
export const REST_MIN_SECONDS = 15;
export const REST_MAX_SECONDS = 15 * 60;

/**
 * Where a rest has got to.
 *
 * Running, the timer counts down what is left. Past the end it does not stop at "Go" any more: it
 * counts up the whole rest taken, because how long somebody actually rested is the number they
 * want once the planned one is spent, and `over` is how far past the plan that is.
 *
 * `fill` is the share of the planned rest still left, 0 to 100, for the track.
 */
export function restReading({ startedAt, totalSeconds, now }) {
  const elapsedMs = Math.max(0, now - startedAt);
  const totalMs = totalSeconds * 1000;
  const remainingMs = totalMs - elapsedMs;
  if (remainingMs > 0) {
    return {
      state: 'running',
      seconds: Math.ceil(remainingMs / 1000),
      over: 0,
      fill: totalMs ? (remainingMs / totalMs) * 100 : 0,
    };
  }
  const elapsed = Math.floor(elapsedMs / 1000);
  return { state: 'ready', seconds: elapsed, over: Math.max(0, elapsed - totalSeconds), fill: 0 };
}

/** The planned rest after one tap, kept between the bounds. */
export function adjustedRest(totalSeconds, direction) {
  const next = totalSeconds + direction * REST_STEP_SECONDS;
  return Math.min(REST_MAX_SECONDS, Math.max(REST_MIN_SECONDS, next));
}

/** 2:05, the way every clock on this screen writes a duration. */
export function clockText(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
