import React, { useState } from 'react';

// Higher highs and higher lows of the published Risk Range, as the Predictive Markets board draws them.
const STEP_CLASS = { '+': 'is-higher', '-': 'is-lower', '=': 'is-unchanged' };
const STEP_LABEL = { '+': 'higher', '-': 'lower', '=': 'unchanged' };
// Today's move as HL/LL/=L for lows and HH/LH/=H for highs.
const todayMove = (steps, leg) => {
  const step = steps.at(-1);
  const text = step === '+' ? (leg === 'low' ? 'HL' : 'HH') : step === '-' ? (leg === 'low' ? 'LL' : 'LH') : `=${leg === 'low' ? 'L' : 'H'}`;
  return { text, tone: step === '+' ? ' is-on' : step === '-' ? ' is-against' : '' };
};
const runLabel = (run, leg) => {
  const count = Number(run);
  if (!count) return { text: '—', className: 'analyst-prediction-stack--muted' };
  const higher = count > 0;
  return { text: `${higher ? 'H' : 'L'}${leg === 'low' ? 'L' : 'H'} ${Math.abs(count)}`,
    className: higher ? 'analyst-process--positive' : 'analyst-process--negative' };
};
// The ATH line opens a small note under it with the date the record was set.
function AthLine({ level, distance, date }) {
  const [open, setOpen] = useState(false);
  const reading = <>
    <span className="analyst-prediction-structure-record">{level}</span>
    {distance && <span className="analyst-prediction-structure-distance">{` : ${distance}`}</span>}
  </>;
  if (!date) return <span className="analyst-prediction-stack">{reading}</span>;
  return <span className="analyst-prediction-structure-ath">
    <button type="button" className="analyst-prediction-structure-ath__toggle" aria-expanded={open}
      onClick={() => setOpen(value => !value)} onBlur={() => setOpen(false)}
      onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }}>{reading}</button>
    {open && <span role="tooltip" className="analyst-prediction-structure-ath__date">ATH on {date}</span>}
  </span>;
}
// Hedgeye reads volume against the Trend: a move against it on DV is a buy (Bullish) or short (Bearish) setup,
// on AV a warning. A move with the Trend on AV confirms it; on DV it says nothing either way and keeps the plain outline.
const VOLUME_TONE = { supports: ' is-on', warns: ' is-against', confirms: ' is-on' };
const VOLUME_ARROW = { '+': '↑', '-': '↓' };
const VOLUME_SENTENCE = { DV: 'volume below its 30-day average', AV: 'volume above its 30-day average' };
const VOLUME_DAY = { '+': 'Up day on ', '-': 'Down day on ' };
const VOLUME_READING = { supports: ' (against the Trend: setup)', warns: ' (against the Trend: warning)',
  confirms: ' (with the Trend: confirmation)' };
/** The highs' and the lows' run count, each with its sessions oldest to today. */
function StructureRuns({ low, high }) {
  return <>
    {[['high', ...high], ['low', ...low]].map(([leg, steps, run]) => {
      const count = runLabel(run, leg);
      return <span key={leg} className="analyst-prediction-stack analyst-prediction-structure-leg">
        <span className={`analyst-prediction-structure-count ${count.className}`}>{count.text}</span>
        <span className="analyst-prediction-structure-steps" aria-label={`${leg === 'low' ? 'Lows' : 'Highs'}, oldest to today: ${[...steps].map(step => STEP_LABEL[step]).join(', ')}`}>
          {[...steps].map((step, index) => <i key={index} className={STEP_CLASS[step]} />)}
        </span>
      </span>;
    })}
  </>;
}

/** `match` is a STRUCT token's fields (AnalystPredictionReport.jsx); match[0] is unused. */
export default function StructureCell({ match, ...span }) {
  const [, lowSteps, lowRun, highSteps, highRun, ath, athDate, athPct, topAbove, unit, volume, volumeTone, direction] = match;
  const legs = [['high', highSteps, highRun], ['low', lowSteps, lowRun]];
  const moves = [todayMove(lowSteps, 'low'), todayMove(highSteps, 'high'),
    { text: 'ATH', tone: topAbove === '1' ? ' is-record' : '' },
    ...(volume ? [{ text: `${VOLUME_ARROW[direction] || ''}${volume}`, tone: VOLUME_TONE[volumeTone] || '' }] : [])];
  // The level reads blue; after a black colon, how far price is below it (a + marks price above it).
  const athLevel = topAbove === '1' ? `Top > ATH ${ath}${unit}` : `ATH ${ath}${unit}`;
  const pct = Number(athPct);
  const athDistance = athPct ? `${pct > 0 ? '+' : ''}${Math.abs(pct)}%` : null;
  // The tooltip says in words what the percent is: price against the all-time high.
  const record = `${ath}${unit}${athDate ? ` (${athDate})` : ''}`;
  const athSentence = !ath ? 'All-time high unavailable'
    : topAbove === '1' ? `Range top above the all-time high of ${record}`
      : !athPct ? `All-time high ${record}`
        : pct === 0 ? `Price at the all-time high of ${record}`
          : `Price ${Math.abs(pct)}% ${pct < 0 ? 'below' : 'above'} the all-time high of ${record}`;
  const label = [`Today ${moves.map(move => move.text).join(' ')}`,
    ...legs.map(([leg, , run]) => runLabel(run, leg).text), athSentence,
    ...(volume ? [`${VOLUME_DAY[direction] || 'Day on '}${VOLUME_SENTENCE[volume]}${VOLUME_READING[volumeTone] || ' (not against the Trend)'}`] : [])].join(' · ');
  return <td {...span} className="analyst-prediction-structure-cell" title={label}>
    <span className="analyst-prediction-stack analyst-prediction-structure-moves">
      {moves.map(move => <span key={move.text} className={`analyst-prediction-structure-move${move.tone}`}>{move.text}</span>)}
    </span>
    <StructureRuns low={[lowSteps, lowRun]} high={[highSteps, highRun]} />
    {ath ? <AthLine level={athLevel} distance={athDistance} date={athDate} />
      : <span className="analyst-prediction-stack analyst-prediction-stack--muted">ATH N/A</span>}
  </td>;
}
