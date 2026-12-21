import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { rangeWidthChanges, rangeWidthRun } from '../../utils/rangeWidthRun';
import './RangeWidthTicks.css';

const TONE = { '+': 'is-higher', '-': 'is-lower', '=': undefined };

/**
 * A range's width against the session before, a tick a session, oldest to today: green wider, red narrower.
 * A click shows each session's percent change above the ticks. The note is drawn on the page itself, because
 * the Futures sheet's cells clip whatever is inside them.
 */
export default function RangeWidthTicks({ widths, className = '', label }) {
  const [at, setAt] = useState(null);
  const button = useRef(null);
  const steps = [...rangeWidthRun(widths).steps];
  const changes = rangeWidthChanges(widths);
  useEffect(() => {
    if (!at) return undefined;
    const close = () => setAt(null);
    const outside = (event) => { if (!button.current?.contains(event.target)) close(); };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    document.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      document.removeEventListener('pointerdown', outside);
    };
  }, [at]);
  const toggle = () => {
    if (at) { setAt(null); return; }
    const box = button.current.getBoundingClientRect();
    setAt({ left: box.left + (box.width / 2), top: box.top });
  };
  return <button ref={button} type="button" className={`range-width-ticks ${className}`.trim()} aria-label={label}
    aria-expanded={Boolean(at)} onClick={toggle} onBlur={() => setAt(null)}
    onKeyDown={(event) => { if (event.key === 'Escape') setAt(null); }}>
    {steps.map((step, index) => <i key={index} className={TONE[step]} />)}
    {at && createPortal(<span role="tooltip" className="range-width-ticks__changes" style={at}>
      {changes.map((change, index) => <span key={index} className={TONE[steps[index]]}>
        {change === null ? '—' : `${Math.abs(change).toFixed(0)}%`}</span>)}
    </span>, document.body)}
  </button>;
}
