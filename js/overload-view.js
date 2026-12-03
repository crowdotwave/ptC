// The words and the list that go with the progressive overload chart, shared by the progress
// screen and the chart panel on the logging screen so the two cannot say it differently.
//
// Formats nothing itself beyond arranging: every weight goes through js/units.js.

import { weightLabel, toDisplay, unit } from './units.js';

const esc = (v) =>
  String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const volumeText = (kg) => `${Math.round(toDisplay(kg)).toLocaleString()} ${unit()}`;

const shortDay = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** The last top set, as it was lifted: "135 lb × 8". */
export function overloadHeadline(overload) {
  const last = overload.series[overload.series.length - 1];
  return last ? `${weightLabel(last.weightKg)} × ${last.reps}` : '';
}

/** What moved, said in words, because the heavier stroke must never be the only signal. */
const BEAT_WORDS = {
  weight: 'More weight',
  reps: 'More reps',
  volume: 'More work',
};

export function overloadCaption(overload) {
  const working = overload.series.filter((p) => !p.isDeload);
  if (!working.length) return 'Nothing logged for this lift yet.';
  if (working.length === 1) return 'First session logged. Next time, beat this.';
  const last = working[working.length - 1];
  const lead = last.beat
    ? `${BEAT_WORDS[last.beat]} than the session before.`
    : 'Next time, add a rep or a little weight.';
  const tally =
    overload.compared > 1
      ? ` Moved something forward in ${overload.compared === overload.beaten ? 'every one' : `${overload.beaten} of the last ${overload.compared}`} sessions.`
      : '';
  return `${lead}${tally} Thicker line and bigger dot mark more weight or more reps.`;
}

/**
 * The newest sessions, newest first, as rows a glance can read across: when, the top set, every
 * set, and the volume. The chart says the shape; this says the numbers without a single tap.
 */
export function renderOverloadList(overload, { limit = 4 } = {}) {
  const rows = overload.series.slice(-limit).reverse();
  if (!rows.length) return '';
  return (
    '<ol class="overload__list">' +
    rows
      .map((p) => {
        const sets = p.sets.map((s) =>
          Math.abs(s.weightKg - p.weightKg) < 0.05 ? `${s.reps}` : `${s.reps}@${Math.round(toDisplay(s.weightKg) * 10) / 10}`,
        );
        const tag = p.isDeload ? 'Deload' : p.beat ? BEAT_WORDS[p.beat] : '';
        return (
          '<li class="overload__row">' +
          `<span class="overload__day">${esc(shortDay(p.date))}</span>` +
          `<span class="overload__top num">${esc(weightLabel(p.weightKg))} <span class="overload__x">×</span> ${esc(p.reps)}</span>` +
          `<span class="overload__vol num">${esc(volumeText(p.volumeKg))}</span>` +
          `<span class="overload__sets num">Reps ${esc(sets.join(', '))}</span>` +
          (tag ? `<span class="overload__tag${p.beat ? ' is-progress' : ''}">${p.beat ? '▲ ' : ''}${esc(tag)}</span>` : '') +
          '</li>'
        );
      })
      .join('') +
    '</ol>'
  );
}
