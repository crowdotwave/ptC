// How long since each day of the program was last trained, for the day picker.
//
// Read off the lifts, not off sessions.day_index. A day_index only means something inside the
// assignment it was logged against, and programs get rebuilt: when Chris's Shoulders day folded into
// his leg day, every old shoulder session kept day_index 1, which on the new program is the merged
// day, and every old leg session kept day_index 2, which is no day at all. Asking "when did I last
// do any lift on this day" survives that, and it is also the question the number is for: how
// rested are these muscles.

import { activeSetLogs } from './history.js';

/**
 * The newest moment any lift on `day` was logged, as epoch ms, or null if never.
 *
 * `sessions` is oldest first (loadSessions), so this walks from the end and stops at the first
 * session that trained the day: usually one or two reads. `rowsFor(session)` answers that
 * session's set_logs. Warmups count, since a warmed up lift is a lift that was trained, and
 * retracted or corrected rows do not, through activeSetLogs like every other reader.
 */
export async function lastTrainedAt(day, sessions, rowsFor, { exclude = null } = {}) {
  const lifts = new Set((day?.items ?? []).map((item) => item.exercise_id));
  if (!lifts.size) return null;

  for (let i = sessions.length - 1; i >= 0; i -= 1) {
    const session = sessions[i];
    if (session.id === exclude) continue;
    const rows = activeSetLogs(await rowsFor(session)).filter((row) => lifts.has(row.exercise_id));
    if (!rows.length) continue;
    return Math.max(...rows.map((row) => Date.parse(row.logged_at)).filter(Number.isFinite));
  }
  return null;
}

/**
 * The gap as the picker prints it. Hours, because that is the unit recovery is talked about in,
 * up to four days, after which a count of hours is a number nobody can picture.
 */
export function sinceLabel(at, now = Date.now()) {
  if (at == null || !Number.isFinite(at)) return 'Not yet';
  const hours = Math.floor(Math.max(0, now - at) / 3_600_000);
  if (hours < 1) return 'Under 1h ago';
  if (hours < 96) return `${hours}h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}
