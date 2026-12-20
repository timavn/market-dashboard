// A study record of every Kalshi contract the setup board reads: what each indicator read, what Kalshi quoted and
// what the board decided, taken with the first board of the day, near each event's close and at each real fill,
// then scored when Kalshi settles. Real fills are kept beside them, joined to the snapshot taken when they filled.
// Read-only toward Kalshi: nothing here sizes or places an order.
//
// One item per event per snapshot (PredictionMarketPerformanceLedger, account `snapshot`), holding the market's
// readings once and every quoted line of the event; `flattenSnapshots` turns them into one row per strike.

const UNIVERSE = require('../constants/predictionMarketUniverse.json');
const { fee, fitLadder, invPhi, kalshiLine, volBand, SIZING } = require('./predictionSizing.cjs');

const TABLE = 'PredictionMarketPerformanceLedger';
const ACCOUNT = 'snapshot';
const LINES_KEPT = 60;
const FILL_SNAPSHOT_MAX_AGE_MS = 15 * 60_000;
const BOARD_FRESH_MS = 5 * 60_000;
// A close snapshot is taken on the first timer tick from 25 to 2 minutes before the event closes.
const CLOSE_WINDOW_MS = { from: 25 * 60_000, to: 2 * 60_000 };
const OPEN_FALLBACK_ET_MINUTES = 9 * 60 + 45;
const SETTLE_EVERY_MS = 15 * 60_000;
const PENDING_TTL_DAYS = 45;
const MAX_RANGE_DAYS = 31;
// The first day snapshots were taken.
const HISTORY_START = '2026-12-03';
const HISTORY_REREAD_MS = 10 * 60_000;

const finite = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
// DynamoDB stores no undefined values or NaN; a record is plain JSON.
const plain = (value) => JSON.parse(JSON.stringify(value));
const BULL = 'BULLISH';
const BEAR = 'BEARISH';
const direction = (word) => {
  const text = String(word || '').toUpperCase();
  return text === BULL || text === 'LONG' ? BULL : text === BEAR || text === 'SHORT' ? BEAR : null;
};
const seriesOf = (ticker) => String(ticker || '').split('-')[0];
const eventOf = (ticker) => String(ticker || '').split('-').slice(0, 2).join('-');

/** The board market a Kalshi ticker belongs to: its series, a held series or its weekly series. */
function marketIdOf(ticker) {
  const series = seriesOf(ticker);
  return UNIVERSE.markets.find((market) => [].concat(market.kalshi?.series || [], market.kalshi?.heldSeries || [],
    market.kalshi?.weekly?.series || []).includes(series))?.id || null;
}

async function inBatches(items, size, work) {
  const results = [];
  for (let index = 0; index < items.length; index += size) {
    results.push(...await Promise.all(items.slice(index, index + size).map(work)));
  }
  return results;
}

/** Morning research for one market, counted: how many findings, which way each states, and by product. */
function researchCounts(findings, reference) {
  const out = { findings: 0, bullish: 0, bearish: 0, agree: 0, oppose: 0, byProduct: {} };
  for (const finding of findings || []) {
    const stated = [];
    if (finding.kind === 'signal') stated.push(finding.trade, finding.trend);
    else if (finding.kind === 'position') {
      const side = direction(finding.side);
      stated.push(finding.inverse && side ? (side === BULL ? BEAR : BULL) : side);
    } else if (finding.kind === 'trendChange') stated.push(finding.to);
    else if (finding.kind === 'riskRange') stated.push(finding.trend);
    const product = finding.product || 'unknown';
    const tally = out.byProduct[product] || (out.byProduct[product] = { findings: 0, bullish: 0, bearish: 0 });
    out.findings += 1;
    tally.findings += 1;
    for (const word of stated.map(direction).filter(Boolean)) {
      const key = word === BULL ? 'bullish' : 'bearish';
      out[key] += 1;
      tally[key] += 1;
      if (reference) out[word === reference ? 'agree' : 'oppose'] += 1;
    }
  }
  return out;
}

/** Every reading the board holds for a market, flat, so each one can be sorted on later. */
function readingsOf(row, usd) {
  if (!row || !row.label) return null;
  const vol = row.volatility || null;
  const week = finite(vol?.w1);
  const setupDirection = row.setup?.side === 'LONG' ? BULL : row.setup?.side === 'SHORT' ? BEAR : null;
  const leg = (key) => row.structure?.[key] || null;
  return {
    price: finite(row.price?.value), priceSymbol: row.price?.symbol || null, priceAsOf: row.price?.asOf || null,
    rangePrice: finite(row.rangePrice?.value), rangePriceSymbol: row.rangePrice?.symbol || null,
    rangeLow: finite(row.range?.low), rangeHigh: finite(row.range?.high), rangeDate: row.range?.date || null,
    rangeProduct: row.range?.product || null, position: finite(row.position),
    trade: row.trade?.direction || null, tradeDate: row.trade?.date || null, tradeSource: row.trade?.source || null,
    tradeProxy: Boolean(row.trade?.proxy),
    trend: row.trend || null, trendDate: row.range?.date || null,
    tick: row.tick?.direction || null, tickDate: row.tick?.date || null,
    tradeTrendAgree: row.trade?.direction && row.trend ? row.trade.direction === row.trend : null,
    alphaBreakTrade: Boolean(row.alphaBreaks?.trade), alphaBreakTrend: Boolean(row.alphaBreaks?.trend),
    setupSide: row.setup?.side || null, setupReason: row.setup?.reason || null,
    zScore: finite(row.zScore?.value),
    change1d: finite(row.priceChange?.d1), change15d: finite(row.priceChange?.d15),
    change30d: finite(row.priceChange?.d30), change90d: finite(row.priceChange?.d90),
    structureHigh: leg('high')?.direction ?? null, structureHighRun: finite(leg('high')?.run), structureHighSteps: leg('high')?.steps || null,
    structureLow: leg('low')?.direction ?? null, structureLowRun: finite(leg('low')?.run), structureLowSteps: leg('low')?.steps || null,
    volSymbol: vol?.symbol || null, volLevel: finite(vol?.value), volBand: vol ? volBand(vol) : null,
    vol1d: finite(vol?.changePct), vol1w: week, vol15d: finite(vol?.d15), vol1m: finite(vol?.m1),
    volExpanding: week === null ? null : week > SIZING.volExpansionPct,
    usdCorr15d: finite(row.usdCorrelation?.d15), usdCorr30d: finite(row.usdCorrelation?.d30),
    usdCorr60d: finite(row.usdCorrelation?.d60), usdCorr90d: finite(row.usdCorrelation?.d90),
    usdTrend: usd?.trend || null, usdTrade: usd?.trade?.direction || null,
    volumeVs30d: finite(row.volume?.d30), volumeMove: row.volume?.signal?.move || null,
    volumeTone: row.volume?.signal?.tone || null, volumeDirection: row.volume?.signal?.direction || null,
    research: researchCounts(row.research?.findings, setupDirection || direction(row.trend)),
  };
}

/** What the board decided for this event: the setup, its size, each input's points and why nothing was sized. */
function decisionOf(row, event, duration) {
  const sizing = row?.sizing || null;
  const ticket = duration === 'weekly' ? sizing?.weekly : sizing;
  const own = ticket?.event === event ? ticket : null;
  const points = (key) => {
    const item = (sizing?.components || []).find((component) => component.key === key);
    return !item || item.missing ? null : finite(item.points);
  };
  return {
    sized: Boolean(own?.lines?.length), side: sizing?.side || null, scorePct: finite(sizing?.scorePct ?? sizing?.pct),
    pct: finite(own?.pct), spentPct: finite(own?.spentPct), wide: sizing ? Boolean(sizing.wide) : null,
    usdPoints: points('usd'), tickPoints: points('tick'), volumePoints: points('volume'), zScorePoints: points('zScore'),
    reason: own?.reason || (sizing ? (own ? null : 'Event not ticketed')
      : row?.setup?.side ? 'Market not sized' : row?.setup?.reason || (row?.setup ? 'No setup' : null)),
    cap: own?.cap?.reason || null,
  };
}

const dollars = (market, field) => finite(market?.[`${field}_dollars`]) ?? (finite(market?.[field]) === null ? null : finite(market[field]) / 100);

/** One quoted line: Kalshi's prices and depth, its distance in Kalshi's own expected moves, and any ticket stake. */
function lineOf(market, ladder, stakes) {
  const line = kalshiLine(market);
  const mid = line.yesBid !== null && line.yesAsk !== null ? (line.yesBid + line.yesAsk) / 2 : null;
  // Distance past the centre, read from the line's own odds of paying (as the sizing does), signed: + above.
  const oddsMoves = mid !== null && mid > 0 && mid < 1 ? invPhi(1 - mid) : null;
  const away = oddsMoves === null ? null : Math.abs(oddsMoves);
  const rules = SIZING.lines;
  const stake = stakes.get(line.ticker) || null;
  return {
    ticker: line.ticker, strike: line.strike, strikeType: line.strikeType,
    yesBid: line.yesBid, yesAsk: line.yesAsk, noBid: line.noBid, noAsk: line.noAsk,
    yesAskSize: line.yesAskSize, noAskSize: line.noAskSize,
    spread: line.yesBid !== null && line.yesAsk !== null ? line.yesAsk - line.yesBid : null,
    yesFee: line.yesAsk === null ? null : fee(line.yesAsk, SIZING), noFee: line.noAsk === null ? null : fee(line.noAsk, SIZING),
    volume: finite(market?.volume_fp ?? market?.volume), volume24h: finite(market?.volume_24h_fp ?? market?.volume_24h),
    openInterest: finite(market?.open_interest_fp ?? market?.open_interest), lastPrice: dollars(market, 'last_price'),
    oddsMoves, centreMoves: ladder && line.strike !== null ? (line.strike - ladder.centre) / ladder.sigma : null,
    fromCentrePct: ladder && line.strike !== null ? ((line.strike - ladder.centre) / ladder.centre) * 100 : null,
    zone: away === null ? null : away < rules.targetFrom ? 'near' : away <= rules.targetTo ? 'target' : away <= rules.maxMoves ? 'far' : 'beyond',
    ticketBuy: stake?.buy || null, ticketPct: stake ? finite(stake.pct) : null,
  };
}

/** The quoted lines kept for an event: the LINES_KEPT nearest even odds, in strike order. */
function quotedLines(markets) {
  const quoted = (markets || []).map((market) => ({ market, line: kalshiLine(market) }))
    .filter(({ line }) => line.ticker && [line.yesBid, line.yesAsk, line.noBid, line.noAsk].some((value) => value !== null));
  const odds = ({ line }) => {
    const yes = line.yesBid !== null && line.yesAsk !== null ? (line.yesBid + line.yesAsk) / 2 : line.yesAsk ?? line.yesBid
      ?? (line.noBid !== null ? 1 - line.noBid : line.noAsk !== null ? 1 - line.noAsk : 0.5);
    return Math.abs(yes - 0.5);
  };
  return quoted.sort((left, right) => odds(left) - odds(right)).slice(0, LINES_KEPT)
    .sort((left, right) => (left.line.strike ?? 0) - (right.line.strike ?? 0)).map(({ market }) => market);
}

function durationOf(row, event) {
  if (row?.events?.[0]?.eventTicker === event) return row.cadence || 'daily';
  if (row?.weeklyEvent?.eventTicker === event) return 'weekly';
  return 'other';
}

/** The snapshot item for one event. */
function snapshotItem({ board, row, event, duration, markets, kind, takenAt, recordKey, fillIds = null }) {
  const ladder = fitLadder((markets || []).map(kalshiLine));
  const ticket = duration === 'weekly' ? row?.sizing?.weekly : row?.sizing;
  const stakes = new Map(ticket?.event === event ? (ticket.lines || []).map((line) => [line.ticker, line]) : []);
  const closes = (markets || []).map((market) => market.close_time).filter(Boolean).sort()[0] || null;
  return plain({
    accountId: ACCOUNT, recordKey, kind: 'contract-snapshot', snapshot: kind, takenAt: takenAt.toISOString(),
    marketDate: board.marketDate, boardAsOf: board.asOf || null,
    market: row?.id || marketIdOf(event), label: row?.label || null, group: row?.group || null,
    event, series: seriesOf(event), duration, closes,
    hoursToClose: closes ? (Date.parse(closes) - takenAt.getTime()) / 3_600_000 : null,
    readings: readingsOf(row, board.usd), decision: decisionOf(row, event, duration),
    ladder: ladder ? { centre: ladder.centre, sigma: ladder.sigma, points: ladder.points } : null,
    lines: quotedLines(markets).map((market) => lineOf(market, ladder, stakes)),
    status: 'open', ...(fillIds ? { fillIds } : {}),
  });
}

const resultOf = (market) => {
  const result = String(market?.result || '').toLowerCase();
  return result === 'yes' || result === 'no' ? result : null;
};

/** Scores a snapshot once Kalshi has a result for every line it kept; null while any is still open. */
function settleSnapshot(item, markets, now = new Date()) {
  const byTicker = new Map((markets || []).map((market) => [market.ticker, market]));
  const results = item.lines.map((line) => resultOf(byTicker.get(line.ticker)));
  if (!item.lines.length || results.some((result) => result === null)) return null;
  const settleValue = (markets || []).map((market) => finite(market.expiration_value)).find((value) => value !== null) ?? null;
  const lines = item.lines.map((line, index) => {
    const result = results[index];
    const payout = (price, fees, won) => (price === null ? null : (won ? 1 : 0) / (price + (fees || 0)) - 1);
    return { ...line, result, returnYes: payout(line.yesAsk, line.yesFee, result === 'yes'), returnNo: payout(line.noAsk, line.noFee, result === 'no') };
  });
  const staked = lines.filter((line) => line.ticketPct > 0);
  const ticketPnlPct = staked.length
    ? staked.reduce((sum, line) => sum + line.ticketPct * ((line.ticketBuy === 'NO' ? line.returnNo : line.returnYes) ?? 0), 0) : null;
  return plain({
    status: 'settled', settledAt: now.toISOString(), settleValue,
    realizedMoves: settleValue !== null && item.ladder ? (settleValue - item.ladder.centre) / item.ladder.sigma : null,
    ticketPnlPct, lines,
  });
}

/** One real Kalshi fill. */
function fillItem(fill, snapshotKey = null) {
  const side = String(fill.side || '').toLowerCase();
  const ticker = fill.ticker || fill.market_ticker;
  return plain({
    accountId: ACCOUNT, recordKey: `fill#${fill.created_time}#${fill.fill_id}`, kind: 'contract-fill',
    fillId: fill.fill_id, orderId: fill.order_id || null, ticker, event: eventOf(ticker), series: seriesOf(ticker),
    market: marketIdOf(ticker), side: side.toUpperCase(), action: String(fill.action || '').toLowerCase(),
    contracts: finite(fill.count_fp ?? fill.count), price: dollars(fill, `${side}_price`), fee: finite(fill.fee_cost),
    taker: typeof fill.is_taker === 'boolean' ? fill.is_taker : null, filledAt: fill.created_time,
    snapshotKey, backfilled: !snapshotKey, status: 'open',
  });
}

/**
 * A fill's outcome once its line has a result: dollars made or lost on these contracts, after the fee. Every Kalshi
 * fill acquires contracts of its `side` at that side's price; a `sell` closes the other side (selling NO at 96¢ is
 * reported as sell, side YES, 4¢), and the YES/NO pair it completes is worth $1. Checked against Kalshi's settlement
 * records: every settled line matched to the cent (2026-12-03).
 */
function settleFill(item, market, now = new Date()) {
  const result = resultOf(market);
  if (!result || item.contracts === null || item.price === null) return null;
  const gross = item.contracts * ((result === item.side.toLowerCase() ? 1 : 0) - item.price);
  return { status: 'settled', settledAt: now.toISOString(), result, settleValue: finite(market.expiration_value),
    closes: market.close_time || null, pnl: gross - (item.fee || 0) };
}

/** Snapshots flattened to one row per strike, ready for a spreadsheet. */
function flattenSnapshots(items) {
  const rows = [];
  for (const item of items.filter((entry) => entry.kind === 'contract-snapshot')) {
    const { research, ...readings } = item.readings || {};
    const base = {
      snapshot: item.snapshot, takenAt: item.takenAt, marketDate: item.marketDate, market: item.market, label: item.label,
      group: item.group, event: item.event, duration: item.duration, closes: item.closes, hoursToClose: item.hoursToClose,
      status: item.status, settleValue: item.settleValue ?? null, realizedMoves: item.realizedMoves ?? null,
      ladderCentre: item.ladder?.centre ?? null, ladderSigma: item.ladder?.sigma ?? null,
      ...readings,
      researchFindings: research?.findings ?? null, researchBullish: research?.bullish ?? null, researchBearish: research?.bearish ?? null,
      researchAgree: research?.agree ?? null, researchOppose: research?.oppose ?? null,
      ...Object.fromEntries(Object.entries(item.decision || {}).map(([key, value]) => [`decision${key[0].toUpperCase()}${key.slice(1)}`, value])),
      fillIds: (item.fillIds || []).join(' ') || null,
    };
    for (const line of item.lines || []) rows.push({ ...base, ...line });
  }
  return rows;
}

function toCsv(rows) {
  if (!rows.length) return '';
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (value) => {
    if (value === null || value === undefined) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return `${columns.join(',')}\n${rows.map((row) => columns.map((column) => cell(row[column])).join(',')).join('\n')}\n`;
}

const etMinutes = (now) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map((part) => [part.type, part.value]));
  return Number(parts.hour) * 60 + Number(parts.minute);
};

function createContractSnapshots({ dynamodb, loadKalshiMarkets, loadFills, loadBoard, marketDateFor, tableName = TABLE,
  clock = () => new Date() }) {
  const recorded = new Set();
  const seenFills = new Set();
  const closeByEvent = new Map();
  let latest = null;
  let lastFillAt;
  let settledAt = 0;
  let running = null;

  const put = (item, unique = true) => dynamodb.put({ TableName: tableName, Item: item,
    ...(unique ? { ConditionExpression: 'attribute_not_exists(recordKey)' } : {}) }).promise()
    .then(() => true, (error) => { if (error?.code === 'ConditionalCheckFailedException') return false; throw error; });

  async function queryRange(from, to) {
    const items = [];
    let start;
    do {
      const page = await dynamodb.query({ TableName: tableName, KeyConditionExpression: 'accountId = :account AND recordKey BETWEEN :from AND :to',
        ExpressionAttributeValues: { ':account': ACCOUNT, ':from': from, ':to': to }, ExclusiveStartKey: start }).promise();
      items.push(...(page.Items || []));
      start = page.LastEvaluatedKey;
    } while (start);
    return items;
  }

  // A pending marker per record, keyed by its close, so settling reads only what has closed. Kalshi's TTL removes it.
  const pending = (closes, target, event) => put({ accountId: ACCOUNT, recordKey: `pending#${closes}#${target}`, kind: 'pending',
    target, event, ttl: Math.floor(Date.parse(closes) / 1000) + PENDING_TTL_DAYS * 86_400 }, false);

  async function marketsFor(board, events) {
    const known = board?.kalshiMarkets instanceof Map ? board.kalshiMarkets : new Map();
    const found = new Map();
    const missing = [];
    for (const event of new Set(events)) {
      if (Array.isArray(known.get(event))) found.set(event, known.get(event));
      else missing.push(event);
    }
    await inBatches(missing, 3, async (event) => {
      const markets = await Promise.resolve().then(() => loadKalshiMarkets(event)).catch(() => null);
      if (Array.isArray(markets)) found.set(event, markets);
    });
    return found;
  }

  /** Every event on the board: each market's selected event and its weekly event. */
  const boardTargets = (board) => (board?.rows || []).flatMap((row) => [row.events?.[0]?.eventTicker, row.weeklyEvent?.eventTicker]
    .filter(Boolean).map((event) => ({ row, event, duration: durationOf(row, event) })));

  async function recordTargets(board, targets, { kind, now, fillIdsByEvent = null }) {
    const keyOf = (target) => (kind === 'fill' ? `snap#${board.marketDate}#fill#${target.event}#${now.toISOString()}`
      : `snap#${board.marketDate}#${kind}#${target.event}`);
    const due = targets.filter((target) => !recorded.has(keyOf(target)));
    const keys = new Map();
    if (!due.length) return { written: 0, keys };
    const markets = await marketsFor(board, due.map((target) => target.event));
    let written = 0;
    await inBatches(due, 5, async (target) => {
      const list = markets.get(target.event);
      if (!list?.length) return;
      const recordKey = keyOf(target);
      const item = snapshotItem({ board, ...target, markets: list, kind, takenAt: now, recordKey,
        fillIds: fillIdsByEvent?.get(target.event) || null });
      if (item.closes) closeByEvent.set(target.event, item.closes);
      if (await put(item)) {
        written += 1;
        if (item.closes) await pending(item.closes, recordKey, target.event);
      }
      recorded.add(recordKey);
      keys.set(target.event, recordKey);
    });
    return { written, keys };
  }

  /** The day's opening snapshot of every event on a live board; later boards that day leave it as it was. */
  async function recordBoard(board, { now = clock() } = {}) {
    if (!board?.rows || !board.marketDate) return 0;
    // The first snapshot of the day is the one kept. A board that could not read the account's positions sized
    // nothing, so it is left for the next board to open the day.
    if (board.sourceStatus?.kalshiPositions === 'failed') return 0;
    latest = { at: now.getTime(), board };
    return (await recordTargets(board, boardTargets(board), { kind: 'open', now })).written;
  }

  async function freshBoard(now) {
    if (latest && now.getTime() - latest.at <= BOARD_FRESH_MS) return latest.board;
    const board = await loadBoard({ now });
    latest = { at: now.getTime(), board };
    return board;
  }

  /** New fills: each is stored; one still recent gets a snapshot of its event taken now. */
  async function pollFills(now) {
    if (lastFillAt === undefined) {
      const page = await dynamodb.query({ TableName: tableName, KeyConditionExpression: 'accountId = :account AND begins_with(recordKey, :prefix)',
        ExpressionAttributeValues: { ':account': ACCOUNT, ':prefix': 'fill#' }, ScanIndexForward: false, Limit: 1 }).promise();
      lastFillAt = page.Items?.[0]?.filledAt || null;
    }
    // With nothing stored yet the whole of Kalshi's fill history is read once: that is the backfill.
    const floor = lastFillAt ? Math.floor(Date.parse(lastFillAt) / 1000) - 60 : null;
    const fills = (await loadFills(floor)) || [];
    const fresh = fills.filter((fill) => fill?.fill_id && fill.created_time && !seenFills.has(fill.fill_id));
    if (!fresh.length) return 0;
    const recent = fresh.filter((fill) => now.getTime() - Date.parse(fill.created_time) <= FILL_SNAPSHOT_MAX_AGE_MS);
    let snapshotKeys = new Map();
    if (recent.length) {
      const board = await freshBoard(now).catch(() => null);
      if (board?.marketDate) {
        const fillIdsByEvent = new Map();
        for (const fill of recent) {
          const event = eventOf(fill.ticker || fill.market_ticker);
          fillIdsByEvent.set(event, [...(fillIdsByEvent.get(event) || []), fill.fill_id]);
        }
        const targets = [...fillIdsByEvent.keys()].map((event) => {
          const row = board.rows.find((item) => item.id === marketIdOf(event)) || null;
          return { row, event, duration: durationOf(row, event) };
        });
        snapshotKeys = (await recordTargets(board, targets, { kind: 'fill', now, fillIdsByEvent })).keys;
      }
    }
    const events = [...new Set(fresh.map((fill) => eventOf(fill.ticker || fill.market_ticker)))];
    const markets = new Map();
    await inBatches(events, 3, async (event) => {
      const list = await Promise.resolve().then(() => loadKalshiMarkets(event)).catch(() => null);
      for (const market of Array.isArray(list) ? list : []) markets.set(market.ticker, market);
    });
    await inBatches(fresh, 5, async (fill) => {
      const recentFill = recent.includes(fill);
      const item = fillItem(fill, recentFill ? snapshotKeys.get(eventOf(fill.ticker || fill.market_ticker)) || null : null);
      const market = markets.get(item.ticker);
      const settled = market ? settleFill(item, market, now) : null;
      const record = { ...item, closes: market?.close_time || null, ...(settled || {}) };
      if (await put(record) && !settled && record.closes) await pending(record.closes, record.recordKey, item.event);
      seenFills.add(fill.fill_id);
    });
    lastFillAt = fresh.map((fill) => fill.created_time).concat(lastFillAt || []).sort().at(-1);
    return fresh.length;
  }

  /** Scores every snapshot and fill whose event has closed and Kalshi has settled. */
  async function settle({ now = clock(), force = false } = {}) {
    if (!force && now.getTime() - settledAt < SETTLE_EVERY_MS) return 0;
    settledAt = now.getTime();
    const markers = (await queryRange('pending#', `pending#${now.toISOString()}`))
      .filter((marker) => !marker.done && !(marker.ttl && marker.ttl * 1000 < now.getTime()));
    const done = (marker) => dynamodb.update({ TableName: tableName, Key: { accountId: ACCOUNT, recordKey: marker.recordKey },
      UpdateExpression: 'SET done = :done, #ttl = :ttl', ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':done': true, ':ttl': Math.floor(now.getTime() / 1000) } }).promise();
    let count = 0;
    const byEvent = new Map();
    for (const marker of markers) byEvent.set(marker.event, [...(byEvent.get(marker.event) || []), marker]);
    await inBatches([...byEvent], 3, async ([event, list]) => {
      const markets = await Promise.resolve().then(() => loadKalshiMarkets(event)).catch(() => null);
      if (!Array.isArray(markets)) return;
      for (const marker of list) {
        const target = (await dynamodb.get({ TableName: tableName, Key: { accountId: ACCOUNT, recordKey: marker.target } }).promise()).Item;
        if (!target || target.status !== 'open') { await done(marker); continue; }
        const outcome = target.kind === 'contract-fill'
          ? settleFill(target, markets.find((market) => market.ticker === target.ticker), now)
          : settleSnapshot(target, markets, now);
        if (!outcome) continue;
        const names = Object.fromEntries(Object.keys(outcome).map((key) => [`#${key}`, key]));
        await dynamodb.update({ TableName: tableName, Key: { accountId: ACCOUNT, recordKey: marker.target },
          UpdateExpression: `SET ${Object.keys(outcome).map((key) => `#${key} = :${key}`).join(', ')}`,
          ConditionExpression: '#status = :open', ExpressionAttributeNames: names,
          ExpressionAttributeValues: { ...Object.fromEntries(Object.entries(plain(outcome)).map(([key, value]) => [`:${key}`, value])), ':open': 'open' } })
          .promise().catch((error) => { if (error?.code !== 'ConditionalCheckFailedException') throw error; });
        await done(marker);
        count += 1;
      }
    });
    return count;
  }

  /** One timer tick: fills, the opening snapshot if no board was read today, close snapshots, then settlement. */
  async function tickOnce(now) {
    await pollFills(now).catch((error) => console.error('[prediction-snapshots] fills', error.message));
    if ((!latest || latest.board.marketDate !== marketDateFor(now)) && etMinutes(now) >= OPEN_FALLBACK_ET_MINUTES) {
      await freshBoard(now).then((board) => recordBoard(board, { now }))
        .catch((error) => console.error('[prediction-snapshots] open', error.message));
    }
    const closing = [...closeByEvent].filter(([, closes]) => {
      const left = Date.parse(closes) - now.getTime();
      return left <= CLOSE_WINDOW_MS.from && left >= CLOSE_WINDOW_MS.to;
    }).map(([event]) => event);
    if (closing.length) {
      await Promise.resolve().then(async () => {
        const board = await freshBoard(now);
        const targets = boardTargets(board).filter((target) => closing.includes(target.event));
        await recordTargets(board, targets, { kind: 'close', now });
      }).catch((error) => console.error('[prediction-snapshots] close', error.message));
    }
    for (const [event, closes] of closeByEvent) if (Date.parse(closes) < now.getTime()) closeByEvent.delete(event);
    await settle({ now }).catch((error) => console.error('[prediction-snapshots] settle', error.message));
  }

  function tick({ now = clock() } = {}) {
    if (!running) running = tickOnce(now).finally(() => { running = null; });
    return running;
  }

  /** Stored snapshots (one row per strike) or fills between two market dates, at most MAX_RANGE_DAYS apart. */
  async function list({ from, to, type = 'snapshots' }) {
    const valid = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
    if (!valid(from) || !valid(to) || from > to) throw Object.assign(new Error('from and to must be dates, from first'), { statusCode: 400 });
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_RANGE_DAYS) {
      throw Object.assign(new Error(`at most ${MAX_RANGE_DAYS} days at a time`), { statusCode: 400 });
    }
    if (type === 'fills') return (await queryRange(`fill#${from}`, `fill#${to}T~`)).map(({ accountId, recordKey, kind, ...fill }) => fill);
    return flattenSnapshots(await queryRange(`snap#${from}`, `snap#${to}#~`));
  }

  // Whole-history reads for the Performance and Research windows. A day whose snapshots have all settled never
  // changes again, so it is read once; open days and the fills are read again at most every HISTORY_REREAD_MS.
  const days = new Map();
  let fillCache = null;
  const compact = ({ accountId, lines, ...item }) => ({ ...item,
    lines: (lines || []).filter((line) => line.ticketPct > 0) });
  const reread = (item) => (item.status === 'settled' ? item
    : dynamodb.get({ TableName: tableName, Key: { accountId: ACCOUNT, recordKey: item.recordKey } }).promise()
      .then((result) => (result.Item ? compact(result.Item) : item)));

  async function allFills({ now = clock() } = {}) {
    if (!fillCache || now.getTime() - fillCache.at > HISTORY_REREAD_MS) {
      const items = await queryRange('fill#', 'fill#~');
      fillCache = { at: now.getTime(), items: items.map(({ accountId, recordKey, ...fill }) => fill) };
    }
    return fillCache.items;
  }

  async function allSnapshots({ now = clock() } = {}) {
    const today = marketDateFor(now);
    const dates = [];
    for (let day = HISTORY_START; day <= today; day = new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
      dates.push(day);
    }
    await Promise.all(dates.map(async (day) => {
      const cached = days.get(day);
      if (cached && (cached.final || now.getTime() - cached.at < HISTORY_REREAD_MS)) return;
      // A day read after it ended gains no snapshots; only its open ones can change.
      const items = cached?.closed ? await Promise.all(cached.items.map(reread))
        : (await queryRange(`snap#${day}#`, `snap#${day}#~`)).map(compact);
      days.set(day, { at: now.getTime(), items, closed: day < today, final: day < today && items.every((item) => item.status === 'settled') });
    }));
    return dates.flatMap((day) => days.get(day)?.items || []);
  }

  return { recordBoard, tick, settle, list, pollFills, allFills, allSnapshots };
}

module.exports = { createContractSnapshots, decisionOf, fillItem, flattenSnapshots, lineOf, marketIdOf, quotedLines, readingsOf,
  researchCounts, settleFill, settleSnapshot, snapshotItem, toCsv };
