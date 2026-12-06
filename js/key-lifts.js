// The key lifts overview: one small card per lift that matters, each on its own scale.
//
// The lift charts further down the progress screen answer "how is this one lift going", one lift at
// a time behind a picker. The question somebody training for size actually opens the screen with
// is a different one: are all of my main lifts still moving. Answering that one lift at a time
// means tapping through seven of them and holding the last six in your head. So this answers it
// across lifts, and a card is the way into the full charts for its lift.
//
// One card per lift and never one chart for all of them: a lateral raise and a hip thrust are a
// factor of five apart in load, and on a shared axis every small lift is a flat line.
//
// Pure: no DOM, no storage. js/progression.js does the reading of set_logs; this only summarises
// what it built.

import { epley1rm } from './history.js';

/** How far back the "what changed" line looks. Long enough to see a trend, short enough to be now. */
export const CHANGE_WINDOW_DAYS = 56;

/** Sessions in a row with nothing moved before a lift reads as stalled. */
export const STALL_SESSIONS = 3;

/** How many sessions the little line draws. */
export const SPARK_POINTS = 10;

const SAME_LOAD_KG = 0.05;
const DAY_MS = 86_400_000;

/**
 * The lifts the overview offers by default: the current program's lifts that are logged as weight
 * and reps or as bodyweight reps, in the trainer's order, and only those with something logged.
 * Holds and anything not logged are left out, since neither has an overload line to draw.
 */
export function programLifts(snapshot, doneIds) {
  const seen = new Set();
  const out = [];
  const days = [...(snapshot?.days ?? [])].sort((a, b) => a.day_index - b.day_index);
  for (const day of days) {
    const items = [...(day.items ?? [])].sort((a, b) => a.order_index - b.order_index);
    for (const item of items) {
      const mode = item.log_mode ?? 'weight_reps';
      if (mode !== 'weight_reps' && mode !== 'bodyweight_reps') continue;
      if (item.is_logged === false) continue;
      if (seen.has(item.exercise_id) || !doneIds.has(item.exercise_id)) continue;
      seen.add(item.exercise_id);
      out.push(item.exercise_id);
    }
  }
  return out;
}

/**
 * One card's worth of numbers, from a lift's progression.
 *
 * A loaded lift reads off the overload series (the weight on the bar and the reps at it) and its
 * line is estimated 1RM, the one number where a rep added at the same weight still draws as
 * progress. A bodyweight lift reads off its top set reps. Returns null for a lift with neither,
 * which is a hold or nothing logged.
 *
 * `status`:
 *   new       fewer than two sessions, so nothing to compare yet
 *   moving    more weight or more reps in at least one of the last three sessions
 *   stalled   three sessions in a row with nothing moved. The one that says change something
 *   holding   anything else: a lift with too few sessions to call stalled and nothing moved yet
 */
export function keyLiftCard(progression, { now = Date.now() } = {}) {
  const loaded = progression.overload.series.filter((p) => !p.isDeload);
  if (loaded.length) return loadCard(progression.exerciseId, loaded, now);
  const reps = progression.reps.series.filter((p) => !p.isDeload && p.topReps !== null);
  if (reps.length) return repsCard(progression.exerciseId, reps, now);
  return null;
}

function loadCard(exerciseId, series, now) {
  const last = series[series.length - 1];
  const beats = series.slice(1).map((p) => p.beat === 'weight' || p.beat === 'reps');
  const baseline = baselineOf(series, now);
  let change = null;
  if (baseline && baseline !== last) {
    const dKg = last.weightKg - baseline.weightKg;
    if (Math.abs(dKg) >= SAME_LOAD_KG) change = { kind: 'weight', kg: dKg };
    else change = { kind: 'reps', reps: last.reps - baseline.reps, atKg: last.weightKg };
  }
  return {
    exerciseId,
    kind: 'load',
    top: { weightKg: last.weightKg, reps: last.reps },
    lastDate: last.date,
    spark: series.slice(-SPARK_POINTS).map((p) => epley1rm(p.weightKg, p.reps)),
    change,
    since: change ? baseline.date : null,
    status: statusOf(beats),
  };
}

function repsCard(exerciseId, series, now) {
  const last = series[series.length - 1];
  const beats = series.slice(1).map((p, i) => p.topReps > series[i].topReps);
  const baseline = baselineOf(series, now);
  return {
    exerciseId,
    kind: 'reps',
    top: { weightKg: null, reps: last.topReps },
    lastDate: last.date,
    spark: series.slice(-SPARK_POINTS).map((p) => p.topReps),
    change: baseline && baseline !== last ? { kind: 'reps', reps: last.topReps - baseline.topReps, atKg: null } : null,
    since: baseline && baseline !== last ? baseline.date : null,
    status: statusOf(beats),
  };
}

/** The oldest session inside the window, which is what "in 8 weeks" is measured from. */
function baselineOf(series, now) {
  const from = now - CHANGE_WINDOW_DAYS * DAY_MS;
  return series.find((p) => Date.parse(p.date) >= from) ?? null;
}

function statusOf(beats) {
  if (!beats.length) return 'new';
  const recent = beats.slice(-STALL_SESSIONS);
  if (recent.some(Boolean)) return 'moving';
  return recent.length >= STALL_SESSIONS ? 'stalled' : 'holding';
}

export const STATUS_WORDS = {
  new: 'New',
  moving: 'Moving',
  holding: 'Holding',
  stalled: 'Stalled',
};
