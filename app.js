// The client logging screen. Step 2 of the build order, against seeded data.
//
// The rules this screen exists to satisfy, from CLAUDE.md:
//   the next set is always the largest target on screen
//   last session's weight and reps for that exact exercise and set index are pre-filled
//   an identical set is one tap, with no confirmation anywhere
//   steppers, not a keyboard, and the keyboard only after an explicit tap
//   the rest timer starts on its own and never needs scrolling to
//   writes are optimistic and the UI never waits on the adapter
//   undo the last set is available for the whole session
//
// The adapter is the only persistence surface here. This file never touches IndexedDB.

import { makeRecord, getDeviceId } from './js/storage.js';
import { createWriteQueue } from './js/write-queue.js';
import { boot, gate } from './js/boot.js';
import './js/press.js';
import { mountShell } from './js/nav.js';
import { lastPerformance, bestEstimated1rm, epley1rm, activeSetLogs } from './js/history.js';
import { HOLD_DELAY_MS, HOLD_START_MS, nextHoldInterval } from './js/hold.js';
import { openingWeight, openingCopy } from './js/prefill.js';
import { planForItem, nextSteppers, incrementOf } from './js/plan.js';
import { nextAfter, supersetOf } from './js/superset.js';
import { targetLine } from './js/program.js';
import { pickDay, sortedDays, sortedItems, currentAssignment, latestAssignment, dayTitle } from './js/snapshot.js';
import {
  pastDayFrom, noonOn, resumeAnchor, shiftedClock, sessionsBefore, assignmentOn,
} from './js/past.js';
import { localDayOf } from './js/dates.js';
import {
  emomBlock, emomCursor, emomStart, emomResume, emomAdvance, emomWhere, emomAddMinute,
  emomChangeRounds, emomBlockFor,
} from './js/emom.js';
import { mountEmomView, drawEmom, readyEmom, emomSummary } from './js/emom-view.js';
import { createCountdown, windowCues, cueKey } from './js/countdown.js';
import { openSession, replaySession, loadSessions, sessionDuration } from './js/session.js';
import { FEELINGS, composeNote, parseNote } from './js/feel.js';
import { NO_PROGRAM_YET } from './js/program-view.js';
import { publishSync } from './js/sync-status.js';
import { buildProgression } from './js/progression.js';
import { renderOverloadChart, renderRepsChart, renderHoldChart } from './js/charts.js';
import { overloadHeadline, overloadCaption, renderOverloadList } from './js/overload-view.js';
import { trackFill } from './js/track.js';
import { restReading, adjustedRest, clockText, REST_MIN_SECONDS, REST_MAX_SECONDS } from './js/rest.js';
import { isPending, overviewRows, renderOverview, positionLine, liftRuns } from './js/workout-view.js';
import { lastTrainedAt, sinceLabel } from './js/since.js';
import { swappedItem, programmed, swapSlot, swapsFromRows, recentSwaps, swapChoices } from './js/swap.js';
import { ISO_LEAD_MS, isoMarks, isoReading, isoSeconds, isoClock, isoLine, isoSparks } from './js/iso.js';
import {
  unit,
  toDisplay,
  fromDisplay,
  formatWeight,
  loadLabel,
  loadValue,
  stepSize as snapStep,
  loadUnit,
  mountUnitSetting,
  onUnitChange,
} from './js/units.js';

const el = (id) => document.getElementById(id);
const ui = {
  screen: document.querySelector('.screen'),
  dayJump: el('day-jump'),
  dayJumpLabel: el('day-jump-label'),
  dayJumpPos: el('day-jump-pos'),
  overview: el('overview'),
  overviewBody: el('overview-body'),
  returnBar: el('return-bar'),
  returnTo: el('return-to'),
  exerciseName: el('exercise-name'),
  setPosition: el('set-position'),
  target: el('target'),
  lastTime: el('last-time'),
  prChip: el('pr-chip'),
  notice: el('notice'),
  controls: el('controls'),
  done: el('done'),
  doneTitle: el('done-title'),
  doneStat: el('done-stat'),
  feel: el('feel'),
  feelAsk: el('feel-ask'),
  feelChips: el('feel-chips'),
  feelMore: el('feel-more'),
  feelNote: el('feel-note'),
  feelText: el('feel-text'),
  feelDone: el('feel-done'),
  rest: el('rest'),
  restFill: el('rest-fill'),
  restLabel: el('rest-label'),
  restTime: el('rest-time'),
  restLess: el('rest-less'),
  restMore: el('rest-more'),
  undo: el('undo'),
  typeToggle: el('type-toggle'),
  skip: el('skip'),
  end: el('end'),
  dayPicker: el('day-picker'),
  repsUnit: el('reps-unit'),
  addSet: el('add-set'),
  stepperWeight: el('stepper-weight'),
  stepperReps: el('stepper-reps'),
  weightValue: el('weight-value'),
  weightUnit: el('weight-unit'),
  weightInput: el('weight-input'),
  weightUp: el('weight-up'),
  weightDown: el('weight-down'),
  repsValue: el('reps-value'),
  repsInput: el('reps-input'),
  repsUp: el('reps-up'),
  repsDown: el('reps-down'),
  log: el('log'),
  logLabel: el('log-label'),
  logSub: el('log-sub'),
  iso: el('iso'),
  isoLine: el('iso-line'),
  isoTime: el('iso-time'),
  isoFill: el('iso-fill'),
  isoMark: el('iso-mark'),
  isoBurst: el('iso-burst'),
  emomHost: el('emom-host'),
  swapOpen: el('swap-open'),
  swapper: el('swapper'),
  swapTitle: el('swap-title'),
  swapSearch: el('swap-search'),
  swapList: el('swap-list'),
  swapCancel: el('swap-cancel'),
  chartOpen: el('chart-open'),
  liftchart: el('liftchart'),
  liftchartTitle: el('liftchart-title'),
  liftchartValue: el('liftchart-value'),
  liftchartPlot: el('liftchart-plot'),
  liftchartCaption: el('liftchart-caption'),
  liftchartList: el('liftchart-list'),
  liftchartAll: el('liftchart-all'),
  liftchartClose: el('liftchart-close'),
  rehearseBar: el('rehearse-bar'),
  rehearseWhat: el('rehearse-what'),
};

const state = {
  storage: null,
  client: null,
  assignment: null,
  day: null,
  plan: [],
  cursor: 0,
  sessionRecord: null,
  sessionWritten: false,
  sessionClosed: false,
  logged: [],
  // How the session felt, and anything the client wanted to say about it. Held apart from
  // sessions.client_note, which is the two of them composed into one line, so that a redraw does
  // not have to take the stored note back apart every time. Both are null and empty until asked.
  feel: null,
  feelText: '',
  // Whether what the client said has been submitted. How it felt and the note are held in
  // memory until Done, so the card has a submit moment and an answer to it. Logged sets are
  // never held this way: see the note on the Done button in index.html.
  feelSaved: false,
  // Whether the note field has been opened. A tap, never a default: this screen does not raise a
  // keyboard on its own anywhere else either.
  feelTyping: false,
  // The overview panel, open or not. A state of this screen, not a layer over it.
  overview: false,
  // What the notice band is saying, or null. Held here rather than written straight to the DOM
  // because the way back shares that band and one of them has to yield.
  notice: null,
  // A lift stepped away from that still owes sets, or null. Held as the entry rather than an
  // index for the same reason the undo stack is: adding a set moves indexes and moves nothing
  // else.
  returnTo: null,
  best: new Map(),
  increments: new Map(),
  equipment: new Map(),
  // Every lift this client can read, their trainer's and the shared library, for the swap chooser.
  exercises: [],
  // Session start times by id, the history the plan was prefilled from, kept so a swap prefills the
  // new lift from the same history rather than from one that includes the session being logged.
  historyStarts: new Map(),
  // The swap chooser, open or not, what has been typed into it, and the lifts this slot was swapped
  // to before. A state of the screen like the overview, never a layer over it.
  swapping: false,
  swapQuery: '',
  // The lift's progress panel, open or not, and the progression it draws, which is read when it
  // opens rather than kept: the session being logged is part of it and grows with every set.
  charting: false,
  chartData: null,
  swapRecent: [],
  // Placeholder only. Every real value comes from history or from js/prefill.js before the
  // first render, so nothing this file invents ever reaches a stepper.
  weightKg: 0,
  reps: 5,
  restEndsAt: 0,
  restTotal: 0,
  restStartedAt: 0,
  restSlot: null,
  restHandle: null,
  typing: false,
  // The clock-led day, or null for every other day. Held as one object so that leaving the day
  // clears the whole thing: a half torn down EMOM is an interval that keeps writing rows against
  // a session the client has moved on from.
  //
  //   block   js/emom.js, frozen from the day's snapshot
  //   cursor  where the clock is: windows done, when this window began, how long it gets. Null
  //           windowStartedAt means the start control has not been pressed yet
  //   rows    the set_logs rows this block has written, which is what a reload reads its position
  //           back off. Not a count kept beside them: the rows are the count
  //   view    the mounted js/emom-view.js handles
  //   handle  the interval, cleared on every path out of this day
  emom: null,
  // A hold being timed, or null. { entry, startedAt, marks, passed, handle, wake }. startedAt is
  // the press, and the hold itself begins ISO_LEAD_MS after it. Every reading comes off the wall
  // clock through js/iso.js, so the interval can be throttled or stopped without the number
  // drifting. See js/iso.js for the shape and why it counts up.
  iso: null,
  // A workout logged after the fact, or null for today. { day, editing, before }: the local
  // 'YYYY-MM-DD' it is landing on, whether its session row exists yet, and the instant the prefill
  // history is cut at. See js/past.js.
  past: null,
  // Every time this screen writes down goes through here. The wall clock, except on a past day,
  // where js/past.js shiftedClock moves it back to that day and lets it keep ticking.
  clock: () => new Date().toISOString(),
};

// ------------------------------------------------------------------ units
//
// The conversion itself lives in js/units.js, because the progress and trainer screens print
// weights too and used to hardcode kilograms while this screen quietly respected the setting.
// What stays here is the one part that is about this screen: which increment applies to the lift
// currently on the steppers.

/** The smallest load change this lift can make, in whatever unit is being read. */
function stepSize(entry = currentEntry()) {
  return snapStep(entry && incrementOf(entry.item, state.increments.get(entry.item.exercise_id)));
}

// ------------------------------------------------------------------ optimistic writes

// Serial, and a write that stalls is held and run again ahead of the next one rather than dropped.
// See js/write-queue.js.
//
// Held writes also try again on their own, because "the next write" may never come. The note on
// the summary card is the last thing anybody writes in a session: a client pressed Done, the note
// stalled, and with no set left to log it sat in memory until the app was closed, then was gone.
const RETRY_HELD_MS = 15000;
let retryTimer = null;

// A stall is the one failure that is NOT on this device, so "saved on this device only" would be
// the notice claiming a row it does not have. It is not the generic stalled message either, which
// says only to close the app: that used to throw away the very set it was about, and now it does
// not, because a stalled write is also kept in localStorage and put back on the next open (see
// keptWrites in js/storage.js). So this says what is true here: it is still trying, closing the
// app is the cure if it stays stuck, and closing it costs nothing.
const NOT_SAVED_YET =
  'Not saved yet, still trying. If this stays, close the app completely and reopen it. Nothing you logged will be lost.';

const writes = createWriteQueue({
  onStall: () => {
    showNotice(NOT_SAVED_YET, 'attention');
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => writes.retry(), RETRY_HELD_MS);
  },
  // Whatever was held has landed, so a notice still saying otherwise is now the wrong one. And the
  // rows are on the device but not on the server: the flush that followed the original write ran
  // while they were still stuck, and nothing else is about to send them.
  onSaved: () => {
    clearTimeout(retryTimer);
    if (state.notice?.text === NOT_SAVED_YET) clearNotice();
    flushSoon();
  },
  onError: (error) => showNotice(`Saved on this device only. ${error.message}`, 'attention'),
});

function write(task) {
  writes.add(task);
}

// Coming back from a lock is when a held write is most likely to go through, and waiting for the
// next tap would leave the notice up through a whole rest period for nothing.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') writes.retry();
});

/**
 * How long a flush waits for the tap after it. Comfortably inside a rest period, so a set is on
 * the server before the next one is done, and long enough that undo, adjust, log again is one
 * push rather than three.
 */
const FLUSH_DELAY_MS = 2000;
let flushTimer = null;

/**
 * Get what has been logged off this phone, soon, without the screen waiting for it.
 *
 * The gap this closes: the outbox used to be flushed by boot.js and by nothing else, so a set
 * reached the server when a page next loaded and at no other moment. Somebody could log an entire
 * session, lock the phone and walk out, and their trainer would see nothing until they happened to
 * open the app again. It worked as well as it did only because the tab bar is real links, so
 * changing tabs is a page load.
 *
 * Behind the write queue, not beside it. The row this is called for is written by a task already
 * on that queue, and a flush that read the outbox first would push everything except the set that
 * prompted it, then report a clean queue.
 *
 * push() rather than sync(): a pull would rewrite the program, the day and the session while this
 * screen holds all three in memory. See js/storage.js.
 *
 * Failure is silent here, and that is deliberate. The queue keeps whatever did not land, boot.js
 * and the connectivity listeners will try again, and the one thing this screen owes somebody mid
 * set is that nothing interrupts them over a network that is coming back on its own. A write the
 * server actively refused is a different matter and still reaches the shell through publishSync,
 * which nav.js surfaces quietly and without moving anything.
 */
function flushSoon() {
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    writes.after(() => state.storage.push().then(publishSync, () => {}));
  }, FLUSH_DELAY_MS);
}

/**
 * Changes the session row, and keeps the copy this file is holding in step with it.
 *
 * The copy used to drift, and it was a trap with the pin already pulled. Closing a session wrote
 * `completed_at` into a spread of `state.sessionRecord` and left the original reading null, which
 * is why undo has to ask `state.sessionClosed` rather than believe the row in its hand. That was
 * survivable while closing was the only thing anybody wrote. The moment a second writer spread
 * that same stale record, saving a note would have quietly reopened a finished session, and the
 * session would have gone on offering itself up for resume for six hours.
 *
 * So there is one writer now and it updates both. Nothing awaits it, per the optimistic rule.
 * `onWritten` runs once the row is on the device, for the one caller that has to say so.
 */
function stampSession(patch, { onWritten = null } = {}) {
  const next = { ...state.sessionRecord, ...patch, updated_at: new Date().toISOString() };
  state.sessionRecord = next;
  write(async () => {
    await state.storage.put('sessions', next);
    if (onWritten) onWritten();
  });
  return next;
}

function showNotice(text, tone = 'neutral') {
  state.notice = { text, tone };
  paintNotice();
}

function clearNotice() {
  state.notice = null;
  paintNotice();
}

/**
 * The notice band, which the way back also sits in.
 *
 * Two rows there is one row too many. This screen fits a 640px tall phone with about five pixels
 * to spare, so a message stacked on top of the return control is what finally pushes it into
 * scrolling, and it must never scroll. They do not both need to be there: the header already names
 * the lift and the set, which is what a neutral message is confirming, while the return control is
 * the only thing on screen that knows a lift was left behind.
 *
 * An attention notice is a refused write and outranks both. That one is not confirmation of
 * something the client just did, it is the only place the app says a set is on this device alone.
 */
function paintNotice() {
  // The panel is a full answer to where the client is and what is left, so nothing sits above it.
  const crowded = state.overview || !ui.returnBar.hidden;

  // A neutral message that cannot be shown is dropped rather than queued. It is a momentary
  // acknowledgement of a tap that has already happened, so holding it would mean "Extra set added"
  // surfacing minutes later when a lift finishes and frees the band. A refused write is kept,
  // because that one is still true whenever it gets to be said.
  if (state.notice && crowded && state.notice.tone !== 'attention') state.notice = null;

  // What survives is either a neutral message with room for it or a refused write, and the second
  // waits for the panel to close rather than being dropped, because it is still true then.
  const notice = state.notice;
  const shown = Boolean(notice) && !state.overview;

  ui.notice.hidden = !shown;
  if (!shown) return;
  ui.notice.textContent = notice.text;
  ui.notice.dataset.tone = notice.tone;
}

// ------------------------------------------------------------------ loading

async function loadClientData(storage, clientId) {
  const client = await storage.get('clients', clientId);
  // Shared with the Programs tab, so the two screens cannot disagree about which program this
  // person is on.
  const assignment = await currentAssignment(storage, clientId);
  const sessions = await loadSessions(storage, clientId);
  return { client, assignment, sessions };
}

/**
 * The planned sets, in order, each already carrying the prefill it needs.
 *
 * The decisions live in js/plan.js so they can be tested without a DOM. What is left here is the
 * part that genuinely needs the adapter: reading this client's history for each lift, and reading
 * the live exercises table for equipment and increments.
 *
 * `exclude` is the session currently being resumed. Its rows must not reach the prefill, because
 * the prefill reads the most recent session and a session still in progress is the most recent
 * one, which would rebuild the plan as a copy of the sets already logged.
 */
async function buildPlan(storage, day, sessions, { exclude = null } = {}) {
  const sessionStartById = new Map(
    sessions.filter((session) => session.id !== exclude).map((s) => [s.id, s.started_at]),
  );
  state.historyStarts = sessionStartById;
  const plan = [];

  for (const item of sortedItems(day)) {
    // Cardio intervals and anything else the trainer marked as not logged are shown on the
    // day, never stepped through. Recording a number nobody measured is worse than recording
    // nothing.
    if (item.is_logged === false) continue;

    const { previous, opening } = await historyFor(storage, item, sessionStartById);
    plan.push(...planForItem(item, previous, opening));
  }

  return plan;
}

/**
 * What one lift's sets are prefilled from: its last session, its opening weight, and its best.
 *
 * Split out of buildPlan so a swap reads the new lift exactly the way the plan read the old one. A
 * swapped lift that prefilled any other way would be the one lift in the day whose numbers came
 * from somewhere the rest did not.
 */
async function historyFor(storage, item, sessionStartById) {
  const rows = await storage.query('set_logs', { exercise_id: item.exercise_id });
  const mine = rows.filter((row) => sessionStartById.has(row.session_id));
  const previous = lastPerformance(mine, sessionStartById);

  state.best.set(item.exercise_id, bestEstimated1rm(mine, sessionStartById));

  // The trainer's starting_weight_kg is the real answer for a lift with no history. When it is
  // blank, prefill.js falls back to a fact about the equipment rather than a guess about the
  // person, deliberately light.
  //
  // Optional chaining on the snapshot, deliberately. A snapshot is frozen JSON that can be
  // written by the seed, by the builder, by an importer, or by hand, and one missing nested
  // field must not take the whole logging screen down to a blank page mid gym. The live
  // exercises table is the fallback, which is also where increment_kg is read from anyway.
  const opening = openingWeight({
    startingWeightKg: item.starting_weight_kg ?? null,
    equipment: item.exercise?.equipment ?? state.equipment.get(item.exercise_id) ?? null,
    incrementKg: incrementOf(item, state.increments.get(item.exercise_id)),
  });

  return { previous, opening };
}

// ------------------------------------------------------------------ rendering

function currentEntry() {
  return state.plan[state.cursor] ?? null;
}

/**
 * The planned sets of one lift: the run of entries around this one that share its item.
 *
 * By item identity rather than by exercise id, which is what a day that programs the same carry
 * at the top and the bottom needs. Filtering the whole plan by exercise id made those two into
 * one lift of eight sets, so the counter read "set 1 of 8" on the first of four.
 */
function runOf(entry) {
  const at = state.plan.indexOf(entry);
  if (at < 0) return [];
  let from = at;
  let to = at;
  while (from > 0 && state.plan[from - 1].item === entry.item) from -= 1;
  while (to < state.plan.length - 1 && state.plan[to + 1].item === entry.item) to += 1;
  return state.plan.slice(from, to + 1);
}

function render() {
  const entry = currentEntry();
  renderHeader();
  renderReturn();
  // After the return control, never before: which of the two gets the band depends on whether the
  // other one is in it.
  paintNotice();

  // The chart button rides on the set line, so it is there whenever a lift is.
  ui.chartOpen.hidden = !entry || isEmomDay();
  // Another panel opening takes the screen from the chart, never shares it.
  if (state.swapping || state.overview || !entry || isEmomDay()) state.charting = false;
  ui.chartOpen.setAttribute('aria-expanded', String(state.charting));
  ui.chartOpen.classList.toggle('is-open', state.charting);
  ui.liftchart.hidden = !state.charting;

  // Before the overview, because the chooser is opened from inside it and replaces it.
  ui.swapper.hidden = !state.swapping;
  if (state.swapping) {
    renderSwapper();
    return;
  }

  if (state.overview) {
    renderOverviewPanel();
    return;
  }

  if (state.charting) {
    renderLiftChart();
    return;
  }

  // Before the done check, because an EMOM day has no plan and so no entry, and falling through
  // to the summary would end the session before the clock had started.
  if (isEmomDay() && !state.sessionClosed) {
    renderEmom();
    return;
  }

  if (!entry) {
    renderDone();
    return;
  }

  ui.emomHost.hidden = true;
  ui.screen.classList.remove('is-emom');
  ui.done.hidden = true;
  ui.overview.hidden = true;
  ui.screen.classList.remove('is-overview');
  ui.controls.hidden = false;
  ui.rest.hidden = false;
  ui.stepperWeight.hidden = false;
  ui.stepperReps.hidden = false;
  ui.log.hidden = false;
  ui.skip.disabled = false;
  ui.end.disabled = false;
  ui.typeToggle.disabled = false;
  ui.addSet.disabled = false;

  const exercise = entry.item.exercise;
  const siblings = runOf(entry);
  const position = siblings.indexOf(entry) + 1;

  ui.exerciseName.textContent = exercise.name;
  // The trainer's own label in front, so a lift that changed on its own after Log set reads as the
  // superset it is: "3B · Set 2 of 3" straight after "3A · Set 2 of 3".
  const grouped = supersetOf(state.plan, entry) ? `${entry.item.group_label.trim().toUpperCase()} · ` : '';
  ui.setPosition.textContent = entry.isWarmup
    ? `${grouped}Warmup set, ${position} of ${siblings.length}`
    : entry.isExtra
      ? `${grouped}Extra set, ${position} of ${siblings.length}`
      : `${grouped}Set ${position} of ${siblings.length}`;

  // Built from the trainer's own cells rather than reassembled from numbers, so a target of
  // '50 FT' or '1-2 RIR' reaches the client as written.
  const written = targetLine(entry.item);
  // A swapped lift says what it stands in for, on the line that says what the slot asks. Said here
  // rather than once in a notice, because the lift name at the top no longer matches the program,
  // and anybody glancing at the screen between sets should not have to remember why.
  const standIn = entry.item.origin ? `In place of ${entry.item.origin.exercise?.name ?? 'the programmed lift'}. ` : '';
  // The variation is how the lift is done ("Wide overhand", "Bench at 75-85°"), and the workout panel
  // and the Programs tab both printed it while this screen, the one the lift is done from, did not.
  // So a day with one exercise programmed twice read as the same lift twice.
  const variation = entry.item.variation ? `${entry.item.variation}. ` : '';
  ui.target.textContent = entry.isWarmup
    ? `${standIn}${variation}Warmup. Move well, save it for the working sets.`
    : `${standIn}${variation}${written || 'No target set.'}`;

  // Three different things this line can truthfully say, and they are not interchangeable. A set
  // the client has a row for at this exact index gets the date. A set made up to the trainer's
  // count gets the number it was prefilled from and says where it came from, because there is no
  // row at this index and claiming one would be the screen inventing history. Only a lift with no
  // history at all gets the first time copy.
  //
  // Both of the first two name a load through loadLabel, so a set done with nothing on it reads
  // 'Last time bodyweight for 8' rather than 'Last time 0 lb for 8'. That is the same set either
  // way: the row carries zero and always did.
  //
  // A hold is the exception, since it has seconds and no load: "Last time bodyweight for 38" is a
  // load that was never on anything and a count with no unit. It says the seconds, and a first
  // hold says nothing about bars or starting light, because there is nothing on the bar to adjust.
  const hold = entry.logMode === 'time_hold';
  ui.lastTime.textContent =
    hold && entry.lastWeightKg !== null
      ? `Last time ${entry.lastReps} seconds, ${shortDate(entry.lastOn)}`
      : hold && entry.carriedFrom
        ? `Carried from your last hold, ${entry.carriedFrom.reps} seconds.`
        : hold
          ? 'First time on this hold. Start at the goal and see where it goes.'
          : entry.lastWeightKg !== null
      ? `Last time ${loadLabel(entry.lastWeightKg)} for ${entry.lastReps}, ${shortDate(entry.lastOn)}`
      : entry.carriedFrom
        ? `Carried from your last set, ${loadLabel(entry.carriedFrom.weightKg)} for ${entry.carriedFrom.reps}.`
        : openingCopy(entry.openingSource);

  ui.target.hidden = false;
  ui.lastTime.hidden = false;

  renderValues();
  renderUndo();

  // Mid hold, the log action is the only control that means anything, and it means stop. Every
  // other way off this set would leave a clock running against a lift the client has left, so they
  // wait for the hold to end. None of them is ever more than one tap on the big button away.
  const holding = Boolean(state.iso);
  ui.skip.disabled = holding;
  ui.addSet.disabled = holding;
  ui.typeToggle.disabled = holding;
  ui.dayJump.disabled = holding;
  if (holding) ui.undo.disabled = true;
}

/** The chip top left: which day this is, and where in it the client is standing. */
function renderHeader() {
  if (!state.day) return;
  // An EMOM day has lifts but no position in them: the clock decides which station is up, and
  // "Lift 1 of 4" on a day that walks through all four every round is a number that is wrong for
  // fifteen of every sixteen minutes. Where the client is comes from the block instead.
  const position = isEmomDay()
    ? emomPositionLine()
    : positionLine(overviewRows(state.plan, state.cursor, state.day));
  ui.dayJump.hidden = false;
  ui.dayJumpLabel.textContent = dayTitle(state.day);
  ui.dayJumpPos.textContent = position;
  ui.dayJump.setAttribute('aria-expanded', String(state.overview));
  // The words say where you are and the label says what happens if you press it, because "Lower A,
  // lift 1 of 4" is a statement and this is a control. Open and closed is carried by aria-expanded
  // rather than by rewriting the name, so it does not change out from under anybody mid press.
  ui.dayJump.setAttribute('aria-label', `${dayTitle(state.day)}, ${position}. Show the whole workout.`);
}

/**
 * The whole day, as a list, in the space the controls were in.
 *
 * The header keeps the chip and the lift name and loses the target and the last time, which
 * describe one set and are the two lines this panel is a longer answer to.
 */
function renderOverviewPanel() {
  ui.done.hidden = true;
  ui.emomHost.hidden = true;
  ui.screen.classList.remove('is-emom');
  ui.controls.hidden = true;
  ui.rest.hidden = state.restTotal === 0;
  ui.overview.hidden = false;
  ui.screen.classList.add('is-overview');
  ui.target.hidden = true;
  ui.lastTime.hidden = true;
  ui.prChip.hidden = true;

  // The day as well as the plan, so the rows the trainer marked as not logged are on the list. They
  // own no sets, so js/plan.js never built them, and until now that meant the panel showed a day
  // with exercises missing out of the middle of it.
  // The panel names neither the day nor the position, because the chip that opened it is still on
  // screen saying both. See index.html.
  const rows = overviewRows(state.plan, state.cursor, state.day);
  ui.overviewBody.innerHTML = renderOverview(rows);

  // Swap acts on the lift the client is on, so it is only offered while there is one. A finished
  // session has nothing left to swap, and a clock-led day has no lift of its own to stand in for.
  ui.swapOpen.hidden = !currentEntry() || isEmomDay();

  // Always offered. It used to leave once a set was logged, because it could only have answered
  // with a refusal at that point, and a control that argues is worse than one that is not there.
  // Now that it works mid session, the moment it used to disappear is the moment it is most
  // wanted: one or two sets into the wrong day is when somebody notices.
  ui.dayPicker.hidden = false;
}

/**
 * The way back to a lift the client stepped away from.
 *
 * Set when they jump, cleared when they arrive or when that lift runs out of sets to owe. It
 * outlives any one message, which is why it is a control and not a notice: the machine frees up
 * several minutes after the app had anything to say.
 */
function renderReturn() {
  const back = state.returnTo;
  const here = currentEntry();
  // The lift, not the set. Undo can leave the cursor on a different set of the same lift the offer
  // points at, and "Back to Leg Press" while standing at the leg press is the app talking to
  // itself.
  const usable =
    back &&
    isPending(back) &&
    here &&
    back.item !== here.item &&
    !state.overview;

  if (!usable) {
    ui.returnBar.hidden = true;
    return;
  }

  const left = runOf(back).filter(isPending).length;
  ui.returnBar.hidden = false;
  ui.returnTo.textContent =
    `Back to ${back.item.exercise.name}, ${left} ${left === 1 ? 'set' : 'sets'} left`;
}

function renderValues() {
  const mode = currentEntry()?.logMode ?? 'weight_reps';

  // Each mode shows only the numbers that exist for it, rather than pretending everything is
  // sets and reps. A carry has a load and no reps. An AMRAP has a load and rounds. A pushup has
  // reps and genuinely no load, and a hold has neither: it has seconds.
  //
  // The second stepper is the one that changes meaning, and the unit label under it is what
  // says so, because a bare number mid set is not self explanatory.
  // While a hold is being timed the clock takes the seconds stepper's place: there is nothing to
  // step mid hold, and the two stacked would push this screen into scrolling.
  ui.stepperReps.hidden = mode === 'weight_only' || Boolean(state.iso);
  ui.stepperWeight.hidden = mode === 'bodyweight_reps' || mode === 'time_hold';
  ui.iso.hidden = !state.iso;
  ui.repsUnit.textContent =
    mode === 'rounds' ? 'rounds' : mode === 'time_hold' ? 'sec' : 'reps';

  // Zero on the weight stepper is a real position on the number line and also a state: this lift,
  // this set, nothing held. So the readout says BW and drops the unit beneath it, because a unit
  // is what tells you which scale a number is on and there is no number here to put on one. The
  // typing fallback keeps the digit, since that field is an actual number input and 0 is how you
  // type your way back to no load.
  const bare = state.weightKg === 0;
  ui.weightValue.textContent = loadValue(state.weightKg);
  ui.weightUnit.textContent = bare ? '' : unit();
  ui.repsValue.textContent = String(state.reps);
  ui.weightInput.value = formatWeight(state.weightKg);
  ui.repsInput.value = String(state.reps);

  const entry = currentEntry();
  const unchanged =
    entry && entry.lastWeightKg !== null && entry.lastWeightKg === state.weightKg && entry.lastReps === state.reps;

  ui.logLabel.textContent = 'Log set';
  const suffix = unchanged ? ', same as last time' : '';

  // What is about to be written, in the words of the thing being done. A pushup reading
  // "0 kg for 9" is not wrong so much as noise: there is no weight, so naming one asks the
  // reader to check a number that will always be zero.
  //
  // The same rule reaches a weighted lift performed with nothing on it, which reads 'Bodyweight
  // for 8'. This line opens a sentence, so the first character is upper cased, and that only ever
  // lands on the word: a digit has no case and '15 lb for 8' comes through untouched.
  const load = loadLabel(state.weightKg);
  const opens = load.charAt(0).toUpperCase() + load.slice(1);
  ui.logSub.textContent =
    {
      weight_only: `${opens}${suffix}`,
      rounds: `${opens}, ${state.reps} rounds${suffix}`,
      bodyweight_reps: `${state.reps} rep${state.reps === 1 ? '' : 's'}${suffix}`,
      time_hold: `${state.reps} second${state.reps === 1 ? '' : 's'}${suffix}`,
    }[mode] ?? `${opens} for ${state.reps}${suffix}`;

  paintHoldAction();
}

/**
 * What the log action says on a hold, which is the one lift where it is not "Log set".
 *
 * On a time_hold lift the big button starts the clock, and the seconds stepper above it is the
 * goal for this hold rather than the number that gets written: prefilled from last time, the way a
 * rep count is, and moved the same way. The typing fallback is still "Log set", because somebody
 * who opened the keyboard is entering a hold they timed some other way, and that has to stay
 * possible.
 */
function paintHoldAction() {
  const entry = currentEntry();
  if (!entry || entry.logMode !== 'time_hold' || state.typing) return;
  if (!state.iso) {
    ui.logLabel.textContent = 'Start hold';
    ui.logSub.textContent = `Goal ${state.reps} seconds`;
    return;
  }
  const reading = holdReading();
  ui.logLabel.textContent = reading.phase === 'lead' ? 'Cancel' : 'Stop and log';
  ui.logSub.textContent =
    reading.phase === 'lead'
      ? `Starting in ${reading.leadLeft}`
      : `${isoSeconds(reading.heldMs)} second${isoSeconds(reading.heldMs) === 1 ? '' : 's'}`;
}

function renderUndo() {
  ui.undo.disabled = state.logged.length === 0;
}

function renderDone() {
  ui.done.hidden = false;
  ui.emomHost.hidden = true;
  ui.screen.classList.remove('is-emom');
  ui.overview.hidden = true;
  ui.screen.classList.remove('is-overview');
  ui.controls.hidden = false;
  // The session is over, so there is nothing left to rest for. A countdown next to the words
  // "Session logged" is the screen telling somebody to get ready for a set that does not exist,
  // and it was also the only place the one green shared a screen with the data cyan. Undo brings
  // the timer back with the set, which is the only state where it means anything again.
  stopRest();
  ui.rest.hidden = true;
  ui.stepperWeight.hidden = true;
  ui.stepperReps.hidden = true;
  ui.log.hidden = true;
  ui.skip.disabled = true;
  // The session is already closed, so there is nothing left for this to end. It stays on screen
  // rather than vanishing, because the panel it sits in is still readable and a control that
  // moves between visits is harder to find than one that is plainly spent.
  ui.end.disabled = true;
  ui.typeToggle.disabled = true;
  ui.addSet.disabled = true;

  ui.exerciseName.textContent = state.day.name;
  ui.setPosition.textContent = '';
  ui.target.hidden = false;
  ui.lastTime.hidden = false;
  ui.target.textContent = '';
  ui.lastTime.textContent = '';

  const working = state.logged.filter((row) => !row.isWarmup);
  const sets = working.length;
  const extra = working.filter((row) => row.isExtra).length;
  const volume = working
    .filter((row) => row.logMode === 'weight_reps')
    .reduce((total, row) => total + row.weightKg * row.reps, 0);

  const duration = sessionDuration(state.logged);

  // Only a session with something in it is a success, and only a success gets the green. An
  // empty card is an invitation to start, so it keeps the neutral edge every other card has.
  ui.done.dataset.tone = sets ? 'done' : 'empty';
  ui.doneTitle.textContent = sets ? 'Session logged.' : 'Nothing logged yet.';
  // A clock-led day is scored in windows kept, never in volume. Most of an EMOM is bodyweight and
  // the loaded stations are dumbbells the app never asked the weight of, so a tonnage here would
  // read as almost nothing moved on a day that was the hardest of the week.
  ui.doneStat.textContent = !sets
    ? 'Open a set and log it when you are ready.'
    : isEmomDay()
      ? emomSummary(state.emom.block)
      : `${sets} working ${sets === 1 ? 'set' : 'sets'}${extra ? `, ${extra} added` : ''}, ` +
        `${Math.round(toDisplay(volume)).toLocaleString()} ${unit()} moved` +
        // First set to last, so it reads as the session's length rather than how long the screen
        // was open. Left off when there is nothing to measure between, a single set.
        `${duration ? ` in ${duration}` : ''}.`;

  // Only a session with something in it gets asked how it felt. "How did that feel?" under
  // "Nothing logged yet" is the app asking about a workout that did not happen.
  ui.feel.hidden = !sets;
  if (sets) renderFeel();

  // Undo stays live for the whole session, including after the last set, which is why the
  // secondary row is never hidden.
  renderUndo();
}

/**
 * The feelings row, the note, and the acknowledgement.
 *
 * Redrawn rather than mutated, the same way the day picker is, so the selected chip after a
 * reload and the selected chip after a tap cannot be built by two different pieces of code.
 */
function renderFeel() {
  ui.feelChips.innerHTML = FEELINGS.map((word) => {
    const on = state.feel === word;
    return (
      `<button type="button" class="button-secondary feel__item${on ? ' is-on' : ''}" ` +
      `data-feel="${escapeText(word)}" aria-pressed="${on}">${escapeText(word)}</button>`
    );
  }).join('');

  const said = Boolean(state.feel) || Boolean(state.feelText);
  // "Log set" produces "Logged." per the copy rules, so a question produces an answer rather than
  // staying a question with something ticked underneath it. This line is also the second place the
  // green lands, on the card's own background where it measures about 10.5:1.
  //
  // Three states now rather than two, because there is a submit in between. Asking, answered but
  // not sent, and saved. The middle one is the state the Done button exists for: something has been
  // said and the app has not been told to keep it yet.
  ui.feelAsk.textContent = state.feelSaved ? 'Saved.' : said ? 'Noted.' : 'How did that feel?';
  ui.feelAsk.dataset.state = state.feelSaved ? 'saved' : said ? 'said' : 'asking';

  // Done is live until it has been pressed, and comes back the moment anything changes. It is
  // offered on a session with nothing said as well, because "I am finished here" is a legitimate
  // thing to tell the app whether or not there is a note attached to it.
  ui.feelDone.textContent = state.feelSaved ? 'Saved' : 'Done';
  ui.feelDone.disabled = state.feelSaved;

  // The button is the way in. Once the field is open it stays open for the rest of the session,
  // because closing it would throw away a sentence somebody is halfway through typing.
  ui.feelMore.hidden = state.feelTyping;
  ui.feelNote.hidden = !state.feelTyping;
  ui.feelMore.textContent = state.feelText ? 'Edit the note' : 'Add a note';
  // Never while it has focus. Rewriting the value under a cursor moves the cursor to the end,
  // which on a phone is how a note ends up saying "shoulder tightt".
  if (document.activeElement !== ui.feelText) ui.feelText.value = state.feelText;
}

/**
 * Records how it felt, or takes the answer back.
 *
 * Tapping the chip that is already on clears it, which is the whole of undo for this control. A
 * separate clear button would be a fifth target on a four target row, and the thing being taken
 * back is one tap old.
 */
function setFeel(word) {
  state.feel = state.feel === word ? null : word;
  // Held, not written. Done is what writes.
  state.feelSaved = false;
  keepDraft();
  renderFeel();
}

/**
 * Writes what the client said onto the session row, on the Done button and nowhere else.
 *
 * IT USED TO WRITE ON EVERY TAP, and the argument for that is still in the repository history and
 * still half right: everything else on this screen writes on the action itself, so a note that
 * needed confirming was the one thing here that could be lost by walking away. What that reasoning
 * missed is that a screen with no submit has no moment of completion either, so finishing a session
 * was something that quietly happened rather than something the app ever confirmed.
 *
 * So there is a submit now, and the loss it reintroduces is answered directly rather than by
 * writing early: keepDraft holds the unsent answer in sessionStorage, so a reload during the
 * summary comes back with it rather than losing it.
 *
 * WHAT IS NOT HELD IS THE SETS. Those are written the instant they are logged and always have been.
 * A phone that dies between the last set and this button costs an unsent note, never a workout, and
 * that ordering is not negotiable: set_logs is append only precisely so a session is on disk before
 * anybody thinks about confirming anything.
 */
function saveNote() {
  if (!state.sessionRecord) return;
  const note = composeNote(state.feel, state.feelText);

  // "Saved" is said when the row is on the device and not before, and the draft is the only other
  // copy of the answer, so it goes at the same moment. Both used to happen on the press: a note
  // that then stalled read "Saved" above a notice saying it was not, and a reload lost it outright.
  // Ignored if the answer has changed since, so an older note landing late cannot call a newer
  // one saved.
  const landed = () => {
    if (composeNote(state.feel, state.feelText) !== note) return;
    state.feelSaved = true;
    dropDraft();
    renderFeel();
  };

  if (note !== (state.sessionRecord.client_note ?? null)) {
    stampSession({ client_note: note }, { onWritten: landed });
  } else if (writes.held) {
    // The row in hand already carries this note because an earlier press stamped it, and that
    // write is the one stuck. Pressing again is asking for it to be tried again.
    writes.retry();
  } else {
    landed();
  }
  // Said once, at the end, on a screen somebody is about to close. For a calisthenics block this
  // is most of what the coach needs, and it is the last thing written before the phone goes away.
  flushSoon();
  renderFeel();
}

/**
 * The unsent answer, kept where a reload can find it.
 *
 * sessionStorage rather than the session row, because the whole point is that this has not been
 * recorded yet. Keyed by the session, so a draft cannot leak onto a different workout. Wrapped
 * because private mode can refuse storage entirely, and a summary card that throws is worse than
 * one that forgets a sentence.
 */
const DRAFT_KEY = 'ptc.feel.draft';

function keepDraft() {
  if (!state.sessionRecord) return;
  try {
    sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ id: state.sessionRecord.id, feel: state.feel, text: state.feelText }),
    );
  } catch {
    // Storage denied. The answer is still on screen and Done still writes it.
  }
}

function dropDraft() {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Nothing to clean up that we are allowed to touch.
  }
}

/** Puts an unsent answer back after a reload, for this session and no other. */
function restoreDraft(sessionId) {
  try {
    const held = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null');
    if (!held || held.id !== sessionId) return false;
    state.feel = held.feel ?? null;
    state.feelText = held.text ?? '';
    state.feelTyping = Boolean(held.text);
    return true;
  } catch {
    return false;
  }
}

function shortDate(iso) {
  const date = new Date(iso);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// ------------------------------------------------------------------ rest timer

// A rest changed on the rest bar, by program slot, for the rest of this session. Somebody who
// wants three minutes between heavy squats wants it after every squat set, not just the next one,
// which is the stepper carry rule applied to the clock. It is never written anywhere: the
// trainer's rest_seconds stays what the trainer set.
const restChosen = new Map();

function startRest(seconds, slot = null) {
  state.restSlot = slot;
  state.restTotal = (slot && restChosen.get(slot)) || seconds;
  state.restStartedAt = Date.now();
  state.restEndsAt = state.restStartedAt + state.restTotal * 1000;
  if (state.restHandle) clearInterval(state.restHandle);
  state.restHandle = setInterval(tickRest, 250);
  tickRest();
}

function stopRest() {
  if (state.restHandle) clearInterval(state.restHandle);
  state.restHandle = null;
  state.restEndsAt = 0;
  state.restTotal = 0;
  state.restSlot = null;
  ui.rest.dataset.state = 'idle';
  ui.restLabel.textContent = 'Rest';
  ui.restTime.textContent = '0:00';
  ui.restFill.style.transform = trackFill(0);
}

/** One tap on the rest bar: this rest gets longer or shorter, and so does every later one on the lift. */
function changeRest(direction) {
  if (!state.restTotal) return;
  state.restTotal = adjustedRest(state.restTotal, direction);
  state.restEndsAt = state.restStartedAt + state.restTotal * 1000;
  if (state.restSlot) restChosen.set(state.restSlot, state.restTotal);
  tickRest();
}

// Reads the wall clock rather than counting ticks, so a backgrounded tab comes back correct. It
// keeps ticking past the end of the rest, counting up the whole rest taken, until the next set
// starts a new one or the session ends.
function tickRest() {
  const reading = restReading({
    startedAt: state.restStartedAt,
    totalSeconds: state.restTotal,
    now: Date.now(),
  });
  ui.rest.dataset.state = reading.state;
  ui.restTime.textContent = clockText(reading.seconds);
  ui.restFill.style.transform = trackFill(reading.fill);
  ui.restLabel.textContent = reading.state === 'running' ? 'Rest' : 'Total rest';
  ui.restLess.disabled = state.restTotal <= REST_MIN_SECONDS;
  ui.restMore.disabled = state.restTotal >= REST_MAX_SECONDS;
}

// ------------------------------------------------------------------ the hold timer
//
// A time_hold lift used to be a seconds stepper and nothing else, so a timed hold meant counting
// in your head or running a stopwatch in another app and typing the answer back. Everything this
// decides comes from js/iso.js. What stays here is the part that needs the screen: the interval,
// the wake lock, and turning a stop into a logged set.

/** Four times a second, the rest timer's rate. The number is read off the wall clock, not counted. */
const ISO_TICK_MS = 250;

function holdReading(now = Date.now()) {
  const { startedAt, marks } = state.iso;
  return isoReading({ startedAt, now, leadMs: ISO_LEAD_MS, goal: marks.goal, top: marks.top });
}

/**
 * Keeps the screen on for the length of a hold.
 *
 * A phone locks itself after thirty seconds untouched by default, which is shorter than the holds
 * this exists for. The clock would still be right when the phone was woken, since it reads the
 * wall clock, but somebody lying on the floor with their hips up cannot reach over to wake it. Not
 * every browser has the API, and one that refuses is not worth a word on screen: the fallback is
 * the phone doing what it always did.
 */
async function keepAwake() {
  try {
    if (state.iso && 'wakeLock' in navigator) state.iso.wake = await navigator.wakeLock.request('screen');
  } catch {
    // Refused, usually for a hidden page. The hold is timed correctly either way.
  }
}

function buzz(pattern) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // No motor, or not allowed. The words on the line say the same thing.
  }
}

function startHold() {
  const entry = currentEntry();
  if (!entry || state.iso) return;
  // Working, so not resting. The rest timer comes back on its own when the hold is logged.
  stopRest();
  ui.prChip.hidden = true;
  clearNotice();
  state.iso = {
    entry,
    startedAt: Date.now(),
    marks: isoMarks(entry.item, state.reps),
    passed: 'none',
    phase: 'lead',
    handle: setInterval(tickHold, ISO_TICK_MS),
    wake: null,
  };
  keepAwake();
  render();
  tickHold();
}

/**
 * The goal burst: numerals pop, rings and sparks fly, light runs along the track. All of it is
 * CSS keyed off data-burst, so this only has to restart it. Removing the attribute and reading a
 * layout property in between is what makes the second burst, at the top of the range, play again
 * rather than being seen as the same animation already finished.
 */
function burstHold(kind) {
  delete ui.iso.dataset.burst;
  void ui.iso.offsetWidth;
  ui.iso.dataset.burst = kind;
}

/** Places the sparks once. Their geometry is js/iso.js isoSparks, so it can be asserted. */
function mountHoldBurst() {
  for (const spark of isoSparks()) {
    const streak = document.createElement('span');
    streak.className = 'iso__spark';
    streak.style.setProperty('--dx', `${spark.dx}px`);
    streak.style.setProperty('--dy', `${spark.dy}px`);
    streak.style.setProperty('--r', `${spark.angle}deg`);
    streak.style.setProperty('--d', `${spark.delay}ms`);
    ui.isoBurst.append(streak);
  }
}

/** Tears the hold down without writing anything. Used by cancel and by stop, which then logs. */
function clearHold() {
  if (!state.iso) return;
  clearInterval(state.iso.handle);
  state.iso.wake?.release?.().catch?.(() => {});
  state.iso = null;
  ui.iso.hidden = true;
  // A fresh hold starts cyan and quiet. Left behind, the last burst's attribute would replay the
  // pop the moment the clock was shown again.
  delete ui.iso.dataset.burst;
  delete ui.iso.dataset.passed;
}

function cancelHold() {
  clearHold();
  render();
}

/**
 * Stopping is logging. The seconds held are written, and the goal on the stepper is what carries
 * to the next set, not the time just held: the next set's goal is the plan's answer unless the
 * client moved it, the same rule every other stepper follows.
 */
function stopHold() {
  const held = isoSeconds(holdReading().heldMs);
  clearHold();
  buzz(40);
  logSet({ count: held });
}

function tickHold() {
  if (!state.iso) return;
  const reading = holdReading();
  const { marks } = state.iso;

  if (reading.phase !== state.iso.phase) {
    state.iso.phase = reading.phase;
    // The start of the hold, felt rather than read, since the eyes are on the ceiling by now.
    buzz(80);
  }
  if (reading.passed !== state.iso.passed) {
    state.iso.passed = reading.passed;
    if (reading.passed !== 'none') burstHold(reading.passed);
    // Two short for the goal, one long for the top of the range. A pattern rather than a
    // strength, because strength is the one thing a phone on a gym floor cannot be relied on for.
    buzz(reading.passed === 'top' ? 400 : [120, 80, 120]);
  }

  ui.iso.dataset.phase = reading.phase;
  ui.iso.dataset.passed = reading.passed;
  ui.isoTime.textContent = reading.phase === 'lead' ? String(reading.leadLeft) : isoClock(reading.seconds);
  ui.isoLine.textContent = isoLine(reading, marks);
  ui.isoFill.style.transform = trackFill(reading.fill);

  // The goal as a notch, only when there is a ceiling beyond it for the track to be measured
  // against. With the goal alone the track simply fills to it.
  const showMark = marks.goal !== null && marks.top !== null;
  ui.isoMark.hidden = !showMark;
  if (showMark) ui.isoMark.style.left = `${(marks.goal / marks.top) * 100}%`;

  paintHoldAction();
}

/** The log action, which on a hold is start, cancel, or stop and log, depending on the clock. */
function onLogPress() {
  const entry = currentEntry();
  if (entry?.logMode !== 'time_hold' || state.typing) {
    logSet();
    return;
  }
  if (!state.iso) startHold();
  else if (holdReading().phase === 'lead') cancelHold();
  else stopHold();
}

// ------------------------------------------------------------------ every minute on the minute
//
// The rest timer above counts the client's recovery and waits for them. This does the opposite: it
// counts the window down and moves on regardless, which is what an EMOM is. Everything it decides
// comes from js/emom.js, which is written so that no function cares how often it is called, so this
// driver is allowed to tick at any rate at all, including not at all for four minutes while the
// screen is locked.

/** How often the clock is asked where it is. Four times a second, same as the rest timer. */
const EMOM_TICK_MS = 250;

// The "3, 2, 1, go" as each window turns over. See js/countdown.js.
const countdown = createCountdown();

// A page that was hidden may have had its audio suspended and its pending beeps dropped, so coming
// back forgets which window was cued and the next tick cues it again. Anything already past is
// skipped rather than played late.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.emom) state.emom.cued = null;
});

/**
 * Builds the block for a day, or clears it.
 *
 * Called on every path that changes the day, and clearing matters as much as building: an interval
 * left running against a day the client has left would keep appending rows to a session that has
 * moved on.
 */
function setEmomDay(day) {
  stopEmom();
  const block = clockLed(day);
  state.emom = block ? { block, cursor: emomCursor(), rows: [], view: null, handle: null, cued: null } : null;
}

function stopEmom() {
  if (state.emom?.handle) clearInterval(state.emom.handle);
  if (state.emom) state.emom.handle = null;
  countdown.cancel();
}

function clockLed(day) {
  return emomBlock(day, sortedItems(day), (item) => item.target_reps_low ?? 0);
}

/** Whether this day is run against a clock, which decides which screen the client gets. */
function isEmomDay() {
  return Boolean(state.emom);
}

/** What the day chip says on a clock-led day: the block before it starts, the round once it has. */
function emomPositionLine() {
  const { block, cursor } = state.emom;
  if (cursor.windowStartedAt === null) return `${block.minutes} windows`;
  const at = emomWhere(block, cursor, Date.now());
  return at.done ? 'Done' : `Round ${at.round + 1} of ${block.rounds}`;
}

/**
 * The cursor a start press would pick up, or null for a block that has not run yet.
 *
 * One expression, three readers: the press itself, the ready screen that has to say which press it
 * is offering, and the round dial, whose floor before the clock starts is decided by how far the
 * rows already go rather than by round one.
 */
function emomPickup() {
  return emomResume(state.emom.block, state.emom.rows);
}

/**
 * Begins the block, or picks a running one back up after a reload.
 *
 * The position comes from the rows wherever there are any, per js/emom.js emomResume, so a client
 * whose phone died at minute nine comes back into minute nine rather than to a fresh clock. The
 * clock in the room did not restart, and neither does this one.
 */
function startEmom() {
  const emom = state.emom;
  if (!emom || emom.cursor.windowStartedAt !== null) return;

  // Inside the press and before anything else, because this press is the only permission to make a
  // sound the phone will accept.
  countdown.unlock();
  const resumed = emomPickup();
  emom.cursor = resumed ?? emomStart(emom.block, Date.now());
  // A fresh block opens on its go. A resumed one does not: that window began minutes ago, and a go
  // now would be telling somebody to start something they are already halfway through.
  if (!resumed) countdown.now('go');
  emom.handle = setInterval(tickEmom, EMOM_TICK_MS);
  tickEmom();
}

/**
 * One round more, or one fewer, on the block the client is standing in.
 *
 * Writes nothing. The rounds a trainer asked for stay on the day and reach the next session
 * untouched; what this changes is how many windows this block runs for, and the only lasting record
 * of it is the rows those windows write, which carry is_extra past the prescribed count.
 *
 * Before the clock starts, the cursor to reason about is the one the start press would resume onto
 * rather than the empty one on screen. A client who reloaded into the middle of a sixth round they
 * added cannot then set the block back to five: the log already describes more windows than that,
 * and emomResume would clamp the cursor to the end of a block they are standing inside.
 */
function changeEmomRounds(delta) {
  const emom = state.emom;
  if (!emom) return;

  const cursor =
    emom.cursor.windowStartedAt === null ? (emomPickup() ?? emom.cursor) : emom.cursor;
  const block = emomChangeRounds(emom.block, cursor, delta);
  // Refused rather than clamped, so a key at its limit changes nothing at all, including the notice
  // band and the header.
  if (block === emom.block) return;

  emom.block = block;
  renderEmom();
  // The chip carries the round out of the block's own count, so it moves with this as well as with
  // the clock.
  renderHeader();
}

/**
 * One tick: move the clock to now, write whatever closed on the way, then draw where it left off.
 *
 * Advance before draw, and the order is the whole reason these are two functions in js/emom.js. A
 * draw that could write rows would make every redraw a thing with consequences, and drawing first
 * would put the screen a window behind the log at exactly the moment the client is looking at it to
 * find out what to do next.
 */
function tickEmom() {
  const emom = state.emom;
  if (!emom || emom.cursor.windowStartedAt === null || !emom.view) return;

  const now = Date.now();
  const moved = emomAdvance(emom.block, emom.cursor, now);
  emom.cursor = moved.cursor;
  for (const minute of moved.due) logEmomWindow(minute);

  // Once per window, and again whenever the window's end moves, which is what adding a minute does.
  // Not after the block is over: its last window already cued the tone that ends it.
  const key = cueKey(emom.block, emom.cursor);
  if (!moved.done && key !== emom.cued) {
    emom.cued = key;
    countdown.schedule(windowCues(emom.block, emom.cursor), now);
  }

  drawEmom(emom.view, emom.block, emomWhere(emom.block, emom.cursor, now));
  // The chip carries the round, so it has to move with the clock rather than only when something
  // is rendered. Cheap: on this day it is one string and two attribute writes.
  renderHeader();

  if (moved.done) {
    stopEmom();
    // The block running out IS the end of the day, so the session closes itself rather than waiting
    // for a tap the client has no reason to expect. Everything else on this screen ends when the
    // last set is logged; this ends when the clock does.
    //
    // The second render is not redundant. endSession renders before it sets sessionClosed, which is
    // correct for every other day and wrong here: this screen's branch runs while that flag is
    // false, so without a redraw afterwards the summary never replaces the finished clock.
    endSession();
    render();
  }
}

/**
 * Gives the window now running one more minute.
 *
 * The one control while the block is going, and it replaced a "Missed it" flag that asked the
 * client to file a report about failing and then did nothing to help them. This is the same
 * situation answered usefully: somebody who has fallen behind takes the extra window, catches up,
 * and rejoins the block on the next minute, which is exactly what they would do with a clock on the
 * wall.
 *
 * It writes nothing and it cannot: the window is still open, so its row is not owed yet, and when
 * that row is written it will say what it always would have. The minute changes how long the client
 * had, never what the program asked of them.
 */
function addEmomMinute() {
  const emom = state.emom;
  if (!emom || emom.cursor.windowStartedAt === null) return;
  emom.cursor = emomAddMinute(emom.block, emom.cursor, Date.now());
  tickEmom();
}

/**
 * One window, as a set_logs row.
 *
 * A window is a set: the station's exercise, at the round's index, carrying the reps that were
 * asked for. Zero taps, which is the whole point of a screen where there is no time to tap.
 *
 * set_index is the ROUND, so a station's five windows are set 1 to 5 of that lift, which is what
 * every chart downstream already understands a set index to mean.
 *
 * A window in a round the client added carries is_extra, decided by js/emom.js rather than here.
 * That is the same claim Add set makes on an ordinary day and it buys the same two things: the
 * trainer's charts keep prescribed and actual apart, and the round does not come back next week as
 * part of the program. Nothing about this row says the block was longer than the day asked for
 * beyond that flag, which is enough, because the day still holds the number the trainer wrote.
 */
function logEmomWindow(minute) {
  const session = ensureSessionRecord();
  const item = minute.station.item;

  const record = makeRecord('set_logs', {
    session_id: session.id,
    exercise_id: item.exercise_id,
    set_index: minute.round,
    weight_kg: 0,
    reps: minute.station.reps > 0 ? minute.station.reps : null,
    rounds: null,
    hold_seconds: null,
    rpe: null,
    is_warmup: false,
    logged_at: state.clock(),
    supersedes_id: null,
    is_void: false,
    is_extra: minute.extra === true,
    template_item_id: item.id ?? null,
    device_id: getDeviceId(),
  });

  state.logged.push({
    id: record.id,
    entry: null,
    exerciseId: item.exercise_id,
    setIndex: minute.round,
    weightKg: 0,
    reps: record.reps,
    logMode: 'bodyweight_reps',
    isWarmup: false,
    isExtra: minute.extra === true,
    loggedAt: record.logged_at,
    previousBest: state.best.get(item.exercise_id),
  });

  // The block's own list, which is what a reload reads its position from. Kept alongside the record
  // rather than re-queried, so the count is right the instant the row exists rather than once the
  // optimistic write has drained.
  state.emom.rows.push(record);

  write(async () => {
    await ensureSessionWritten(session);
    await state.storage.put('set_logs', record);
  });
  flushSoon();
}

/** The EMOM screen, in the space the steppers and the log action would have been. */
function renderEmom() {
  const emom = state.emom;
  ui.done.hidden = true;
  ui.overview.hidden = true;
  ui.screen.classList.remove('is-overview');
  ui.controls.hidden = true;
  // The rest timer has nothing to say here: the rest IS whatever is left of the window, and two
  // countdowns on one screen is two things to read when there is time for one.
  ui.rest.hidden = true;
  ui.lastTime.hidden = true;
  ui.emomHost.hidden = false;
  // Same trick the overview panel uses: the spacer exists to push the controls into the thumb arc,
  // and with the controls gone it is a third of a screen of nothing above the clock.
  ui.screen.classList.add('is-emom');

  if (!emom.view) {
    emom.view = mountEmomView(ui.emomHost);
    emom.view.start.addEventListener('click', startEmom);
    emom.view.more.addEventListener('click', addEmomMinute);
    emom.view.roundsDown.addEventListener('click', () => changeEmomRounds(-1));
    emom.view.roundsUp.addEventListener('click', () => changeEmomRounds(1));
  }

  // What this screen IS, in the slot that on every other day holds what you are doing right now.
  //
  // It held the day's name, which the chip immediately above it already carries, in the same words,
  // beside the position. Two labels for one fact with nothing between them: the eye reads the
  // second one looking for a new fact and finds the first one again. On an ordinary day these two
  // slots answer different questions, the day and the lift, and there is nothing to fix. A clock-led
  // day has no current lift to put here, because the lift changes every window and lives in the
  // block where it can be read at a glance, so this slot had nothing of its own to say.
  //
  // The caption is what it should have been saying. On an EMOM the unit of work is the whole day
  // rather than any one lift, so "Every minute on the minute" IS the answer to what you are doing
  // right now, and promoting it costs no band because it takes the line it used to sit on.
  ui.exerciseName.textContent = 'Every minute on the minute';
  // `.context__set` is the 28px band that says "Set 3 of 4". A clock-led day's position is round
  // and minute, which is in the block and on the chip, so this stays empty and the CSS collapses
  // the row it sits in rather than reserving a tap target's height for nothing.
  ui.setPosition.textContent = '';
  ui.target.hidden = true;
  ui.target.textContent = '';

  if (emom.cursor.windowStartedAt === null) {
    readyEmom(emom.view, emom.block, emomPickup());
    return;
  }
  drawEmom(emom.view, emom.block, emomWhere(emom.block, emom.cursor, Date.now()));
}

// ------------------------------------------------------------------ actions

/**
 * Puts the session row down before the first set that points at it.
 *
 * Called from inside a write queue task and nowhere else, which is what makes the flag safe: the
 * queue is serial, so two sets logged in the same second cannot both find it false and both insert.
 * Reading it outside the queue would be a different question with a different answer, which is the
 * trap endSession documents where it tests the record instead.
 */
async function ensureSessionWritten(session) {
  if (state.sessionWritten) return;
  await state.storage.put('sessions', session);
  state.sessionWritten = true;
  // A past day has no resume of its own: openSession only offers a session started in the last six
  // hours. So once the row exists the address names it, and a reload comes back into this
  // session rather than opening a second one on the same day.
  if (state.past && !state.past.editing) {
    state.past.editing = true;
    // Kept rather than rebuilt, because the dev and local screens carry their own parameters.
    const params = new URLSearchParams(location.search);
    params.delete('on');
    params.set('session', session.id);
    history.replaceState(null, '', `${location.pathname}?${params}`);
  }
}

function ensureSessionRecord() {
  if (state.sessionRecord) return state.sessionRecord;
  // A fresh session has said nothing yet, so the summary must not open on a "Saved." left behind
  // by the one before it. The draft goes too: it is keyed by session id and would never match
  // this one, but leaving a stale key around is how a draft eventually lands on the wrong workout.
  state.feel = null;
  state.feelText = '';
  state.feelTyping = false;
  state.feelSaved = false;
  dropDraft();
  state.sessionRecord = makeRecord('sessions', {
    client_id: state.client.id,
    assignment_id: state.assignment ? state.assignment.id : null,
    day_index: state.day.day_index,
    started_at: state.clock(),
    // Finished from the first set on a past day. An open session is one somebody may still be in,
    // and a workout from last Tuesday is not: left open, it would never reach the work chart,
    // which waits for a session to end before it counts it.
    completed_at: state.past ? state.clock() : null,
    client_note: null,
    discarded_at: null,
  });
  return state.sessionRecord;
}

/**
 * `count`, when given, is the number actually performed where it differs from the stepper: the
 * seconds a timed hold lasted. The stepper still holds the goal, and the goal is what carries.
 */
/**
 * A logged set as the steppers read when it was logged, which is what the carry compares.
 *
 * The same thing as the set itself everywhere except a timed hold, where the stepper was the goal
 * and the row is how long the hold lasted. A set replayed after a reload has only the row, so it
 * carries the time held, which is the honest fallback: it is a number the client really did.
 */
function asStepped(row) {
  return row.stepperReps === undefined ? row : { ...row, reps: row.stepperReps };
}

/**
 * What the steppers read on arriving at `entry`, from wherever the client arrived.
 *
 * Through the same rule a tap on Log set goes through, and for the same reason the resume path
 * does: an adjustment the client made on this lift has to survive leaving it and coming back.
 * Reading the entry's own prefill would put them back on the number the plan opened with, which is
 * the deliberately light fallback on a lift with no history, and they would correct it twice. Every
 * superset round leaves a lift and comes back to it, so this is the common case there rather than
 * the jump it was written for.
 */
function steppersFor(entry) {
  const previous = [...state.logged].reverse().find((row) => row.entry.item === entry.item);
  return previous
    ? nextSteppers(asStepped(previous), previous.entry, entry)
    : { weightKg: entry.weightKg, reps: entry.reps };
}

function logSet({ count = null } = {}) {
  const entry = currentEntry();
  if (!entry) return;
  const performed = count ?? state.reps;

  const session = ensureSessionRecord();
  const record = makeRecord('set_logs', {
    session_id: session.id,
    exercise_id: entry.item.exercise_id,
    set_index: entry.setIndex,
    weight_kg: state.weightKg,
    // A carry records a load and no reps. An AMRAP records rounds instead. Nothing invents a
    // rep count, and everything downstream skips a row that has none.
    // Exactly one of these three carries the second number, and the other two are null. Null
    // rather than zero, because zero is a measurement and null is the absence of one: a hold
    // has no rep count, and writing 0 there would make it a set of no reps.
    reps:
      entry.logMode === 'weight_reps' || entry.logMode === 'bodyweight_reps' ? performed : null,
    rounds: entry.logMode === 'rounds' ? performed : null,
    hold_seconds: entry.logMode === 'time_hold' ? performed : null,
    rpe: null,
    is_warmup: entry.isWarmup,
    logged_at: state.clock(),
    supersedes_id: null,
    is_void: false,
    // Recorded at log time, not inferred later from the snapshot. Whether a set was asked for
    // is a fact about the moment it happened.
    is_extra: entry.isExtra === true,
    // The slot, which after a swap is not the same fact as the lift. See set_logs in js/schema.js.
    template_item_id: entry.item.id ?? null,
    device_id: getDeviceId(),
  });

  // Personal record fires before the write, because the screen never waits on the adapter.
  const previousBest = state.best.get(entry.item.exercise_id);

  state.logged.push({
    id: record.id,
    // The entry, not its index. A set added to a lift the client came back to shifts every index
    // after it, and an undo stack holding numbers would then take back somebody else's set.
    entry,
    exerciseId: entry.item.exercise_id,
    templateItemId: entry.item.id ?? null,
    setIndex: entry.setIndex,
    weightKg: state.weightKg,
    reps: performed,
    // What the stepper read, which undo puts back. Differs from reps only on a timed hold, where
    // the stepper was the goal and reps is how long the hold actually lasted.
    stepperReps: state.reps,
    logMode: entry.logMode,
    isWarmup: entry.isWarmup,
    isExtra: entry.isExtra === true,
    loggedAt: record.logged_at,
    // Undo has to put this back. A record that was taken back must stop being a record, or
    // the next real one never fires.
    previousBest,
  });

  const achieved = epley1rm(state.weightKg, performed);
  const isPr = !entry.isWarmup && previousBest !== null && achieved > previousBest;
  if (isPr) state.best.set(entry.item.exercise_id, achieved);

  entry.status = 'logged';
  // Inside a superset the next set is the other lift's, not this one's. js/superset.js.
  const move = nextAfter(state.plan, state.cursor, isPending);
  const wrapped = move.wrapped;
  state.cursor = move.index === -1 ? state.plan.length : move.index;

  const next = currentEntry();
  // The lift just logged is the last one logged, so for the same lift this is the carry it always
  // was. For the other half of a superset it is that lift's own last set this round, which is what
  // keeps an adjustment made on round one from being lost on round two.
  const steppers = next ? steppersFor(next) : null;
  if (steppers) {
    state.weightKg = steppers.weightKg;
    state.reps = steppers.reps;
  }

  // Only when there is something to rest for. The last set of the day is followed by the summary,
  // not by another set.
  // No rest on a past day. Nobody is resting between sets they are typing in from memory.
  // And none between the halves of a superset round, which is the point of a superset: the rest is
  // after the round, and it is the rest the trainer set on the lift that closed it.
  if (next && !state.past && move.rest) startRest(entry.item.rest_seconds, entry.item.id);
  else stopRest();
  exitTypingMode();
  clearNotice();
  // Logging on the lift the offer points at means the client took it. It is spent.
  if (state.returnTo && state.returnTo.item === entry.item) state.returnTo = null;
  render();
  showPr(isPr, entry.item.exercise.name);

  // Finishing here can hand the client to a lift that sits earlier in the day, because everything
  // after this one is already done. The header says where they are and this says how they got
  // there, since a lift changing on its own is otherwise indistinguishable from a mis-tap.
  if (wrapped) showNotice(`Back to ${next.item.exercise.name}, which still has sets.`);

  // A session ends when nothing is left, rather than when the cursor runs off the end of the
  // plan. Those were the same thing while the lifts could only be done in order. They stopped
  // being the same thing the moment somebody could log the last set on the list first.
  const shouldComplete = !state.plan.some(isPending);
  write(async () => {
    await ensureSessionWritten(session);
    await state.storage.put('set_logs', record);
  });

  // Queued after the pair above rather than inside them, which the serial queue guarantees, so the
  // row that closes the session still cannot overtake the set that closed it.
  if (shouldComplete) {
    state.sessionClosed = true;
    stampSession({ completed_at: state.clock() });
  }

  // Per set rather than per session, because a session that is abandoned rather than ended is the
  // normal way one finishes: the sets are real and the phone simply goes in a pocket. Waiting for
  // a close that may never come would leave every one of them here.
  flushSoon();
}

/**
 * set_logs is append only, so undo cannot remove the row. It writes a retraction: a new row
 * that supersedes the one being taken back and marks itself void. The set stays visible in the
 * audit trail and stops counting everywhere else. The values come back into the steppers, so
 * the common case of logging the wrong number is undo, adjust, log again.
 */
function undoLast() {
  const last = state.logged.pop();
  if (!last) return;

  const retraction = makeRecord('set_logs', {
    session_id: state.sessionRecord.id,
    exercise_id: last.exerciseId,
    set_index: last.setIndex,
    weight_kg: last.weightKg,
    // A retraction mirrors the row it takes back. Neither counts once is_void is set, so these
    // values change no number anywhere, but the audit trail is the reason this table is append
    // only and a retraction that forgot what it was retracting would be a worse record than none.
    reps: last.logMode === 'weight_reps' || last.logMode === 'bodyweight_reps' ? last.reps : null,
    rounds: last.logMode === 'rounds' ? last.reps : null,
    hold_seconds: last.logMode === 'time_hold' ? last.reps : null,
    rpe: null,
    is_warmup: last.isWarmup,
    logged_at: state.clock(),
    supersedes_id: last.id,
    is_void: true,
    is_extra: last.isExtra === true,
    template_item_id: last.templateItemId ?? null,
    device_id: getDeviceId(),
  });

  state.best.set(last.exerciseId, last.previousBest);
  last.entry.status = 'pending';
  state.cursor = state.plan.indexOf(last.entry);
  state.weightKg = last.weightKg;
  state.reps = last.stepperReps ?? last.reps;
  stopRest();
  ui.prChip.hidden = true;
  exitTypingMode();
  clearNotice();
  // Taking a set back is the client saying they are on this lift after all, so an offer to go
  // back to it is answering a question nobody is asking any more.
  if (state.returnTo && state.returnTo.item === last.entry.item) state.returnTo = null;
  closeOverview({ render: false });
  render();

  const wasClosed = state.sessionRecord.completed_at !== null || state.sessionClosed;
  write(() => state.storage.put('set_logs', retraction));

  // Taking back the final set reopens the session, otherwise it stays closed with a set in it that
  // no longer counts. What the client said about it stays: they said it about the sets they did,
  // and taking one back does not unsay it.
  if (wasClosed) {
    state.sessionClosed = false;
    // A past day stays finished, for the reason ensureSessionRecord gives.
    if (!state.past) stampSession({ completed_at: null });
  }

  // A retraction is a row like any other and is owed to the server like any other. Leaving it here
  // while the set it takes back has already gone means the trainer reads a set that was undone.
  flushSoon();
}

/**
 * Moves past every remaining set of the current lift. Nothing is written, because nothing was
 * performed and absence is the truthful record. No warning colour, no badge, no count of what
 * was missed: the acknowledgement names the lift the client is now on.
 *
 * A skipped set is marked rather than merely walked past, which is what a cursor could imply back
 * when the cursor could only move one way. It is still not a failure state and the overview does
 * not label it as one: a skipped lift and a lift nobody has reached read identically there, and
 * both are one tap away for the rest of the session.
 */
function skipExercise() {
  const entry = currentEntry();
  if (!entry) return;

  for (const sibling of runOf(entry)) {
    if (isPending(sibling)) sibling.status = 'skipped';
  }

  // Skipping one half of a superset goes to the other half, which still has its sets.
  const { index: at } = nextAfter(state.plan, state.cursor, isPending);
  state.cursor = at === -1 ? state.plan.length : at;

  const next = currentEntry();
  if (next) {
    const steppers = steppersFor(next);
    state.weightKg = steppers.weightKg;
    state.reps = steppers.reps;
  }

  // The lift being left was chosen against rather than postponed, so the offer to go back to it
  // goes with it.
  if (state.returnTo && state.returnTo.item === entry.item) state.returnTo = null;

  stopRest();
  exitTypingMode();
  ui.prChip.hidden = true;
  closeOverview({ render: false });
  render();
  showNotice(next ? `On to ${next.item.exercise.name}.` : 'That was the last lift.');
}

// ------------------------------------------------------------------ moving around the day
//
// A rack is taken, or a machine has somebody sitting on it, and the lift that comes next is not
// the lift that can be done next. The order in a program is the trainer's intent rather than a
// queue, so this screen lets the client take it in whatever order the room allows, and remembers
// what they stepped away from.

function openOverview() {
  state.overview = true;
  exitTypingMode();
  render();
  // Keyboard and screen reader users land inside what they just opened. There is no focus trap,
  // because this is a state of the screen and not a layer over it: tabbing past the end reaches
  // the tab bar, which is exactly where tabbing should go.
  const first = ui.overviewBody.querySelector('[data-jump]') ?? ui.overview.querySelector('button');
  if (first) first.focus();
}

// ------------------------------------------------------------------ the lift's chart

/**
 * Opens this lift's progressive overload in place of the controls.
 *
 * Reads through the adapter and builds with js/progression.js exactly as the progress screen does,
 * so the two cannot disagree about what counts. The session being logged is included: a set done a
 * minute ago is the newest point, which is the comparison somebody opened this for.
 */
async function openLiftChart() {
  const entry = currentEntry();
  if (!entry || isEmomDay()) return;
  const exerciseId = entry.item.exercise_id;
  const sessions = await loadSessions(state.storage, state.client.id);
  const assignments = await state.storage.query('assignments', { client_id: state.client.id });
  const setLogs = await state.storage.query('set_logs', { exercise_id: exerciseId });
  state.chartData = buildProgression({ setLogs, sessions, assignments, exerciseId });
  state.overview = false;
  state.swapping = false;
  state.charting = true;
  exitTypingMode();
  render();
  ui.liftchartClose.focus({ preventScroll: true });
}

function closeLiftChart({ focus = false } = {}) {
  if (!state.charting) return;
  state.charting = false;
  render();
  if (focus) ui.chartOpen.focus();
}

function renderLiftChart() {
  const data = state.chartData;
  ui.done.hidden = true;
  ui.emomHost.hidden = true;
  ui.overview.hidden = true;
  ui.controls.hidden = true;
  ui.rest.hidden = state.restTotal === 0;
  ui.target.hidden = true;
  ui.lastTime.hidden = true;
  ui.prChip.hidden = true;
  ui.screen.classList.remove('is-emom');
  ui.screen.classList.add('is-overview');
  if (!data) return;

  // Leaving for the whole history ends a rehearsal, and a rehearsal has no history to show.
  ui.liftchartAll.hidden = !ui.rehearseBar.hidden;
  ui.liftchartAll.href = `progress.html?lift=${encodeURIComponent(data.exerciseId)}`;

  ui.liftchartList.innerHTML = '';
  if (data.kind === 'load' && data.overload.series.length) {
    ui.liftchartTitle.textContent = 'Progressive overload';
    ui.liftchartValue.textContent = `Last ${overloadHeadline(data.overload)}`;
    renderOverloadChart(ui.liftchartPlot, data, { height: 232, last: 12 });
    ui.liftchartCaption.textContent = overloadCaption(data.overload);
    ui.liftchartList.innerHTML = renderOverloadList(data.overload, { limit: 3 });
    return;
  }

  // No load on the bar, so the rep count or the hold is the whole story, as on Progress.
  const hold = data.kind === 'hold';
  const view = hold ? data.hold : data.reps;
  ui.liftchartTitle.textContent = hold ? 'Longest hold' : 'Top set reps';
  ui.liftchartValue.textContent = view.change ? `${Math.round(view.change.last)}${hold ? 's' : ' reps'}` : '';
  if (view.series.length) {
    (hold ? renderHoldChart : renderRepsChart)(ui.liftchartPlot, data, { height: 200 });
    ui.liftchartCaption.textContent =
      view.series.length === 1 ? 'First session logged. Next time, beat this.' : `${view.series.length} sessions logged.`;
  } else {
    ui.liftchartPlot.innerHTML = '';
    ui.liftchartCaption.textContent = 'Nothing logged for this lift yet. Your first set starts the chart.';
  }
}

function closeOverview({ render: repaint = true, focus = false } = {}) {
  if (!state.overview) return;
  state.overview = false;
  if (repaint) render();
  if (focus) ui.dayJump.focus();
}

/**
 * Opens the set at `index` and remembers the lift being left, while it still owes sets.
 *
 * The rest timer keeps running. It is counting the client's recovery, not the app's position in a
 * list, and a jump between lifts is the one moment where somebody is most likely to be watching it
 * to decide whether to wait for the rack or move on.
 */
function jumpTo(index) {
  const entry = state.plan[index];
  if (!entry) return;

  const leaving = currentEntry();
  state.returnTo =
    leaving && leaving.item !== entry.item && runOf(leaving).some(isPending) ? leaving : null;

  // Going to a lift that was skipped is a change of mind, so the sets come back. Skip means "move
  // me on now" rather than "never", and it only meant never while the cursor could not turn round.
  for (const sibling of runOf(entry)) {
    if (sibling.status === 'skipped') sibling.status = 'pending';
  }

  state.cursor = index;

  const steppers = steppersFor(entry);
  state.weightKg = steppers.weightKg;
  state.reps = steppers.reps;
  exitTypingMode();
  ui.prChip.hidden = true;
  clearNotice();
  closeOverview({ render: false });
  render();
}

/**
 * Appends one more set to the lift the client is on, prefilled from where the steppers already
 * sit, and marks it extra.
 *
 * The insert lands at the end of that lift's own run, which can now be behind sets already logged
 * on a later lift. That used to matter: the undo stack held plan indexes, and everything after the
 * insert shifted by one. It holds the entries themselves now, so an insert anywhere is free.
 */
function addSet() {
  const entry = currentEntry();
  if (!entry) return;

  const siblings = runOf(entry);
  const insertAt = state.plan.indexOf(siblings[siblings.length - 1]) + 1;
  const highestIndex = siblings.reduce((max, s) => Math.max(max, s.setIndex), -1);

  state.plan.splice(insertAt, 0, {
    item: entry.item,
    setIndex: highestIndex + 1,
    isWarmup: false,
    isExtra: true,
    logMode: entry.logMode,
    weightKg: state.weightKg,
    reps: state.reps,
    lastWeightKg: null,
    lastReps: null,
    lastOn: null,
    carriedFrom: null,
    openingSource: null,
  });

  render();
  showNotice(`Extra set added to ${entry.item.exercise.name}.`);
}

// ------------------------------------------------------------------ swapping a lift
//
// The bench is taken, so it is machine press today. Logging that under bench press made a heavier
// machine press into a bench record, a point on the bench chart and next week's bench prefill, all
// wrong and all plausible. A swap changes the lift in the slot and nothing else. See js/swap.js.

/**
 * Opens the chooser for the lift the client is on.
 *
 * Reads this client's rows for the lifts swapped into this slot before, so the usual answer is at
 * the top and needs no typing. Read when opened rather than kept, because a swap made on another
 * day is a row on disk and nowhere else.
 */
async function openSwapper() {
  const entry = currentEntry();
  if (!entry || isEmomDay()) return;
  const slot = programmed(entry.item);
  const rows = await state.storage.query('set_logs', {});
  state.swapRecent = recentSwaps(rows, slot.id, slot.exercise_id);
  state.swapQuery = '';
  ui.swapSearch.value = '';
  state.swapping = true;
  exitTypingMode();
  render();
  ui.swapList.querySelector('[data-swap]')?.focus();
}

function closeSwapper({ focus = false } = {}) {
  if (!state.swapping) return;
  state.swapping = false;
  render();
  if (focus) ui.swapOpen.focus();
}

function renderSwapper() {
  const entry = currentEntry();
  if (!entry) {
    state.swapping = false;
    render();
    return;
  }
  ui.done.hidden = true;
  ui.emomHost.hidden = true;
  ui.overview.hidden = true;
  ui.controls.hidden = true;
  ui.rest.hidden = state.restTotal === 0;
  ui.target.hidden = true;
  ui.lastTime.hidden = true;
  ui.prChip.hidden = true;
  ui.screen.classList.remove('is-emom');
  // The same fixed height column the overview uses, so the list scrolls and the page does not.
  ui.screen.classList.add('is-overview');

  // The lift being swapped is the heading directly above, so this line says what choosing does rather
  // than naming it a second time. The Keep button names it, because a control says what it keeps.
  const name = entry.item.exercise?.name ?? 'this lift';
  ui.swapTitle.textContent = 'Pick what you are doing instead. Its sets count toward its own history and records.';
  ui.swapCancel.textContent = `Keep ${name}`;
  renderSwapList();
}

/** Just the list, so typing redraws the rows and never the field the caret is in. */
function renderSwapList() {
  const entry = currentEntry();
  if (!entry) return;
  const groups = swapChoices(state.exercises, {
    current: entry.item,
    recentIds: state.swapRecent,
    query: state.swapQuery,
  });
  const origin = programmed(entry.item);
  ui.swapList.innerHTML = groups.length
    ? groups
        .map(
          (group) =>
            `<p class="row-group">${escapeText(group.label)}</p>` +
            group.lifts
              .map(
                (lift) =>
                  `<button type="button" class="row" data-swap="${escapeText(lift.id)}">` +
                  `<span class="row__body${lift.id === origin.exercise_id ? '' : ' is-single'}">` +
                  `<span class="row__name">${escapeText(lift.name)}</span>` +
                  (lift.id === origin.exercise_id ? `<span class="row__meta">As programmed</span>` : '') +
                  `</span></button>`,
              )
              .join(''),
        )
        .join('')
    : `<p class="liftpick__none">No lift matches ${escapeText(state.swapQuery)}. Try fewer letters.</p>`;
}

/**
 * Puts a different lift in the slot the client is on, for the sets it still owes.
 *
 * Sets already logged stay as they were done. The rest are rebuilt from the new lift's own last
 * session, or its opening weight if it has none, and its own best becomes the bar a record has to
 * clear. Nothing is written: the first set logged under the new lift is the swap's only trace.
 */
async function swapTo(exerciseId) {
  const entry = currentEntry();
  if (!entry) return;
  const origin = programmed(entry.item);
  const exercise =
    state.exercises.find((row) => row.id === exerciseId) ??
    (exerciseId === origin.exercise_id ? { ...origin.exercise, id: origin.exercise_id } : null);
  if (!exercise) return;

  const next = swappedItem(entry.item, exercise);
  const run = runOf(entry);
  const { previous, opening } = await historyFor(state.storage, next, state.historyStarts);
  const swapped = swapSlot(state.plan, run, next, previous, opening);
  state.plan = swapped.plan;
  state.cursor = swapped.cursor;

  const first = currentEntry();
  if (first) {
    state.weightKg = first.weightKg;
    state.reps = first.reps;
  }
  // An offer to go back to a set that no longer exists would be a way back to nowhere.
  if (state.returnTo && !state.plan.includes(state.returnTo)) state.returnTo = null;

  state.swapping = false;
  state.overview = false;
  exitTypingMode();
  ui.prChip.hidden = true;
  render();
  // One line, because the band sits above the steppers on a screen that must not scroll, and the
  // chooser has just said what a swap does to the history. The name is the only new fact.
  showNotice(next === origin ? `Back to ${exercise.name}.` : `Swapped to ${exercise.name}.`);
}

/** Closes the session with whatever is in it. A session with two lifts in it is a session. */
function endSession() {
  state.cursor = state.plan.length;
  state.returnTo = null;
  stopRest();
  exitTypingMode();
  clearNotice();
  closeOverview({ render: false });
  render();

  // Nothing was ever logged, so there is no session row to close.
  //
  // The test is the record rather than `state.sessionWritten`, which is set inside the write queue
  // and is therefore still false for the moment between logging a set and that set reaching the
  // adapter. Ending a session inside that window used to close it and now would not. A record
  // exists only if a set was logged, and the insert is already ahead of this one in a serial
  // queue, so asking here is both synchronous and correct.
  if (!state.sessionRecord) return;
  state.sessionClosed = true;
  stampSession({ completed_at: state.clock() });
  // The one moment somebody has said they are finished. Everything logged in this session is on
  // the queue behind this, and the phone is about to go away.
  flushSoon();
}

function showPr(isPr, exerciseName) {
  ui.prChip.hidden = !isPr;
  if (isPr) ui.prChip.textContent = `Personal record on ${exerciseName}`;
}

function adjustWeight(direction) {
  const shown = toDisplay(state.weightKg);
  const step = stepSize();
  const next = Math.max(0, Math.round((shown + direction * step) / step) * step);
  state.weightKg = fromDisplay(next);
  renderValues();
}

/**
 * Reps and rounds move in whole numbers. Seconds move in fives.
 *
 * Half reps were built and then removed after real use. The case for them was that a half is
 * genuine information, common in a hand kept log, and unreachable by thumb unless the step is a
 * half. The case that won is that it doubles the taps on the control used most under fatigue,
 * every session, for everybody, to record something that belongs in a note. Kept here because
 * the reasoning is easy to rediscover and the answer is not.
 *
 * Seconds move in fives because a hold is timed by feel to about that resolution, and stepping
 * to 45 one second at a time is nine taps for a precision nobody actually measured.
 */
function adjustReps(direction) {
  const step = currentEntry()?.logMode === 'time_hold' ? 5 : 1;
  state.reps = Math.max(step, state.reps + direction * step);
  renderValues();
}

function enterTypingMode() {
  state.typing = true;
  ui.weightValue.hidden = true;
  ui.weightUnit.hidden = true;
  ui.repsValue.hidden = true;
  ui.weightInput.hidden = false;
  ui.repsInput.hidden = false;
  ui.typeToggle.textContent = 'Steppers';
  ui.weightInput.focus();
  ui.weightInput.select();
}

function exitTypingMode() {
  state.typing = false;
  ui.weightValue.hidden = false;
  ui.weightUnit.hidden = false;
  ui.repsValue.hidden = false;
  ui.weightInput.hidden = true;
  ui.repsInput.hidden = true;
  ui.typeToggle.textContent = 'Type';
}

function commitTyped() {
  const weight = Number.parseFloat(ui.weightInput.value);
  const reps = Number.parseInt(ui.repsInput.value, 10);
  if (Number.isFinite(weight) && weight >= 0) state.weightKg = fromDisplay(weight);
  if (Number.isInteger(reps) && reps > 0) state.reps = reps;
  renderValues();
}

// ------------------------------------------------------------------ wiring

/**
 * Hold to repeat. Timing lives in js/hold.js so the curve can be tested. Keyboard activation
 * arrives as a click with no pointerdown in front of it, which is how Enter and Space stay
 * supported without double stepping a real tap.
 */
function bindHold(button, apply) {
  let timer = null;
  let interval = HOLD_START_MS;
  let lastPointerStep = 0;

  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    interval = HOLD_START_MS;
  };

  button.addEventListener('pointerdown', (event) => {
    if (button.disabled || event.button !== 0) return;
    lastPointerStep = Date.now();
    apply();
    const repeat = () => {
      apply();
      interval = nextHoldInterval(interval);
      timer = setTimeout(repeat, interval);
    };
    timer = setTimeout(repeat, HOLD_DELAY_MS);
  });

  // A thumb sliding off the button ends the hold, same as lifting it.
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
    button.addEventListener(type, stop);
  }
  window.addEventListener('blur', stop);

  button.addEventListener('click', () => {
    if (Date.now() - lastPointerStep < 700) return;
    apply();
  });
}

/**
 * Every day in the program, with the suggested one preselected.
 *
 * A five day rotation does not get done in order. Somebody skips legs on a Monday and does it
 * Thursday, and guessing from the last session with no way to override it makes the app wrong
 * in a way the client cannot fix.
 */
function renderDayPicker(snapshot, sessions) {
  ui.dayPicker.innerHTML = sortedDays(snapshot)
    .map((day) => {
      const on = day.day_index === state.day.day_index;
      // The split only. The day type above it said STRENGTH on almost every chip, which is a
      // word that distinguishes nothing when it is on all of them, and it doubled the height of
      // the one control on this screen that has to be scanned rather than read.
      const label = dayTitle(day);
      return (
        `<button type="button" class="button-secondary daypicker__item${on ? ' is-on' : ''}" ` +
        `data-day="${day.day_index}"${on ? ' aria-current="true"' : ''}>${escapeText(label)} ` +
        `<span class="daypicker__since" data-since="${day.day_index}"></span></button>`
      );
    })
    .join('');
  fillSince(snapshot, sessions);
}

/**
 * How long since each day was last trained, written into its chip once the reads come back.
 *
 * After the chips are drawn rather than before, so the picker is never waiting on a read to be
 * tappable. The session on screen is left out: mid workout the question is how long since the last
 * time, not how long since the set just logged. Not shown on a past day, where "ago" would be
 * measured from the wrong now.
 */
let sinceToken = 0;
async function fillSince(snapshot, sessions) {
  const token = ++sinceToken;
  if (state.past) return;
  const rowsFor = (session) => state.storage.query('set_logs', { session_id: session.id });
  const exclude = state.sessionRecord?.id ?? null;
  for (const day of sortedDays(snapshot)) {
    let text;
    try {
      text = sinceLabel(await lastTrainedAt(day, sessions, rowsFor, { exclude }));
    } catch {
      return;
    }
    if (token !== sinceToken) return;
    const slot = ui.dayPicker.querySelector(`[data-since="${day.day_index}"]`);
    if (slot) slot.textContent = text;
  }
}

const escapeText = (v) =>
  String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * Moves this session onto another day, at any point in it.
 *
 * It used to refuse once a set was logged, on the grounds that switching would orphan what was
 * already there. The refusal was the worse end of that trade. Starting the wrong day is an
 * ordinary mistake, it is usually noticed one or two sets in, and the app's answer was a sentence
 * telling somebody to finish or end a session they had just said they did not mean to start.
 *
 * What that produced, on a real workout: the client undid every set one at a time to get the
 * picker to open, trained the day he actually wanted, and the session still read as the wrong one
 * afterwards. Three walls in one workout, and he knows this app better than anybody. Somebody
 * newer does not improvise around it, they stop logging.
 *
 * So the day moves and the sets come with it, because they happened. Anything whose lift is in the
 * new day gets its seat back. Anything whose lift is not stays in the session and stays in
 * history, and undo takes it back one tap at a time exactly as it always did. Nothing is deleted
 * here on somebody's behalf: this screen has no destructive action that runs without being asked
 * for, and "I picked the wrong day" is not consent to throw away a set.
 */
async function chooseDay(dayIndex) {
  const picked = sortedDays(state.assignment.snapshot).find((d) => d.day_index === Number(dayIndex));
  if (!picked || picked.day_index === state.day.day_index) return;

  const carried = state.logged.length;
  state.day = picked;
  // A chooser open for a lift on the day being left would swap a lift that is no longer on screen.
  state.swapping = false;
  // Before anything else reads the day. Leaving an interval running against the day the client
  // just left would keep appending windows to a session that has moved on.
  setEmomDay(picked);

  // The session follows the picker, or it files itself under the day the client changed their mind
  // about. This is the row the next set is written against and the row every chart reads the day
  // from, so it has to move whether it has sets in it or not.
  if (state.sessionRecord) {
    const moved = {
      ...state.sessionRecord,
      day_index: picked.day_index,
      updated_at: new Date().toISOString(),
    };
    state.sessionRecord = moved;
    if (state.sessionWritten) write(() => state.storage.put('sessions', moved));
  }

  const sessions = planningHistory(await loadSessions(state.storage, state.client.id));
  await openDayOn(picked, sessions, state.sessionRecord);

  state.returnTo = null;
  renderDayPicker(state.assignment.snapshot, sessions);
  stopRest();
  clearNotice();

  // Closed, like tapping a lift closes it. The panel is where a choice is made and the choice has
  // been made, so the screen goes back to the set that is now next. It also has to close for the
  // line below to be readable at all: paintNotice drops a neutral message while the panel is up,
  // deliberately, because the panel is already a full answer to where somebody is.
  closeOverview({ render: false });

  // Named, and counted. Moving a day changes what every other number on this screen means, and the
  // sets that came along are not on the new day's list when their lift is not in it, so silence
  // would leave somebody who tapped a chip by accident unable to tell whether their work survived.
  if (carried) {
    showNotice(`Moved to ${dayTitle(picked)}. ${carried} logged ${carried === 1 ? 'set' : 'sets'} came too.`);
  }
  render();
}

/**
 * Opens a day: builds its plan and puts whatever this session already has back on it.
 *
 * One function because two callers do this and they used to do it differently. Arriving on a day
 * after a locked phone replayed the rows onto the plan; arriving on a day by tapping the picker did
 * not, because the picker refused to work once a set had been logged and therefore never had rows
 * to put back. Removing that refusal made the difference matter, and a second copy of the replay is
 * how the two would drift.
 *
 * A row whose lift is not in this day at all keeps its seat nowhere and its place in history
 * everywhere: replaySession leaves it out of the walk and the row itself is untouched. That is the
 * honest handling of somebody who logged two sets of the wrong day's opener before noticing. The
 * sets happened. They are simply not part of the day now on screen, and undo still takes them back
 * one tap at a time for as long as the session is open.
 */
async function openDayOn(day, sessions, session) {
  state.plan = await buildPlan(state.storage, day, sessions, {
    exclude: session ? session.id : null,
  });

  const rows = session ? await state.storage.query('set_logs', { session_id: session.id }) : [];

  // A clock-led day is not replayed against a cursor, because it has no cursor: the block decides
  // what is next and the rows are the record of what the clock has already been through. So they
  // go to the block, which rebuilds its own start time from them, and the plan below is left
  // alone. Sorted here rather than trusted, since emomResume wants the newest and a query makes
  // no promise about order.
  if (isEmomDay()) {
    state.emom.rows = [...rows].sort((a, b) => String(a.logged_at).localeCompare(String(b.logged_at)));
    // A round the client added is in the rows and nowhere else, since it was never written to the
    // day. So the block is grown to hold them before anything reads its length: without this, a
    // reload into the middle of an added round comes back to the prescribed block, the cursor is
    // clamped to the end of it, and the screen declares done a block still being run.
    state.emom.block = emomBlockFor(state.emom.block, state.emom.rows);
    // Enough for the summary to count what the session holds. Nothing on this day reads an entry.
    state.logged = state.emom.rows.map((row) => ({
      id: row.id,
      entry: null,
      exerciseId: row.exercise_id,
      setIndex: row.set_index,
      weightKg: row.weight_kg,
      reps: row.reps,
      logMode: 'bodyweight_reps',
      isWarmup: false,
      isExtra: row.is_extra === true,
      loggedAt: row.logged_at,
      previousBest: null,
    }));
    state.cursor = 0;
    return;
  }

  // A slot the client had swapped before the phone locked is swapped again here, before any row is
  // matched to a seat: the rows logged under the new lift need seats for the new lift to land in.
  // Sets the slot had already logged as its programmed lift stay as they were, exactly as they did
  // on the screen, and are read off the rows that say so.
  for (const { item, exerciseId } of swapsFromRows(liftRuns(state.plan).map((run) => run.item), rows)) {
    const exercise = state.exercises.find((row) => row.id === exerciseId);
    // A lift this client can no longer read has nowhere to rebuild from. Its rows still count
    // everywhere; they are simply not walked back onto this screen, the same as a row for a lift
    // the program no longer has.
    if (!exercise) continue;
    const done = new Set(
      activeSetLogs(rows)
        .filter((row) => row.exercise_id === item.exercise_id && (row.template_item_id ?? item.id) === item.id)
        .map((row) => row.set_index),
    );
    const next = swappedItem(item, exercise);
    const { previous, opening } = await historyFor(state.storage, next, state.historyStarts);
    const run = state.plan.filter((entry) => entry.item === item);
    state.plan = swapSlot(state.plan, run, next, previous, opening, (entry) => done.has(entry.setIndex)).plan;
  }

  if (rows.length) {
    const replayed = replaySession(state.plan, rows, state.best);
    state.plan = replayed.plan;
    state.logged = replayed.logged;
    state.cursor = replayed.cursor;
    for (const done of replayed.logged) done.entry.status = 'logged';
  } else {
    state.logged = [];
    state.cursor = 0;
  }

  // What the steppers read on arrival, through the same rule a tap on Log set goes through, so a
  // locked phone does not undo an adjustment the way logging a set used to. After a day move the
  // carry stops on its own: nextSteppers compares the lift, and the lift on the new day is a
  // different item, so the numbers come from the new day's plan rather than the old day's last set.
  const first = state.plan[state.cursor];
  if (!first) return;

  const last = state.logged[state.logged.length - 1];
  const steppers = last
    ? nextSteppers(asStepped(last), last.entry, first)
    : { weightKg: first.weightKg, reps: first.reps };
  state.weightKg = steppers.weightKg;
  state.reps = steppers.reps;
}

function wire() {
  bindHold(ui.weightUp, () => adjustWeight(1));
  bindHold(ui.weightDown, () => adjustWeight(-1));
  bindHold(ui.repsUp, () => adjustReps(1));
  bindHold(ui.repsDown, () => adjustReps(-1));
  ui.log.addEventListener('click', onLogPress);
  mountHoldBurst();

  // A wake lock is dropped by the browser whenever the page is hidden, so a hold that survives a
  // glance at another app has to ask again. The clock itself needs nothing: it reads the wall.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !state.iso) return;
    keepAwake();
    tickHold();
  });
  ui.undo.addEventListener('click', undoLast);
  ui.skip.addEventListener('click', skipExercise);
  ui.end.addEventListener('click', endSession);
  ui.addSet.addEventListener('click', addSet);
  ui.restLess.addEventListener('click', () => changeRest(-1));
  ui.restMore.addEventListener('click', () => changeRest(1));

  // The chip is its own close control, which is why the panel carries no second one. The day
  // stays named and the glyph turns over, so the thing that opened it is where the eye already is.
  ui.dayJump.addEventListener('click', () => {
    if (state.overview) closeOverview();
    else openOverview();
  });

  ui.overviewBody.addEventListener('click', (event) => {
    const row = event.target.closest('[data-jump]');
    if (row) jumpTo(Number(row.dataset.jump));
  });

  ui.chartOpen.addEventListener('click', () => {
    if (state.charting) closeLiftChart();
    else openLiftChart();
  });
  ui.liftchartClose.addEventListener('click', () => closeLiftChart({ focus: true }));

  ui.swapOpen.addEventListener('click', openSwapper);
  ui.swapCancel.addEventListener('click', () => closeSwapper({ focus: true }));
  ui.swapSearch.addEventListener('input', () => {
    state.swapQuery = ui.swapSearch.value;
    renderSwapList();
  });
  ui.swapList.addEventListener('click', (event) => {
    const row = event.target.closest('[data-swap]');
    if (row) swapTo(row.dataset.swap);
  });

  ui.returnTo.addEventListener('click', () => {
    const back = state.returnTo;
    if (back) jumpTo(state.plan.indexOf(back));
  });

  // Escape closes the panel, because a mode that can be entered by mistake has to be leavable
  // without hunting. Nothing else on this screen listens for a key, so there is nothing to fight.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.charting) {
      closeLiftChart({ focus: true });
      return;
    }
    if (event.key === 'Escape' && state.swapping) {
      closeSwapper({ focus: true });
      return;
    }
    if (event.key === 'Escape' && state.overview) closeOverview({ focus: true });
  });

  ui.dayPicker.addEventListener('click', (event) => {
    const button = event.target.closest('[data-day]');
    if (button) chooseDay(button.dataset.day);
  });

  ui.feelChips.addEventListener('click', (event) => {
    const button = event.target.closest('[data-feel]');
    if (button) setFeel(button.dataset.feel);
  });

  ui.feelMore.addEventListener('click', () => {
    state.feelTyping = true;
    renderFeel();
    ui.feelText.focus();
  });

  // Takes the typing into memory on Enter and on blur. It no longer writes: Done does that. Both
  // handlers stay, because a phone that locks with the keyboard up never fires `change`, and the
  // draft has to be held before the screen goes away either way.
  const takeTyping = () => {
    const typed = ui.feelText.value.trim();
    if (state.feelText === typed) return;
    state.feelText = typed;
    state.feelSaved = false;
    keepDraft();
    renderFeel();
  };
  ui.feelText.addEventListener('change', takeTyping);
  ui.feelText.addEventListener('blur', takeTyping);

  // The submit. Everything the client said goes down here, in one write, and the card says so.
  ui.feelDone.addEventListener('click', () => {
    takeTyping();
    saveNote();
  });

  ui.typeToggle.addEventListener('click', () => {
    if (state.typing) {
      commitTyped();
      exitTypingMode();
    } else {
      enterTypingMode();
    }
  });

  for (const input of [ui.weightInput, ui.repsInput]) {
    input.addEventListener('change', commitTyped);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        commitTyped();
        exitTypingMode();
      }
    });
  }
}

/**
 * The dead ends: signed in but bound to nobody, no client, no program, no days in it.
 *
 * Everything that could log a set goes, including the rest timer and the way into the day. A
 * countdown on a screen with no session behind it is the app pretending, and the chip would open
 * a panel listing nothing.
 */
function nothingToLog(name) {
  ui.exerciseName.textContent = name;
  ui.controls.hidden = true;
  ui.rest.hidden = true;
  ui.dayJump.hidden = true;
}

/**
 * What a `?on=` or `?session=` address is asking for, or null for an ordinary day.
 *
 * `?on=YYYY-MM-DD` is a new workout on a past day, from the Session history card. `?session=id` is
 * one already logged, opened again to add to it or take sets back. Both come back as the program
 * that applied that day, the moment the clock should stand at, and the cut the prefill history is
 * taken at. A day that cannot be logged against is `{ refused }` with the sentence to show.
 */
async function resolvePast(storage, clientId, sessions) {
  const params = new URLSearchParams(location.search);
  const sessionId = params.get('session');
  const onParam = params.get('on');
  if (!sessionId && !onParam) return null;

  const assignments = await storage.query('assignments', { client_id: clientId });

  if (sessionId) {
    // From loadSessions, so a discarded session and anybody else's are both simply not found.
    const session = sessions.find((row) => row.id === sessionId);
    if (!session) return { refused: 'That session is not in your history any more.' };
    const day = localDayOf(session.started_at);
    const assignment =
      assignments.find((row) => row.id === session.assignment_id) ??
      assignmentOn(assignments, day, latestAssignment);
    const rows = await storage.query('set_logs', { session_id: session.id });
    // Never ahead of the real clock, which is what reopening this morning's session would do.
    const anchor = resumeAnchor(session, rows);
    return {
      day,
      session,
      assignment: withoutClockLed(assignment),
      anchor: anchor > new Date().toISOString() ? new Date().toISOString() : anchor,
      before: session.started_at,
    };
  }

  // Outside the window is an old link or a hand edited address, and today is the answer to both.
  const day = pastDayFrom(onParam);
  if (!day) return null;
  const anchor = noonOn(day);
  return {
    day,
    session: null,
    assignment: withoutClockLed(assignmentOn(assignments, day, latestAssignment)),
    anchor,
    before: anchor,
  };
}

/**
 * The program without its clock-led days.
 *
 * An interval block is run against a timer and rebuilds its position from the gaps between its
 * rows, so it has no meaning typed in from memory a week later. It is left off the picker rather
 * than offered and refused.
 */
function withoutClockLed(assignment) {
  if (!assignment?.snapshot) return assignment;
  const days = (assignment.snapshot.days ?? []).filter((day) => !clockLed(day));
  return { ...assignment, snapshot: { ...assignment.snapshot, days } };
}

/** The history a plan is prefilled from: everything, or on a past day, what came before it. */
function planningHistory(sessions) {
  return state.past ? sessionsBefore(sessions, state.past.before) : sessions;
}

/** The bar that says these sets are landing on another day, and the way back to Progress. */
function showPastBar(past) {
  const when = new Date(noonOn(past.day)).toLocaleDateString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric',
  });
  el('past-bar').hidden = false;
  el('past-what').textContent = `${past.session ? 'Editing' : 'Logging'} ${when}.`;
  const params = new URLSearchParams(location.search);
  params.delete('on');
  params.delete('session');
  const rest = params.toString();
  el('past-bar').querySelector('a').href = `progress.html${rest ? `?${rest}` : ''}`;
}

/**
 * The bar that says this screen is not real training.
 *
 * Named, because "Rehearsal" alone does not say whose program is on screen and a trainer with six
 * clients needs that more than they need the word. Possessive rather than "for Emma", so the
 * sentence reads as a fact about the program rather than as an offer to log something on her
 * behalf, which is the one thing this screen must never be mistaken for.
 */
function markRehearsal(client) {
  const name = client.display_name ?? 'this client';
  ui.rehearseBar.hidden = false;
  ui.rehearseWhat.textContent = `Rehearsing ${name}’s program. Nothing here is saved.`;
}

async function main() {
  let booted;
  try {
    booted = await boot({ role: 'client' });
  } catch (error) {
    nothingToLog('Cannot open storage');
    showNotice(`${error.message} Serve this folder over http, not file://`);
    return;
  }
  if (!gate(booted)) return;

  const { storage, actor, mode } = booted;
  state.storage = storage;
  mountShell(booted, 'log');

  // Before the first render and before anything is read, so there is no frame of this screen that
  // looks like somebody's real session. The storage is already memory by this point: the bar
  // reports that fact, it does not cause it.
  if (booted.rehearsing) markRehearsal(booted.rehearsing);

  // Before anything prints a weight. The viewer on this screen is always the client whose sets
  // these are, so their own row is both what is read and what a tap would write.
  await loadUnit(storage, actor);

  if (mode === 'unbound') {
    nothingToLog('Nothing assigned');
    // The only screen this person can reach, so it has to carry the way off it.
    el('account').hidden = false;
    showNotice('You are signed in, but no trainer has added this email as a client yet.');
    return;
  }
  if (booted.error) showNotice(booted.error);

  if (!actor || !actor.clientId) {
    nothingToLog('No client selected');
    el('account').hidden = false;
    showNotice('Switch to a client with the dev role control.');
    return;
  }
  const { client, assignment: today, sessions } = await loadClientData(storage, actor.clientId);
  state.client = client;

  // A past day, if the address asks for one. Resolved before anything is planned, because it
  // changes which program applies, which history the prefill reads, and the clock every row is
  // stamped with. See js/past.js.
  const past = await resolvePast(storage, actor.clientId, sessions);
  if (past?.refused) {
    nothingToLog('Nothing to edit');
    showNotice(past.refused);
    return;
  }
  const assignment = past ? past.assignment : today;
  state.assignment = assignment;
  if (past) {
    state.past = { day: past.day, editing: Boolean(past.session), before: past.before };
    state.clock = shiftedClock(past.anchor);
    showPastBar(past);
  }
  const history = past ? sessionsBefore(sessions, past.before) : sessions;

  // The state every client is in for the minutes or days between being added and being given a
  // program. It used to throw on assignment.snapshot and leave the word "Loading" on screen
  // forever, which is the first thing a new person would ever have seen of this app.
  //
  // Not phrased as an apology, and not offering an action, because there is genuinely nothing
  // for them to do here: only their trainer can assign a program. Naming who it is waiting on
  // is the honest version.
  if (!assignment) {
    // The steppers and Log set have to go with it. Leaving a live primary action on a screen
    // with no plan behind it invites a tap that writes a set against nothing.
    nothingToLog('No program yet');
    showNotice(NO_PROGRAM_YET);
    return;
  }

  // Read live rather than from the frozen snapshot: the increment describes the equipment in
  // the room, not the program, so a rack that changes should reach an old assignment too. Where
  // this query returns nothing for a lift, incrementOf falls back to the snapshot, because a
  // client can only read their own trainer's exercises and a program built from somebody else's
  // is a program whose whole library is invisible to the person doing it.
  const exercises = await storage.query('exercises', {});
  state.increments = new Map(exercises.map((row) => [row.id, row.increment_kg]));
  state.equipment = new Map(exercises.map((row) => [row.id, row.equipment]));
  state.exercises = exercises;

  const snapshot = assignment.snapshot;

  // A session already in progress, if there is one.
  //
  // This screen's whole state is one object in one tab, and a phone that locks for long enough
  // loses that tab. Everything logged is on disk, so what is actually missing after a reload is
  // only the app's memory of where it had got to, and the rows are enough to rebuild it.
  //
  // Without this the reload was worse than starting over. pickDay suggests the day trained longest ago,
  // and a session exists the moment the first set is logged, so coming back mid workout landed on
  // the next day of the split rather than the one being trained: back and chest turned into
  // shoulders. Choosing the right day again then rebuilt the plan from history that now included
  // the half finished session, so the day shrank to the sets already done and closed itself on
  // the next tap.
  //
  // On a past day the session to open is the one the address named, or none for a new one.
  const open = past ? past.session : openSession(sessions);
  const openDay = open ? sortedDays(snapshot).find((day) => day.day_index === open.day_index) : null;
  if (past?.session && !openDay) {
    // The day is gone from the program, or it was run against the clock and resolvePast took it
    // out. Either way there is no seat to put its sets back in, and opening some other day under
    // this session would move it.
    nothingToLog('Nothing to edit');
    showNotice('This session can only be changed on the day it was logged.');
    return;
  }
  state.day = openDay ?? pickDay(snapshot, history);

  // A program with no days in it. Reachable today, because deleting the last day of a template
  // in the builder is allowed. From this side of the app it is the same situation as no program
  // at all, so it gets the same screen rather than a blank one, and it names the same person.
  if (!state.day) {
    nothingToLog('No program yet');
    showNotice(NO_PROGRAM_YET);
    return;
  }

  setEmomDay(state.day);

  // The same function the day picker goes through. A set on disk is a set that was done, wherever
  // in the day it sits, and both ways of arriving on a day have to put those sets back the same
  // way or they are two answers to one question.
  await openDayOn(state.day, history, openDay ? open : null);

  if (openDay) {
    state.sessionRecord = open;
    // Already on disk, so the next write must not try to insert it again.
    state.sessionWritten = true;
    state.sessionClosed = false;
    // Anything said about this session before the interruption comes back with it, chip and all.
    // A client who answered, locked the phone, and came back to log one more set would otherwise
    // find the row blank and either answer twice or assume the first answer was lost.
    // The row first, then anything unsent on top of it: a draft only exists because Done was not
    // pressed, so it is newer than whatever the row is carrying.
    const already = parseNote(open.client_note);
    state.feel = already.feel;
    state.feelText = already.text;
    state.feelTyping = Boolean(already.text);
    // Whatever is on the row got there through Done, so it counts as saved until something moves.
    state.feelSaved = Boolean(open.client_note);
    // And an unsent draft goes on top, because it only exists because Done was not pressed.
    if (restoreDraft(open.id)) state.feelSaved = false;
  }

  renderDayPicker(snapshot, history);
  ui.weightInput.step = unit() === 'lb' ? '5' : '2.5';

  // Flipping mid session is safe: state.weightKg is kilograms and stays put, so the number on the
  // stepper changes and the load on the bar does not. The step changes with it, which is the
  // point, because 2.5 kg is not a thing a pound gym can add.
  mountUnitSetting(el('unit-setting'));
  onUnitChange(() => {
    ui.weightInput.step = unit() === 'lb' ? '5' : '2.5';
    render();
  });

  wire();
  stopRest();
  render();

  // Said out loud, because the failure this fixes was not only landing on the wrong day, it was
  // having no way to tell whether the session was still going. The count is what makes it
  // checkable against the room: somebody who has done four sets and reads four knows the app
  // kept up. Neutral tone, since nothing went wrong and being interrupted is not a failure.
  if (openDay && state.logged.length && !past) {
    const sets = state.logged.length;
    showNotice(`Back in ${dayTitle(state.day)}, ${sets} ${sets === 1 ? 'set' : 'sets'} in.`);
  }
}

main();
