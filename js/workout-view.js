// The whole workout, read mid session, and the way to any lift in it.
//
// The gap this closes is a room problem rather than a screen problem. A rack or a machine is
// taken, so the lift that comes next is not the lift that can be done next, and until now the
// only answers were to skip it or to leave the screen entirely. The order in a program is the
// trainer's intent, not a queue somebody has to stand in.
//
// So this is two things at once and both are the point: what the session is, and where in it to
// go. Reading it required a trip to the Programs tab, which is a different page, loses the day
// the client is actually on, and cannot say what has been logged so far.
//
// Pure, like js/program-view.js and js/session-view.js: it takes plan entries and returns a
// string, so test.js can check the markup with no DOM. Everything it knows about a session comes
// from `status` on the entries, which the logging screen owns. It also takes the snapshot day
// those entries were built from, because the rows carrying no sets are the ones the plan drops and
// they are still part of what the day asks of somebody.
//
// It deliberately does NOT reuse renderProgram. That renderer reads a frozen snapshot and knows
// nothing about what has been logged, which is most of what this one has to say, and the two
// answer different questions: one is the program, this is today.

import { targetLine, parseGroup } from './program.js';
import { sortedItems } from './snapshot.js';

const esc = (v) =>
  String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * A set still to be done.
 *
 * Three states, and the absence of one is the default: an entry nobody has touched has no status
 * at all. That keeps js/plan.js free of session state, which is not its job, and it means a plan
 * built fresh is pending by construction rather than by a loop that has to remember to run.
 */
export const isPending = (entry) =>
  Boolean(entry) && entry.status !== 'logged' && entry.status !== 'skipped';

/**
 * The plan grouped back into lifts.
 *
 * Contiguous runs of the same item, by identity rather than by exercise id. A day that programs
 * the same lift twice, which happens on a sheet that opens and closes with the same carry, is two
 * lifts on this list and not one row claiming eight sets.
 */
export function liftRuns(plan) {
  const runs = [];
  plan.forEach((entry, index) => {
    const last = runs[runs.length - 1];
    if (last && last.item === entry.item) {
      last.entries.push(entry);
      last.to = index;
      return;
    }
    runs.push({ item: entry.item, entries: [entry], from: index, to: index });
  });
  return runs;
}

/**
 * One row per lift, carrying everything the list needs and nothing the DOM needs.
 *
 * `at` is the plan index a tap should land on, and null means there is nowhere left to land: every
 * set of that lift is logged. Those rows are not buttons. Going back to a finished lift can only
 * mean doing another set of it, and Add set is already that, on the lift the client is on, one tap,
 * prefilled. A row that quietly appended a set because a thumb brushed it would be the one control
 * in this app that writes something nobody asked for.
 *
 * A lift that was skipped is reachable, and that is a change of mind rather than an oversight. Skip
 * moves somebody on now, and it used to be permanent for the length of the session only because a
 * cursor could not go backwards. Leaving it permanent once the cursor can would be inventing a dead
 * end and putting no undo on it, which is worse than the thing it replaced. The caller puts those
 * sets back to pending when the tap lands.
 *
 * `day` is the snapshot day the plan was built from, and passing it is what puts the rows the
 * trainer marked as not logged back on this list. js/plan.js never sees those items, deliberately:
 * they own no sets and stepping through them would mean recording a number nobody measured. But a
 * row that is not in the plan used to be a row that did not exist here either, and the panel is the
 * client's answer to what this day is. So a cardio interval, a run, or a 6 second iso vanished
 * between the program and the session, the day quietly lost exercises, and the row beneath the gap
 * read as though it had taken the missing one's place. Every one of those is real in one of the
 * programs this app is running: a whole long run day rendered as "No lifts in this day".
 *
 * js/program-view.js already settled this and the words there are the argument: marked rather than
 * hidden, because a client who cannot see the cardio block on their own program is reading a
 * different program from the one their trainer wrote. That was true of the program tab while this
 * screen did the hiding anyway. Omitting `day` keeps the old behaviour, which is what a caller
 * holding a plan and no snapshot has.
 */
export function overviewRows(plan, cursor = -1, day = null) {
  const current = plan[cursor] ?? null;

  const lifts = liftRuns(plan).map((run) => {
    const pending = run.entries.filter(isPending);
    const reachable = pending.length
      ? pending
      : run.entries.filter((entry) => entry.status === 'skipped');
    const isCurrent = Boolean(current) && current.item === run.item;

    return {
      name: run.item.exercise?.name ?? 'Unnamed lift',
      variation: run.item.variation ?? null,
      group: run.item.group_label ?? null,
      target: targetLine(run.item),
      notes: run.item.notes ?? null,
      at: reachable.length ? plan.indexOf(reachable[0]) : null,
      isCurrent,
      logged: run.entries.filter((entry) => entry.status === 'logged').length,
      planned: run.entries.length,
      position: isCurrent ? run.entries.indexOf(current) + 1 : null,
      shown: false,
      // Where the trainer put it, so the merge below can seat it. `from` is the fallback for a
      // caller building a plan out of bare items, which the tests do.
      order: run.item.order_index ?? run.from,
    };
  });

  const shown = sortedItems(day)
    .filter((item) => item.is_logged === false)
    .map((item, index) => ({
      name: item.exercise?.name ?? 'Unnamed lift',
      variation: item.variation ?? null,
      group: item.group_label ?? null,
      target: targetLine(item),
      notes: item.notes ?? null,
      // Nowhere to land and nothing to land on. Not a button, for the same reason a finished lift
      // is not one: the only thing a tap could do here is write something nobody asked for.
      at: null,
      isCurrent: false,
      logged: 0,
      planned: 0,
      position: null,
      shown: true,
      order: item.order_index ?? index,
    }));

  if (!shown.length) return lifts;
  // Stable, so two rows the trainer left on the same number keep the order they were read in.
  return [...lifts, ...shown].sort((a, b) => a.order - b.order);
}

/**
 * What one lift has had done to it, in words.
 *
 * A lift nobody has started and a lift that was passed over read identically, and that is the
 * decision rather than an oversight. CLAUDE.md says a skip is not a failure state: no warning
 * colour, no badge, no running count of what was missed. Since the row stays on the list and stays
 * one tap away, the difference between the two has also stopped being a difference: both are a
 * lift with sets left and a way to go and do them.
 *
 * A row that owns no sets says a different thing entirely, and the wording is the whole point of
 * separating them. "Not logged yet" on this list means you have not done it, go and do it. The
 * trainer marking a row as not logged means there is nothing here to record, which is why it is
 * "Nothing to log": one word apart and the two would be read as the same sentence.
 */
export function stateLine(row) {
  if (row.shown) return 'Nothing to log';
  if (row.isCurrent) return `Now, set ${row.position} of ${row.planned}`;
  if (row.logged) return `${row.logged} of ${row.planned} sets logged`;
  return 'Not logged yet';
}

/**
 * Where in the day the client is, for the header chip and the panel head.
 *
 * Position, never progress. "Lift 3 of 7" is true whatever has been skipped, whereas any count of
 * lifts done has to decide what a passed over lift is, and every answer to that is either a lie or
 * a scoreboard.
 *
 * Counts lifts and not rows. A row with no sets in it is not somewhere the client can be standing,
 * so folding the instruction rows into this total would make "Lift 2 of 6" name a position nothing
 * can ever reach. js/program-view.js counts the same two things separately for the same reason, and
 * this borrows its words for a day that is all instruction: a long run day is not "no lifts", it is
 * a day whose one row is not a lift.
 *
 * Counts the trainer's numbers, not rows, so a superset is one lift. The list under the chip prints
 * the group label, and 3A and 3B are both "3" there: counting them as two put the header one ahead
 * of the list for every lift after the superset ("Lift 8 of 10" on the row numbered 7).
 */
export function positionLine(rows) {
  const lifts = rows.filter((row) => !row.shown);
  if (!lifts.length) {
    const shown = rows.length;
    return shown ? `${shown} not logged` : 'No lifts in this day';
  }
  // A row with no label is a lift of its own.
  const keys = lifts.map((row, i) => parseGroup(row.group).group ?? `#${i}`);
  const stations = [...new Set(keys)];
  const current = lifts.findIndex((row) => row.isCurrent);
  const at = current >= 0 ? stations.indexOf(keys[current]) + 1 : 0;
  const total = stations.length;
  return at ? `Lift ${at} of ${total}` : `${total} lift${total === 1 ? '' : 's'}`;
}

function renderRow(row) {
  const cells =
    `<span class="worknav__num num">${esc(row.group ?? '')}</span>` +
    `<span class="worknav__body">` +
    `<span class="worknav__name">${esc(row.name)}` +
    (row.variation ? ` <span class="worknav__variation">${esc(row.variation)}</span>` : '') +
    `</span>` +
    (row.target ? `<span class="worknav__target">${esc(row.target)}</span>` : '') +
    // A pill rather than a state line, and it is the same hollow pill the program tab puts on the
    // same row. What has been done to a lift and the fact that a row is not a lift are different
    // kinds of statement, and this list already reads at a glance in a gym.
    (row.shown
      ? `<span class="worknav__tag">${esc(stateLine(row))}</span>`
      : `<span class="worknav__state num">${esc(stateLine(row))}</span>`) +
    (row.notes ? `<span class="worknav__note">${esc(row.notes)}</span>` : '') +
    `</span>`;

  // A CHEVRON IS WHAT SEPARATES PRESSABLE FROM NOT, now that this list is flat.
  //
  // It used to be the fall of light: a lift you could jump to caught light along its top edge and
  // a finished one was a bare slab, so the signal saying "you cannot go here" was the same signal
  // saying "this is not a control". That worked, and it does not survive the panel becoming rows
  // in one card, because there is no longer a per row surface to light. The replacement is what
  // every list based app uses, and it is a shape rather than a colour, which is what the encoding
  // rules ask for. The state line under the name says it a second time in words, as it always did.
  const arrow =
    `<svg class="worknav__go" viewBox="0 0 20 20" aria-hidden="true" fill="none" ` +
    `stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M7.5 4l6 6-6 6" /></svg>`;

  // The grid lives on .worknav__grid and never on the row, and that is a bug fix rather than a
  // wrapper for its own sake. A <button> lays its children out in an anonymous box and its own
  // height is not computed from that box's grid rows, so a grid on the button leaves the row sized
  // by min-height with the content spilling past it. Measured on the lift picker, which had the
  // same shape: a 44.98px box around 51px of content. See .row-card in styles.css.
  const grid = (extra) => `<span class="worknav__grid">${cells}${extra}</span>`;

  if (row.shown) return `<li class="worknav__row is-shown">${grid('')}</li>`;
  if (row.at === null) return `<li class="worknav__row is-full">${grid('')}</li>`;

  return (
    `<li><button type="button" class="worknav__row${row.isCurrent ? ' is-now' : ''}" ` +
    `data-jump="${row.at}"${row.isCurrent ? ' aria-current="true"' : ''}>` +
    grid(arrow) +
    `</button></li>`
  );
}

/** The list. The panel around it lives in index.html, because its head and foot never change. */
export function renderOverview(rows) {
  if (!rows.length) return `<p class="worknav__empty">No lifts in this day.</p>`;
  return `<ul class="worknav__list">${rows.map(renderRow).join('')}</ul>`;
}
