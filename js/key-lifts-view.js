// The markup for the key lifts overview. Numbers come from js/key-lifts.js; every weight goes
// through js/units.js so a unit toggle is a redraw and nothing else.

import { weightLabel } from './units.js';
import { STATUS_WORDS } from './key-lifts.js';

const esc = (v) =>
  String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const shortDay = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** The top set as it was lifted: "135 lb × 8", or "8 reps" with nothing on the bar. */
export function topLine(card) {
  if (card.kind === 'reps' || !(card.top.weightKg > 0)) return `${card.top.reps} reps`;
  return `${weightLabel(card.top.weightKg)} × ${card.top.reps}`;
}

/**
 * What changed since the start of the window, in words. Weight first, because that is the
 * overload that counts most; then reps at the weight on the bar now.
 */
export function changeLine(card) {
  const c = card.change;
  if (!c) return card.status === 'new' ? 'First session logged' : '';
  const when = card.since ? ` since ${shortDay(card.since)}` : '';
  if (c.kind === 'weight') {
    return `${c.kg > 0 ? '+' : '−'}${weightLabel(Math.abs(c.kg))}${when}`;
  }
  if (c.reps === 0) return `No change${when}`;
  const at = c.atKg > 0 ? ` at ${weightLabel(c.atKg)}` : '';
  return `${c.reps > 0 ? '+' : '−'}${Math.abs(c.reps)} rep${Math.abs(c.reps) === 1 ? '' : 's'}${at}${when}`;
}

/**
 * The little line. Each card scales to its own lift, so it shows shape, never a comparison between
 * cards. Decorative: the words on the card say everything the line does.
 */
export function sparkline(values) {
  if (!values.length) return '';
  const w = 100;
  const h = 28;
  const pad = 3;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const x = (i) => (values.length === 1 ? w / 2 : pad + (i * (w - pad * 2)) / (values.length - 1));
  const y = (v) => (hi === lo ? h / 2 : h - pad - ((v - lo) / span) * (h - pad * 2));
  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  const [lx, ly] = pts[pts.length - 1].split(',');
  return (
    `<svg class="keylift__spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">` +
    (pts.length > 1 ? `<polyline points="${pts.join(' ')}" />` : '') +
    `<circle cx="${lx}" cy="${ly}" r="2.4" /></svg>`
  );
}

/**
 * The whole section body. `cards` are { card, name } in the order to show them;
 * `choosing` swaps the grid for the checklist of `pool` ({ id, name, on }).
 */
export function renderKeyLifts({ cards, choosing, pool }) {
  if (choosing) {
    return (
      '<ul class="keylifts__choose">' +
      pool
        .map(
          (lift) =>
            '<li><label class="keylifts__option">' +
            `<input type="checkbox" data-keylift="${esc(lift.id)}"${lift.on ? ' checked' : ''} />` +
            `<span>${esc(lift.name)}</span></label></li>`,
        )
        .join('') +
      '</ul>'
    );
  }
  if (!cards.length) {
    return '<p class="chart__caption">Log a session of a weighted lift and it shows up here.</p>';
  }
  return (
    '<ul class="keylifts__grid">' +
    cards
      .map(({ card, name }) => {
        const change = changeLine(card);
        return (
          '<li>' +
          `<button type="button" class="keylift" data-lift="${esc(card.exerciseId)}" data-status="${card.status}">` +
          `<span class="keylift__name">${esc(name)}</span>` +
          `<span class="keylift__top num">${esc(topLine(card))}</span>` +
          sparkline(card.spark) +
          (change ? `<span class="keylift__change num">${esc(change)}</span>` : '') +
          `<span class="keylift__status">${STATUS_WORDS[card.status]}</span>` +
          '</button></li>'
        );
      })
      .join('') +
    '</ul>'
  );
}
