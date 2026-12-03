// Turns set_logs into the three approved chart series. Pure: no DOM, no storage, no dates
// beyond the ISO strings already on the rows. Everything the charts draw is decided here, so
// the drawing code never has to make a judgement about what counts.
//
// The three altitudes, and what each is for:
//
//   estimated 1RM   across the whole history, crosses blocks on purpose. Answers "am I
//                   stronger than I was". Leads once there are two or more blocks.
//   volume          per session, within a block, split prescribed from extra. Answers
//                   "did I do the work". Never compared across a block boundary.
//   reps at load    within the current block only, capped. Answers "what changed this block",
//                   which for an intermediate is the only place progress is visible at all.
//
// Volume is wrong in both directions as a strength measure, which is why it never leads alone:
// moving 3x10 at 60kg to 5x3 at 90kg reads as minus 25 percent while estimated 1RM reads plus
// 23.8 percent, and going 5 reps to 7 at an unchanged 92.5kg reads as plus 40 percent while
// estimated 1RM reads plus 5.7 percent.

import { activeSetLogs, epley1rm } from './history.js';

/** Epley drifts high above about twelve reps, so the strength series stops there. */
export const MAX_REPS_FOR_E1RM = 12;

/** Reps at load shows the current load plus the two before it. More becomes stubs. */
export const MAX_LOAD_LINES = 3;

/** Below this many points a line is a shape, not a trend, and we do not claim one. */
export const MIN_POINTS_FOR_TREND = 4;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How much a view is allowed to claim, given how much evidence exists.
 *
 *   none     nothing logged
 *   single   one session. A fact, drawn as one bar. No axis implying absent data.
 *   compare  two or three. A stated difference, never a slope.
 *   trend    four or more. A direction may be drawn.
 */
export function evidenceLevel(pointCount) {
  if (pointCount <= 0) return 'none';
  if (pointCount === 1) return 'single';
  if (pointCount < MIN_POINTS_FOR_TREND) return 'compare';
  return 'trend';
}

/** Week index from the start of the block a session belongs to, or null if it has no block. */
export function weekIndexOf(startedAt, startsOn) {
  if (!startedAt || !startsOn) return null;
  const start = Date.parse(`${startsOn}T00:00:00`);
  const at = Date.parse(startedAt);
  if (Number.isNaN(start) || Number.isNaN(at)) return null;
  return Math.floor((at - start) / (7 * DAY_MS));
}

/**
 * What this lift was prescribed under one assignment: the program it belongs to and the rep range
 * of every slot holding it. Two assignments that agree on this are one block for this lift.
 *
 * Null for a session with no assignment, which is its own kind of block.
 */
function prescriptionOf(assignment, exerciseId) {
  if (!assignment) return null;
  const ranges = new Set();
  for (const day of assignment.snapshot?.days ?? []) {
    for (const item of day.items ?? []) {
      if (item.exercise_id === exerciseId) {
        ranges.add(`${item.target_reps_low ?? ''}-${item.target_reps_high ?? ''}`);
      }
    }
  }
  return `${assignment.template_id ?? ''}|${[...ranges].sort().join(',')}`;
}

/**
 * A block is a run of sessions under one prescription for this lift, and NOT an assignment.
 *
 * It used to be an assignment, on the grounds that a snapshot freezes the rep range so an
 * assignment boundary is a prescription change. That stopped being true when sending an update
 * became a new assignment: fixing a rest time hands every client a fresh row with the same rep
 * ranges, and each one cut a block. Measured on a real client, seven assignments of one program in
 * eleven weeks, so a shoulder press logged at 9, 9, 9 and then 12, 11, 11 at the same 35 lb was
 * drawn as two blocks of one session each, and the screen said "First session logged" under the
 * second one. The comparison the whole product exists to show was the one it hid.
 *
 * So a new block starts where the program changes or where this lift's rep range does, which is
 * the change that makes volume incomparable. Consecutive only: going back to an old program after
 * a different one is a third block, not a return to the first.
 *
 * Deloads are not decided here. A back off week is marked on an assignment and counted from that
 * assignment's own start, by the trainer and by the consistency grid alike, so a block spanning
 * several assignments still reads each session's deload off its own row.
 */
function buildBlocks(sessions, assignments, exerciseId) {
  const byId = new Map(assignments.map((a) => [a.id, a]));
  const order = [];
  let open = null;

  for (const session of [...sessions].sort((a, b) => a.started_at.localeCompare(b.started_at))) {
    const assignment = byId.get(session.assignment_id) ?? null;
    const prescription = prescriptionOf(assignment, exerciseId);
    if (!open || open.prescription !== prescription) {
      open = {
        // By position rather than by assignment, since one assignment can open two blocks when a
        // client goes back to it after another program.
        key: `block-${order.length}`,
        prescription,
        startsOn: assignment ? assignment.starts_on : session.started_at.slice(0, 10),
        index: order.length,
        label: `Block ${order.length + 1}`,
        sessionIds: new Set(),
      };
      order.push(open);
    }
    open.sessionIds.add(session.id);
  }
  return order;
}

/**
 * The whole progression for one exercise, for one client.
 *
 * Rows arriving here may include another client's, superseded ones, and retracted ones. They
 * are filtered against the session map and through activeSetLogs, so nothing that stopped
 * counting reaches a chart.
 */
export function buildProgression({ setLogs = [], sessions = [], assignments = [], exerciseId } = {}) {
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  const assignmentById = new Map(assignments.map((a) => [a.id, a]));
  const blocks = buildBlocks(sessions, assignments, exerciseId);
  const blockOfSession = new Map();
  for (const block of blocks) {
    for (const id of block.sessionIds) blockOfSession.set(id, block);
  }

  const live = activeSetLogs(setLogs).filter(
    (row) => row.exercise_id === exerciseId && sessionById.has(row.session_id) && !row.is_warmup,
  );

  // Warmups are already gone above. They are excluded everywhere on purpose: warmup load is
  // chosen by feel, so a client ramping more thoroughly would read as improving.
  const bySession = new Map();
  for (const row of live) {
    if (!bySession.has(row.session_id)) bySession.set(row.session_id, []);
    bySession.get(row.session_id).push(row);
  }

  const points = [...bySession.entries()]
    .map(([sessionId, rows]) => {
      const session = sessionById.get(sessionId);
      const block = blockOfSession.get(sessionId) ?? null;
      // The week and the deload come from the session's own assignment, which is where a back off
      // week is marked and what it is counted from. See buildBlocks.
      const assignment = assignmentById.get(session.assignment_id) ?? null;
      const week = assignment
        ? weekIndexOf(session.started_at, assignment.starts_on)
        : block
          ? weekIndexOf(session.started_at, block.startsOn)
          : null;
      const deloadWeeks = Array.isArray(assignment?.deload_weeks) ? assignment.deload_weeks : [];
      const prescribedRows = rows.filter((r) => !r.is_extra);

      // A carry or a sled records a weight and no reps, and an AMRAP records rounds. Neither
      // has a rep count, so neither can contribute to volume or to an estimated 1RM without
      // inventing a number. They stay in history and out of the arithmetic.
      const counted = (r) => Number.isFinite(r.reps) && r.reps > 0;

      // Extra sets are counted and shown, never folded into the number that carries a claim.
      const prescribed = prescribedRows.filter(counted).reduce((t, r) => t + r.weight_kg * r.reps, 0);
      const extra = rows
        .filter((r) => r.is_extra && counted(r))
        .reduce((t, r) => t + r.weight_kg * r.reps, 0);

      // Prescribed working sets only, so a max single cannot be farmed for a better line.
      //
      // A zero load is excluded, not charted as zero. A pushup genuinely has no external weight,
      // so Epley returns zero for every set of them forever, and a client going from 12 reps to
      // 15 would watch a flat line along the bottom of a chart titled Estimated 1RM. Dropping
      // the rows leaves the series empty, which is what makes buildProgression fall through to
      // the rep count as the lead instead.
      const forStrength = prescribedRows.filter(
        (r) => counted(r) && r.reps <= MAX_REPS_FOR_E1RM && r.weight_kg > 0,
      );
      const best = forStrength.reduce(
        (top, r) => {
          const value = epley1rm(r.weight_kg, r.reps);
          return top === null || value > top.value ? { value, weightKg: r.weight_kg, reps: r.reps } : top;
        },
        null,
      );

      // The two series that carry progress when load cannot. Top set, not an average, because a
      // progression is read off the best set of the session.
      const topReps = prescribedRows.reduce(
        (top, r) => (counted(r) && (top === null || r.reps > top) ? r.reps : top),
        null,
      );
      const held = (r) => Number.isFinite(r.hold_seconds) && r.hold_seconds > 0;
      const topHold = prescribedRows.reduce(
        (top, r) => (held(r) && (top === null || r.hold_seconds > top) ? r.hold_seconds : top),
        null,
      );

      return {
        sessionId,
        date: session.started_at,
        day: session.started_at.slice(0, 10),
        blockIndex: block ? block.index : 0,
        blockKey: block ? block.key : null,
        assignmentId: assignment ? assignment.id : null,
        week,
        isDeload: week !== null && deloadWeeks.includes(week),
        prescribed: Math.round(prescribed),
        extra: Math.round(extra),
        setCount: rows.length,
        extraCount: rows.filter((r) => r.is_extra).length,
        e1rm: best ? best.value : null,
        topReps,
        topHold,
        topSet: best ? { weightKg: best.weightKg, reps: best.reps } : null,
        rows: prescribedRows,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  // What kind of exercise this is, read off the rows rather than off the program.
  //
  // Derived from what happened, not from template_items.log_mode, for two reasons. The rows are
  // the record of the session and the template is only ever the intent, and a client's history
  // outlives any number of edits to the program that produced it. A trainer switching a lift
  // from weighted to bodyweight does not retroactively make last month's loaded sets unloaded.
  const anyHeld = live.some((r) => Number.isFinite(r.hold_seconds) && r.hold_seconds > 0);
  const withReps = live.filter((r) => Number.isFinite(r.reps) && r.reps > 0);
  const kind = anyHeld
    ? 'hold'
    : withReps.length && withReps.every((r) => r.weight_kg === 0)
      ? 'bodyweight'
      : 'load';

  // The number this exercise's progress is actually read from.
  const leadValue = (p) => (kind === 'hold' ? p.topHold : kind === 'bodyweight' ? p.topReps : p.e1rm);

  // A record is a point that beat everything before it. Deloads cannot set records.
  let running = null;
  for (const point of points) {
    point.isRecord = false;
    const value = leadValue(point);
    if (value === null || point.isDeload) continue;
    if (running === null || value > running) {
      point.isRecord = running !== null;
      running = value;
    }
  }

  const working = points.filter((p) => !p.isDeload);
  const currentBlock = blocks.length ? blocks[blocks.length - 1] : null;
  const currentBlockPoints = points.filter((p) => currentBlock && p.blockKey === currentBlock.key);

  return {
    exerciseId,
    blocks: blocks.map((b) => ({
      index: b.index,
      key: b.key,
      label: b.label,
      startsOn: b.startsOn,
    })),
    points,
    // The strength line spans everything and is never broken at a block boundary. Crossing
    // them is the entire reason this metric exists.
    e1rm: {
      series: points.filter((p) => p.e1rm !== null),
      evidence: evidenceLevel(working.filter((p) => p.e1rm !== null).length),
      change: changeBetween(working.filter((p) => p.e1rm !== null).map((p) => p.e1rm)),
    },
    // Volume is only ever compared inside a block.
    volume: {
      segments: blocks.map((b) => ({
        index: b.index,
        label: b.label,
        points: points.filter((p) => p.blockKey === b.key),
      })),
      evidence: evidenceLevel(currentBlockPoints.filter((p) => !p.isDeload).length),
      change: changeBetween(currentBlockPoints.filter((p) => !p.isDeload).map((p) => p.prescribed)),
    },
    // Reps and seconds carry the same shape as the strength line, and for a lift with no
    // external load they carry the only story there is.
    reps: {
      series: points.filter((p) => p.topReps !== null),
      evidence: evidenceLevel(working.filter((p) => p.topReps !== null).length),
      change: changeBetween(working.filter((p) => p.topReps !== null).map((p) => p.topReps)),
    },
    hold: {
      series: points.filter((p) => p.topHold !== null),
      evidence: evidenceLevel(working.filter((p) => p.topHold !== null).length),
      change: changeBetween(working.filter((p) => p.topHold !== null).map((p) => p.topHold)),
    },
    repsAtLoad: buildRepsAtLoad(currentBlockPoints),
    overload: buildOverload(points),
    kind,
    // Which altitude leads.
    //
    // With no external load there is no choice to make: an estimated 1RM does not exist for a
    // pushup and volume computes to zero, so the rep count or the hold is the whole story.
    //
    // With load, one block has no cross block story to tell, so volume leads. Two or more and
    // the six month question exists, so strength leads.
    leadView:
      kind === 'hold' ? 'hold' : kind === 'bodyweight' ? 'reps' : blocks.length >= 2 ? 'e1rm' : 'volume',
    totalSessions: points.length,
  };
}

/** A dip this deep is worth asking a human about. Not worth asserting anything about. */
export const DELOAD_SUGGESTION_DROP = 0.1;

/**
 * Weeks that look like a back off week and are not marked as one.
 *
 * This is the only place inference is allowed, and it never produces a label. It produces a
 * question, shown to the trainer and to nobody else. Measured against noisy data the same rule
 * flagged every unplanned dip it was given, so as an assertion to a client it would be a lie
 * roughly as often as it was right. As a prompt to the one person who knows what they
 * prescribed, over asking costs a dismissed suggestion.
 *
 * It also cannot resolve in time to be an assertion: a drop only becomes distinguishable from
 * a decline once the client comes back and lifts heavy again, which is a week after they
 * needed to read it as intentional.
 */
export function suggestDeloadWeeks(progression) {
  const suggestions = [];
  let best = null;

  for (const point of progression.points) {
    if (point.topSet === null) continue;
    const load = point.topSet.weightKg;

    // An assignment to mark it on, since that is where a back off week is stored. A session with
    // no program behind it has nowhere to hold the answer, so it is not asked about.
    if (
      best !== null && !point.isDeload && point.week !== null && point.assignmentId &&
      load <= best * (1 - DELOAD_SUGGESTION_DROP)
    ) {
      suggestions.push({
        assignmentId: point.assignmentId,
        blockIndex: point.blockIndex,
        week: point.week,
        day: point.day,
        sessionId: point.sessionId,
        dropPercent: Math.round((1 - load / best) * 1000) / 10,
      });
    }
    if (best === null || load > best) best = load;
  }

  // One suggestion per week, since a week can hold more than one session of the same lift.
  const seen = new Set();
  return suggestions.filter((s) => {
    const key = `${s.assignmentId}:${s.week}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function changeBetween(values) {
  if (values.length < 2) return null;
  const first = values[0];
  const last = values[values.length - 1];
  return {
    first,
    last,
    absolute: Math.round((last - first) * 100) / 100,
    percent: first === 0 ? null : Math.round(((last - first) / first) * 1000) / 10,
  };
}

/**
 * One line per working load inside the current block, most recent loads last, capped.
 *
 * The cap exists because this view fails in two opposite directions. Across six months an
 * intermediate uses one or two loads, so there is no staircase to see, and a novice uses
 * thirteen, so it becomes stubs. Scoped to a block and capped at three, both read.
 */
function buildRepsAtLoad(blockPoints) {
  const byLoad = new Map();
  for (const point of blockPoints) {
    if (point.isDeload) continue;
    for (const row of point.rows) {
      // Same rule as volume: no rep count, no line on this chart.
      if (!Number.isFinite(row.reps) || row.reps <= 0) continue;
      if (!byLoad.has(row.weight_kg)) byLoad.set(row.weight_kg, new Map());
      const perSession = byLoad.get(row.weight_kg);
      // The top set of that load in that session, which is what a progression reads.
      const existing = perSession.get(point.sessionId);
      if (!existing || row.reps > existing.reps) {
        // The session id rides along on the point rather than staying only the map key, so a
        // caller can mark the session a reader has focused on this chart as well as the others.
        perSession.set(point.sessionId, {
          sessionId: point.sessionId, day: point.day, date: point.date, reps: row.reps,
        });
      }
    }
  }

  const lines = [...byLoad.entries()]
    .map(([loadKg, perSession]) => {
      const points = [...perSession.values()].sort((a, b) => a.date.localeCompare(b.date));
      return { loadKg, points, lastSeen: points[points.length - 1].date };
    })
    .sort((a, b) => a.lastSeen.localeCompare(b.lastSeen));

  const shown = lines.slice(-MAX_LOAD_LINES);
  return {
    lines: shown,
    hiddenCount: lines.length - shown.length,
    evidence: evidenceLevel(Math.max(0, ...shown.map((l) => l.points.length))),
  };
}

/** Two loads closer than this are the same load: a pound converted to kilograms and back drifts. */
const SAME_LOAD_KG = 0.05;

/**
 * Progressive overload, session by session: the heaviest working weight, the reps done at it, and
 * the total work.
 *
 * These are the three numbers somebody reads progressive overload off, and the other views only
 * hand them over sideways. Estimated 1RM folds weight and reps into one number nobody lifted, and
 * volume says how much without saying at what. So each point carries the actual weight that was on
 * the bar and the actual reps, as logged.
 *
 * The top set is the heaviest prescribed working set, and its reps are the most done at that
 * weight that session. Prescribed only, for the reason the strength line gives: a max single
 * added beyond the plan is not the working weight. Volume counts every set performed, prescribed
 * and added, because the question this view asks is how much work the session held.
 *
 * `beat` says what moved against the last working session, in order of what a lifter cares about
 * first: more weight, then more reps at the same weight, then more total work. A deload never
 * beats anything and is never the thing beaten, since a planned back off week is not the bar.
 */
export function buildOverload(points) {
  const series = [];
  let previous = null;
  for (const point of points) {
    const loaded = point.rows.filter((r) => Number.isFinite(r.reps) && r.reps > 0 && r.weight_kg > 0);
    if (!loaded.length) continue;
    const weightKg = Math.max(...loaded.map((r) => r.weight_kg));
    const atTop = loaded.filter((r) => Math.abs(r.weight_kg - weightKg) < SAME_LOAD_KG);
    const reps = Math.max(...atTop.map((r) => r.reps));
    const volumeKg = point.prescribed + point.extra;

    let beat = null;
    if (previous && !point.isDeload) {
      const heavier = weightKg - previous.weightKg >= SAME_LOAD_KG;
      const same = Math.abs(weightKg - previous.weightKg) < SAME_LOAD_KG;
      if (heavier) beat = 'weight';
      else if (same && reps > previous.reps) beat = 'reps';
      else if (weightKg - previous.weightKg > -SAME_LOAD_KG && volumeKg > previous.volumeKg) beat = 'volume';
    }

    const entry = {
      sessionId: point.sessionId,
      date: point.date,
      day: point.day,
      blockIndex: point.blockIndex,
      isDeload: point.isDeload,
      weightKg,
      reps,
      setsAtTop: atTop.length,
      sets: loaded.map((r) => ({ weightKg: r.weight_kg, reps: r.reps })),
      prescribedKg: point.prescribed,
      extraKg: point.extra,
      volumeKg,
      beat,
    };
    series.push(entry);
    if (!point.isDeload) previous = entry;
  }

  const working = series.filter((p) => !p.isDeload);
  // Compared against the session before, not the first one ever, because that is the question
  // somebody standing at the rack has: did I do more than last time.
  const recent = working.slice(1).slice(-8);
  return {
    series,
    evidence: evidenceLevel(working.length),
    beaten: recent.filter((p) => p.beat).length,
    compared: recent.length,
  };
}
