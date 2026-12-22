import React, { useState } from 'react';
import { rangeWidthRun, rangeWidthSentence } from '../../utils/rangeWidthRun';
import RangeWidthTicks from './RangeWidthTicks';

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
function AthLine({ level, date }) {
  const [open, setOpen] = useState(false);
  const reading = <span className="analyst-prediction-structure-record">{level}</span>;
  if (!date) return <span className="analyst-prediction-stack">{reading}</span>;
  return <span className="analyst-prediction-structure-ath">
    <button type="button" className="analyst-prediction-structure-ath__toggle" aria-expanded={open}
      onClick={() => setOpen(value => !value)} onBlur={() => setOpen(false)}
      onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }}>{reading}</button>
    {open && <span role="tooltip" className="analyst-prediction-structure-note">ATH on {date}</span>}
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
/** "Dec 4/4.84/5.12 · Dec 7/4.86/5.09": the sessions behind the ticks, oldest first. */
const parseSessions = text => (text || '').split(' · ').map(item => item.split('/'))
  .filter(parts => parts.length === 3).map(([date, low, high]) => ({ date, low, high }));
const level = text => Number(String(text).replace(/,/g, ''));
/** A session's range width: basis points on a yield (unit %), otherwise a percent of the range's midpoint. */
const sessionWidth = ({ low, high }, unit) => {
  const [bottom, top] = [level(low), level(high)];
  if (!(top > bottom)) return null;
  return unit === '%' ? Math.round((top - bottom) * 100) : ((top - bottom) / ((top + bottom) / 2)) * 100;
};
const widthText = (width, unit) => (unit === '%' ? `${width} bp` : `${width.toFixed(1)}%`);
const hasWidths = (sessions, unit) => sessions.length >= 2 && sessions.every(session => sessionWidth(session, unit) !== null);
/** Width, set apart under the highs and lows with the all-time high on its left: a tick a session, wider or narrower. */
function WidthLeg({ sessions, unit, ath }) {
  const widths = sessions.map(session => sessionWidth(session, unit));
  const reading = rangeWidthRun(widths);
  const format = width => widthText(width, unit);
  const listed = sessions.map((session, index) => `${session.date} ${format(widths[index])}`).join(' · ');
  const label = `Width: ${rangeWidthSentence(reading, widths, format)} · ${listed}`;
  return <span className="analyst-prediction-stack analyst-prediction-structure-leg analyst-prediction-structure-width-leg" title={label}>
    <span className="analyst-prediction-structure-count">{ath}</span>
    <RangeWidthTicks widths={widths} label={label}
      className="analyst-prediction-structure-steps analyst-prediction-structure-widths" />
  </span>;
}
/** The highs' and the lows' run count, each with its sessions oldest to today, then the width of each session's range. */
function StructureRuns({ low, high, sessions, unit, ath }) {
  const [open, setOpen] = useState(null);
  const legs = [['high', ...high], ['low', ...low]];
  // A tick compares a session with the one before it, so there is one more session than ticks. Reports saved
  // before the ranges were carried keep plain ticks.
  const clickable = legs.every(([, steps]) => sessions.length === steps.length + 1);
  const onKey = (event, leg, index, count) => {
    if (event.key === 'Escape') { setOpen(null); return; }
    const next = index + ({ ArrowLeft: -1, ArrowRight: 1 }[event.key] || 0);
    if (next === index || next < 0 || next >= count) return;
    event.preventDefault();
    event.currentTarget.parentElement.children[next].focus();
    setOpen({ leg, index: next });
  };
  const rows = legs.map(([leg, steps, run]) => {
    const count = runLabel(run, leg);
    const selected = open?.leg === leg ? open.index : null;
    return <span key={leg} className="analyst-prediction-stack analyst-prediction-structure-leg">
      <span className={`analyst-prediction-structure-count ${count.className}`}>{count.text}</span>
      <span className="analyst-prediction-structure-steps" role={clickable ? 'group' : undefined} aria-label={`${leg === 'low' ? 'Lows' : 'Highs'}, oldest to today: ${[...steps].map(step => STEP_LABEL[step]).join(', ')}`}>
        {[...steps].map((step, index) => (clickable
          ? <button key={index} type="button" className="analyst-prediction-structure-tick"
            aria-label={`${sessions[index + 1].date} ${leg}, ${STEP_LABEL[step]}`} aria-expanded={selected === index}
            tabIndex={index === (selected ?? steps.length - 1) ? 0 : -1}
            onClick={() => setOpen(selected === index ? null : { leg, index })}
            onKeyDown={event => onKey(event, leg, index, steps.length)}><i className={STEP_CLASS[step]} /></button>
          : <i key={index} className={STEP_CLASS[step]} />))}
      </span>
    </span>;
  });
  if (!clickable || !hasWidths(sessions, unit)) return <>{rows}{ath}</>;
  const session = open && sessions[open.index + 1];
  return <span className="analyst-prediction-structure-runs"
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(null); }}>
    {rows}
    <WidthLeg sessions={sessions} unit={unit} ath={ath} />
    {session && <span role="tooltip" className="analyst-prediction-structure-note">
      {`${session.date} · Low ${session.low}${unit} · High ${session.high}${unit}${sessionWidth(session, unit) === null ? ''
        : ` · Width ${widthText(sessionWidth(session, unit), unit)}`}`}</span>}
  </span>;
}

/** `match` is a STRUCT token's fields (AnalystPredictionReport.jsx); match[0] is unused. */
export default function StructureCell({ match, ...span }) {
  const [, lowSteps, lowRun, highSteps, highRun, ath, athDate, athPct, topAbove, unit, volume, volumeTone, direction, sessions] = match;
  const legs = [['high', highSteps, highRun], ['low', lowSteps, lowRun]];
  const moves = [todayMove(lowSteps, 'low'), todayMove(highSteps, 'high'),
    { text: 'ATH', tone: topAbove === '1' ? ' is-record' : '' },
    ...(volume ? [{ text: `${VOLUME_ARROW[direction] || ''}${volume}`, tone: VOLUME_TONE[volumeTone] || '' }] : [])];
  const athLevel = topAbove === '1' ? `Top > ATH ${ath}${unit}` : `ATH ${ath}${unit}`;
  const pct = Number(athPct);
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
    <StructureRuns low={[lowSteps, lowRun]} high={[highSteps, highRun]} sessions={parseSessions(sessions)} unit={unit}
      ath={ath ? <AthLine level={athLevel} date={athDate} />
        : <span className="analyst-prediction-stack analyst-prediction-stack--muted">ATH N/A</span>} />
  </td>;
}
