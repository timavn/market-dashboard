// Whether a published Risk Range has been getting wider or narrower, read the way the highs and lows are:
// each session against the one before, and the run of same-direction sessions ending today.

/**
 * `widths` oldest to today. Steps are '+' wider, '-' narrower, '=' unchanged; an unchanged session neither adds to
 * nor ends a run. `changePct` is today's width against the width the run started from.
 */
export function rangeWidthRun(widths) {
  const steps = widths.slice(1).map((width, index) => Math.sign(width - widths[index]));
  let direction = 0;
  let run = 0;
  let start = widths.length - 1;
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    if (steps[index] === 0) continue;
    if (direction === 0) direction = steps[index];
    if (steps[index] !== direction) break;
    run += 1;
    start = index;
  }
  return { steps: steps.map((step) => (step > 0 ? '+' : step < 0 ? '-' : '=')).join(''), direction, run,
    changePct: run && widths[start] > 0 ? ((widths.at(-1) / widths[start]) - 1) * 100 : null };
}

/** "Wider 3 sessions running, from 19 bp to 24 bp", for a tooltip; `format` prints one width. */
export function rangeWidthSentence({ direction, run }, widths, format) {
  if (!run) return 'Width unchanged';
  let start = widths.length - 1;
  for (let counted = 0; counted < run; start -= 1) if (widths[start] !== widths[start - 1]) counted += 1;
  return `${direction > 0 ? 'Wider' : 'Narrower'} ${run} session${run === 1 ? '' : 's'} running, from ${format(widths[start])} to ${format(widths.at(-1))}`;
}

/** Each session's width against the session before, in percent, oldest to today; one per tick. */
export function rangeWidthChanges(widths) {
  return widths.slice(1).map((width, index) => (widths[index] > 0 ? ((width / widths[index]) - 1) * 100 : null));
}
