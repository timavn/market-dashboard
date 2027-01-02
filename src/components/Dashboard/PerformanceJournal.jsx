import React, { useEffect, useMemo, useState } from 'react';
import LoadingIndicator from '../common/LoadingIndicator';

// The Performance window's Journal: Individual and Roth IRA trading read exit by exit (user-specified 2027-01-01).
// The server does the matching and the arithmetic (src/services/tradeJournal.cjs); this file lays it out.
// Figures carry no + or − sign: green is a gain, red a loss, as in the rest of the window.

const isNum = (value) => typeof value === 'number' && Number.isFinite(value);
const money = (value) => (!isNum(value) ? '—'
  : Math.abs(value).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2 }));
const pct = (value, digits = 1) => (!isNum(value) ? '—' : `${Math.abs(value).toFixed(digits)}%`);
const ratio = (value) => (!isNum(value) ? '—' : value.toFixed(2));
const days = (value) => (!isNum(value) ? '—' : value < 1 ? 'Same day' : `${value.toFixed(value < 10 ? 1 : 0)} d`);
const tone = (value) => (!isNum(value) || Math.abs(value) < 1e-9 ? '' : value > 0 ? ' is-positive' : ' is-negative');
const shortDate = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))
  ? new Date(`${value}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '—');
const monthLabel = (value) => (/^\d{4}-\d{2}$/.test(value) ? new Date(`${value}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : value);

export const JOURNAL_PERIODS = [['1M', 'Last month'], ['3M', 'Last 3 months'], ['YTD', 'This year'], ['All', 'Everything on record']];
/** The first day a period covers, as YYYY-MM-DD in New York; null for everything. */
export function periodStart(key, now = new Date()) {
  const today = now.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  if (key === 'YTD') return `${today.slice(0, 4)}-01-01`;
  const months = { '1M': 1, '3M': 3 }[key];
  if (!months) return null;
  // The same day of the earlier month, or that month's last day when it is shorter (Dec 31 less a month is Nov 30).
  const [year, month, day] = today.split('-').map(Number);
  const first = new Date(Date.UTC(year, month - 1 - months, 1, 12));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0, 12)).getUTCDate();
  first.setUTCDate(Math.min(day, last));
  return first.toISOString().slice(0, 10);
}

/** What each habit check found, in a sentence. Exported for the tests. */
export function habitRows(habits, exitCount) {
  const rows = [];
  if (isNum(habits.holdDaysWin) && isNum(habits.holdDaysLoss)) {
    const sooner = habits.holdDaysWin < habits.holdDaysLoss * 0.8;
    rows.push({ habit: 'Selling winners early', reading: `Winners held ${days(habits.holdDaysWin)}, losers ${days(habits.holdDaysLoss)}`,
      verdict: sooner ? 'Winners are sold sooner than losers' : habits.holdDaysLoss < habits.holdDaysWin * 0.8 ? 'Losers are cut sooner than winners' : 'Held about as long either way',
      flagged: sooner });
  }
  if (exitCount > 0) {
    rows.push({ habit: 'Buying back', reading: `${habits.reentries} of ${exitCount} exits re-entered within five sessions (${pct(habits.reentryRatePct, 0)})`,
      verdict: habits.reentries ? `${habits.reentriesWorse} of them at a worse price than the exit` : 'None', flagged: habits.reentries > 0 && habits.reentriesWorse / habits.reentries > 0.5 });
  }
  if (isNum(habits.exitsPerWeek)) {
    rows.push({ habit: 'Overtrading', reading: `${habits.exitsPerWeek.toFixed(1)} exits a week, ${habits.executions.toLocaleString('en-US')} executions on ${habits.tradingDays} days`,
      verdict: isNum(habits.commissionSharePct) ? `Commissions are ${pct(habits.commissionSharePct)} of gross profit and loss` : '—', flagged: habits.commissionSharePct > 10 });
  }
  return rows;
}

const Tile = ({ label, value, note, toned }) => <div className="performance-records__tile"><span>{label}</span>
  <strong className={toned === undefined ? undefined : tone(toned).trim() || undefined}>{value}</strong><small>{note}</small></div>;

function Exits({ title, rows }) {
  return <table className="performance-records__table">
    <caption>{title}</caption>
    <thead><tr><th>Security</th><th>Side</th><th>Exit</th><th>Held</th><th>Return</th><th>P&amp;L</th></tr></thead>
    <tbody>{rows.map((exit) => <tr key={`${exit.conId}-${exit.date}`}>
      <td>{exit.label}</td><td>{exit.side === 'long' ? 'Long' : 'Short'}</td><td>{shortDate(exit.date)}</td>
      <td title={exit.beforeRecord ? 'Opened before the record starts: IBKR’s cost basis and profit' : undefined}>{exit.beforeRecord ? 'Before record' : days(exit.holdDays)}</td>
      <td className={tone(exit.returnPct)}>{pct(exit.returnPct)}</td><td className={tone(exit.pnl)}>{money(exit.pnl)}</td>
    </tr>)}
      {!rows.length && <tr><td colSpan={6}>None</td></tr>}</tbody>
  </table>;
}

function Breakdown({ title, rows, label = (value) => value }) {
  return <table className="performance-records__table">
    <caption>{title}</caption>
    <thead><tr><th>{title.replace(/^By /, '').replace(/^./, (letter) => letter.toUpperCase())}</th><th>Exits</th><th>Win rate</th><th>Avg win</th><th>Avg loss</th><th>P&amp;L</th></tr></thead>
    <tbody>{rows.map((row) => <tr key={row.label}>
      <td>{label(row.label)}</td><td>{row.trades}</td><td>{pct(row.winRatePct, 0)}</td>
      <td className={tone(row.avgWin)}>{money(row.avgWin)}</td><td className={tone(row.avgLoss)}>{money(row.avgLoss)}</td><td className={tone(row.total)}>{money(row.total)}</td>
    </tr>)}</tbody>
  </table>;
}

export default function PerformanceJournal({ account, active = true }) {
  const [period, setPeriod] = useState('All');
  const [state, setState] = useState({ key: null, data: null, error: null });
  const from = useMemo(() => periodStart(period), [period]);
  const key = `${account}|${from || ''}`;
  useEffect(() => {
    if (!active) return undefined;
    let current = true;
    fetch(`/api/account-performance/${account}/journal${from ? `?from=${from}` : ''}`, { headers: { Accept: 'application/json' } })
      .then(async (response) => {
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
        if (current) setState({ key, data: body, error: null });
      })
      .catch((error) => { if (current) setState({ key, data: null, error: error.message || 'Unavailable' }); });
    return () => { current = false; };
  }, [account, from, key, active]);
  const loaded = state.key === key;
  const data = loaded ? state.data : null;
  const picker = <div className="performance-records__tabs" role="tablist" aria-label="Journal period">
    {JOURNAL_PERIODS.map(([id, title]) => <button key={id} type="button" role="tab" title={title} aria-selected={id === period}
      className={id === period ? 'is-active' : ''} onClick={() => setPeriod(id)}>{id}</button>)}
  </div>;
  const frame = (body) => <div className="performance-records__journal">{picker}{body}</div>;
  if (!loaded) return frame(<LoadingIndicator label="Loading journal" centered />);
  if (!data) return frame(<p className="performance-records__note">Unavailable · {state.error}</p>);
  if (!data.available) return frame(<p className="performance-records__note">{data.reason || 'No closed trades in this period.'}</p>);
  const { stats, habits } = data;
  return frame(<>
    <div className="performance-records__tiles">
      <Tile label="Realized P&L" value={money(stats.total)} toned={stats.total} note={`${shortDate(data.from)} to ${shortDate(data.to)}`} />
      <Tile label="Exits" value={stats.trades.toLocaleString('en-US')} note={`${stats.wins} won, ${stats.losses} lost`} />
      <Tile label="Win rate" value={pct(stats.winRatePct, 0)} note="of exits won or lost" />
      <Tile label="Avg win" value={money(stats.avgWin)} toned={stats.avgWin} note={pct(stats.avgWinPct)} />
      <Tile label="Avg loss" value={money(stats.avgLoss)} toned={stats.avgLoss} note={pct(stats.avgLossPct)} />
      <Tile label="Payoff" value={ratio(stats.payoff)} note="avg win ÷ avg loss" />
      <Tile label="Profit factor" value={ratio(stats.profitFactor)} note="gains ÷ losses" />
      <Tile label="Expectancy" value={money(stats.expectancy)} toned={stats.expectancy} note="per exit" />
      <Tile label="Commissions" value={money(stats.commissions)} note={`${habits.executions.toLocaleString('en-US')} executions`} />
    </div>
    <table className="performance-records__table performance-records__habits">
      <caption>Habits</caption>
      <thead><tr><th>Habit</th><th>Reading</th><th>What it says</th></tr></thead>
      <tbody>{habitRows(habits, data.exitCount).map((row) => <tr key={row.habit}>
        <td>{row.habit}</td><td>{row.reading}</td><td className={row.flagged ? 'is-negative' : undefined}>{row.verdict}</td>
      </tr>)}</tbody>
    </table>
    <div className="performance-records__split">
      <Exits title="Winners" rows={data.winners} />
      <Exits title="Losers" rows={data.losers} />
    </div>
    <div className="performance-records__split">
      <Breakdown title="By month" rows={data.byMonth} label={monthLabel} />
      <Breakdown title="By hold time" rows={data.byHold} />
    </div>
    <div className="performance-records__split">
      <Breakdown title="By side" rows={data.bySide} />
      <Breakdown title="By asset class" rows={data.byAssetClass} />
    </div>
    <Breakdown title="By ticker" rows={data.byTicker} />
    <p className="performance-records__note">An exit is everything closed in one security on one day, matched first in first out to what opened it.
      Profit is from the executions’ own prices and commissions, so it differs from IBKR’s realized figure, which moves wash-sale losses between trades.
      Stocks, funds and options; event contracts are not included. Executions on record from {shortDate(data.recordFrom)} through {shortDate(data.through)}.</p>
  </>);
}
