const test = require('node:test');
const assert = require('node:assert/strict');
const { foldStanceEvents, scanHoldings, stancesFromEvent, loadStanceLedger } = require('./stanceBook.cjs');
const { evaluateResearchAttention } = require('./attentionResearch.cjs');

const NOW = new Date('2026-10-27T14:45:00Z');
const feed = id => `https://app.hedgeye.com/feed_items/${id}`;
// Rows as the research ledger stores them (ResearchEntityEventsV1).
function ledger(entityId, productKey, eventType, fieldPath, excerpt, marketDate, extra = {}) {
  return { entityId, entityType: 'ticker', productKey, eventType, fieldPath, excerpt, marketDate, publishedAt: `${marketDate}T00:00:00+00:00`,
    qualityStatus: 'validated', matchType: 'structured_membership', sourceUrl: feed(`${productKey}-${marketDate}`), sourceMessageId: `msg-${productKey}-${marketDate}`, ...extra };
}
const listed = (ticker, side, marketDate, entryDate, index = 0) => ledger(ticker, 'signal-strength', side === 'short' ? 'signal_strength_short_membership' : 'signal_strength_membership',
  side === 'short' ? `data.shorts.stocks[${index}]` : `data.stocks[${index}]`, JSON.stringify({ ticker, side, entryDate, bestIdeaRank: 'Bench' }), marketDate);
const alert = (ticker, action, headline, marketDate) => ledger(ticker, 'real-time-alert', 'position_change', 'data.alert',
  JSON.stringify({ action, headline, ticker, name: ticker, analyst: 'KM' }), marketDate);

// The research that sat against the book on 2026-10-27 before any red Alert.
const OCTOBER = [
  listed('BRBR', 'short', '2026-10-21', '2026-07-14', 3), listed('GIII', 'short', '2026-10-21', '2026-08-04', 4), listed('LCID', 'short', '2026-10-21', '2026-05-02', 5),
  ledger('BRBR', 'signal-strength', 'signal_strength_short_removed', 'data.shorts.removed[0]', 'BRBR', '2026-10-22'),
  listed('GIII', 'short', '2026-10-22', '2026-08-04', 27), listed('LCID', 'short', '2026-10-22', '2026-05-02', 5),
  ledger('GIII', 'signal-strength', 'signal_strength_short_removed', 'data.shorts.removed[1]', 'GIII', '2026-10-23'),
  listed('LCID', 'short', '2026-10-23', '2026-05-02', 5),
  ledger('EFX', 'signal-strength', 'signal_strength_added', 'data.added[0]', 'EFX', '2026-10-26'),
  listed('EFX', 'long', '2026-10-26', '2026-10-26', 0), listed('LCID', 'short', '2026-10-26', '2026-05-02', 5),
  alert('MPC', 'SELL-SOME', 'Real-Time Alert: Sell-SOME Signal (Jonesy 100%): MPC -KM', '2026-10-26'),
  ledger('MPC', 'real-time-alert', 'position_change', 'article.headline', 'SELL SIGNAL MPC', '2026-10-26'),
  ledger('LCID', 'real-time-alert', 'position_change', 'data.alert.headline', 'BUY SIGNAL - COVERING SHORT LCID', '2026-10-26'),
  // The web headline drops SOME; the alert body keeps it ("Cover-SOME (booking SOME = process)").
  ledger('KM', 'real-time-alert', 'position_change', 'article.bodyText', '…10/26/2026 10:38 AM EDT BUY SIGNAL - COVERING SHORT LCID $3.44 We\'ll book-SOME on red on this one too, …', '2026-10-26'),
  // Field fragments index the wrong "ticker"; none of them is a stance.
  ledger('COVERING', 'real-time-alert', 'position_change', 'data.alert.headline', 'BUY SIGNAL - COVERING SHORT LCID', '2026-10-26'),
  ledger('SOME', 'real-time-alert', 'position_change', 'data.alert.signalPhrase', 'Sell-SOME', '2026-10-26'),
  ledger('KM', 'real-time-alert', 'position_change', 'data.alert.headline', 'Real-Time Alert: Sell-SOME Signal (Jonesy 100%): MPC -KM', '2026-10-26'),
];
const BOOK = [{ symbol: 'EFX', quantity: -13.75 }, { symbol: 'GIII', quantity: -147.0313 }, { symbol: 'BRBR', quantity: -350 },
  { symbol: 'LCID', quantity: -650 }, { symbol: 'MPC', quantity: 7.5 }, { symbol: 'OKTA', quantity: 20 }];
function verified(positions, stanceBook) {
  return { marketDate: '2026-10-27', events: [], stanceBook, research: { scanComplete: true, bySymbol: {} }, documents: { products: [] },
    holdings: { liveVerified: true, complete: true, researchComplete: true, asOf: new Date(NOW.getTime() - 5000).toISOString(), positions, currentHoldings: [], ruleHoldings: [] } };
}

test('the first verified read after Gateway connects raises every standing contradiction at once', () => {
  // The journal has long since dropped the Oct 22–26 events; only the book remembers them.
  const { book } = foldStanceEvents(undefined, OCTOBER, NOW);
  const findings = evaluateResearchAttention(verified(BOOK, book), NOW).findings.filter(item => item.severity === 'action-required');
  const stance = symbol => findings.find(item => item.symbol === symbol).presentation.stance;
  const call = (product, action, date, bias) => ({ product, action, date, bias });
  assert.deepEqual(Object.fromEntries(findings.map(item => [item.symbol, item.action])), { EFX: 'exit', MPC: 'trim', LCID: 'trim' });
  assert.deepEqual(stance('EFX').calls, [call('Signal Strength', 'LONG', '2026-10-26', 'BULLISH')]);
  // The retired Signal Strength Shorts list raises nothing: its removals are no alert and its listings no coverage.
  const all = evaluateResearchAttention(verified(BOOK, book), NOW).findings;
  assert.deepEqual(all.filter(item => ['GIII', 'BRBR'].includes(item.symbol)), []);
  // A Cover-SOME on a short still held is an alert (user-specified 2026-12-28), named as published.
  assert.deepEqual(stance('LCID').calls, [call('Real-Time Alert', 'COVER SOME', '2026-10-26', 'NEUTRAL')]);
  assert.deepEqual(stance('LCID').order, { verb: 'BUY', quantity: null, note: 'some · stays short' });
  assert.deepEqual(stance('MPC').calls, [call('Real-Time Alert', 'SELL SOME', '2026-10-26', 'BULLISH')]);
  assert.deepEqual(stance('EFX').order, { verb: 'BUY', quantity: 13.75, note: 'to close short' });
  assert.deepEqual(stance('EFX').target, { side: null, quantity: 0, weightPct: 0 });
  // No sizing band was captured for MPC, so the trim names no size and keeps the side.
  assert.deepEqual([stance('MPC').target, stance('MPC').order], [{ side: 'LONG', quantity: null, weightPct: null }, { verb: 'SELL', quantity: null, note: 'some · stays long' }]);
});

test('a sizing review on the same holding never hides its contradiction', () => {
  const { book } = foldStanceEvents(undefined, OCTOBER, NOW);
  const ctx = verified([{ symbol: 'EFX', quantity: -350 }], book);
  ctx.holdings.currentHoldings.push({ holding: 'EFX', quantity: -350, currentHolding: { weightPct: 40, source: 'ibkr', basis: 'absolute_market_value_over_net_liquidation', asOf: ctx.holdings.asOf } });
  ctx.holdings.ruleHoldings.push({ holding: 'EFX', quantity: -350, heldSide: 'SHORT', trade: 'BEARISH', trend: 'BEARISH', weightPct: 40,
    signalContext: { trade: { status: 'published' }, trend: { status: 'published' } },
    // ATR 3.70 on 185 sets MAX 6.25%; a 40% weight is a sizing review.
    sizingInputs: { atr14: { value: 3.7, observations: 14, status: 'available', source: 'Yahoo Finance chart API', asOf: '2026-10-26' },
      referencePrice: { value: 185, observations: 1, status: 'available', source: 'Yahoo Finance chart API', asOf: '2026-10-26' } },
    sources: { trade: { publishedAt: '2026-10-27T12:00:00Z', citation: { id: 'cite_trade', sourceUri: feed('rr') } }, trend: { publishedAt: '2026-10-27T12:00:00Z', citation: { id: 'cite_trend', sourceUri: feed('rr') } } } });
  const findings = evaluateResearchAttention(ctx, NOW).findings.filter(item => item.symbol === 'EFX');
  assert.equal(findings.length, 2);
  assert.deepEqual(findings.map(item => [item.rule?.rule ?? 'stance', item.severity ?? null]).sort(), [['ABOVE_MAX', null], ['stance', 'action-required']]);
});

test('folding is idempotent and order-independent', () => {
  const once = foldStanceEvents(undefined, OCTOBER, NOW).book;
  assert.equal(foldStanceEvents(once, OCTOBER, NOW).changed, false);
  const reversed = foldStanceEvents(undefined, [...OCTOBER].reverse(), NOW).book;
  assert.deepEqual(reversed.tickers, once.tickers);
  assert.deepEqual(reversed.history, once.history);
});

test('an alert shows the last three calls on its security, newest first, as the book builds them', () => {
  const at = NOW;
  const etfPro = (action, date) => ledger('DRAM', 'etf-pro', 'position_change', 'data.changes[0]', action, date, { sourceMessageId: `msg-etf-${date}` });
  const rta = (action, headline, date) => ledger('DRAM', 'real-time-alert', 'position_change', 'data.alert', JSON.stringify({ action, headline, ticker: 'DRAM' }), date,
    { sourceMessageId: `1a187f5de689${date.slice(5).replace('-', '')}`, publishedAt: `${date}T13:00:00Z` });
  // A book from before history began fills it from the events it folds next.
  const { history, ...older } = foldStanceEvents(undefined, [], at).book;
  assert.deepEqual(history, {});
  const events = [rta('SHORT', 'Real-Time Alert: Short Signal (Q4): DRAM -KM', '2026-10-02'), etfPro('ADD SHORT', '2026-10-21'),
    rta('COVER-SOME', 'Real-Time Alert: Cover-SOME Signal (Q4): DRAM -KM', '2026-10-26'), rta('SHORT', 'Real-Time Alert: Short Signal (Q4): DRAM -KM', '2026-09-15')];
  const { book } = foldStanceEvents(older, events, at);
  assert.deepEqual(book.history.DRAM.map(item => [item.slot, item.action || item.label, item.date]), [['real-time-alert', 'COVER-SOME', '2026-10-26'],
    ['etf-pro:short', 'Added Short', '2026-10-21'], ['real-time-alert', 'SHORT', '2026-10-02'], ['real-time-alert', 'SHORT', '2026-09-15']]);
  // The slot keeps only the latest alert; the alert card shows the three newest calls.
  assert.equal(book.tickers.DRAM['real-time-alert'].date, '2026-10-26');
  const findings = evaluateResearchAttention({ ...verified([{ symbol: 'DRAM', quantity: -40 }], book), marketDate: '2026-10-26' }, at).findings;
  assert.deepEqual(findings.find(item => item.symbol === 'DRAM').presentation.stance.calls, [
    { product: 'Real-Time Alert', action: 'COVER SOME', date: '2026-10-26', bias: 'NEUTRAL' },
    { product: 'ETF Pro', action: 'SHORT', date: '2026-10-21', bias: 'BEARISH' },
    { product: 'Real-Time Alert', action: 'SHORT', date: '2026-10-02', bias: 'BEARISH' }]);
  assert.equal(foldStanceEvents(book, events, at).changed, false);
  // Its Source names the stored email, so the popover can show the original around DRAM.
  const [link] = findings.find(item => item.symbol === 'DRAM').presentation.sourceLinks;
  assert.deepEqual([link.citation.sourceMessageId, link.citation.clipTicker], ['1a187f5de6891026', 'DRAM']);
});

test('a restated alert keeps its explicit SOME; field fragments never become tickers', () => {
  const { book } = foldStanceEvents(undefined, OCTOBER, NOW);
  assert.equal(book.tickers.MPC['real-time-alert'].action, 'SELL-SOME');
  for (const fragment of ['COVERING', 'SOME', 'KM']) assert.equal(book.tickers[fragment], undefined);
});

test('a later re-add supersedes a removal, and later support from another product supersedes an older call', () => {
  const readd = [...OCTOBER, listed('GIII', 'short', '2026-10-27', '2026-10-27', 0)];
  const now = new Date('2026-10-27T20:00:00Z');
  const rows = scanHoldings(foldStanceEvents(undefined, readd, now).book, [{ symbol: 'GIII', quantity: -10 }]);
  assert.deepEqual(rows[0].opposing, []);
  // MPC: an ETF Pro Long add after the Sell-SOME supports the Long again.
  const supported = [...OCTOBER, ledger('MPC', 'etf-pro', 'position_change', 'data.changes[0]', 'ADD LONG', '2026-10-27')];
  assert.deepEqual(scanHoldings(foldStanceEvents(undefined, supported, now).book, [{ symbol: 'MPC', quantity: 7.5 }])[0].opposing, []);
});

test('a listing that drops off the latest roster without a removal is no longer a stance', () => {
  // LCID is missing from the Oct 27 Shorts edition, which lists other names.
  const events = [...OCTOBER, listed('ZZZ', 'short', '2026-10-27', '2026-09-01', 0)];
  const [row] = scanHoldings(foldStanceEvents(undefined, events, new Date('2026-10-27T20:00:00Z')).book, [{ symbol: 'LCID', quantity: -650 }]);
  assert.deepEqual(row.supporting, []);
  assert.deepEqual(row.opposing.map(item => item.slot), ['real-time-alert']);
});

test('ETF Pro changes are typed by side; a held Long is not touched by a Short-book removal', () => {
  const events = [ledger('IBIT', 'etf-pro', 'position_change', 'data.changes[2]', 'REMOVE LONG', '2026-10-27'),
    ledger('GDX', 'etf-pro', 'position_change', 'data.changes[0]', 'ADD SHORT', '2026-10-27'),
    ledger('XLU', 'etf-pro', 'position_change', 'data.changes[1]', 'REMOVE SHORT', '2026-10-27'),
    // Roster echoes of the same change carry no action.
    ledger('IBIT', 'etf-pro', 'position_change', 'data.removedLongs[0]', 'IBIT', '2026-10-27')];
  const rows = scanHoldings(foldStanceEvents(undefined, events, NOW).book, [{ symbol: 'IBIT', quantity: 5 }, { symbol: 'GDX', quantity: 5 }, { symbol: 'XLU', quantity: 5 }]);
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.symbol, row.opposing.map(item => item.stance)])), { IBIT: ['EXIT_LONG'], GDX: ['SHORT'], XLU: [] });
});

test('acting on a partial call clears it; a new call raises it again', () => {
  const { book } = foldStanceEvents(undefined, OCTOBER, NOW);
  const [first] = evaluateResearchAttention(verified([{ symbol: 'MPC', quantity: 7.5 }], book), NOW).findings;
  assert.deepEqual(first.stanceBaseline, { date: '2026-10-26', quantity: 7.5 });
  const trimmed = verified([{ symbol: 'MPC', quantity: 4 }], book);
  trimmed.previousAttention = [{ ...first, state: 'open' }];
  assert.deepEqual(evaluateResearchAttention(trimmed, NOW).findings.filter(item => item.symbol === 'MPC'), []);
  const next = new Date('2026-10-28T15:00:00Z');
  const later = foldStanceEvents(book, [alert('MPC', 'SELL-SOME', 'Real-Time Alert: Sell-SOME Signal (again): MPC -KM', '2026-10-28')], next).book;
  const again = verified([{ symbol: 'MPC', quantity: 4 }], later);
  again.holdings.asOf = new Date(next.getTime() - 5000).toISOString();
  again.previousAttention = trimmed.previousAttention;
  assert.equal(evaluateResearchAttention(again, next).findings.find(item => item.symbol === 'MPC').action, 'trim');
});

test('a partial call acted on stays cleared on later scans; the short left after a Cover-SOME is Untracked', () => {
  const { book } = foldStanceEvents(undefined, OCTOBER, NOW);
  const scan = (symbol, quantity, previous) => evaluateResearchAttention({ ...verified([{ symbol, quantity }], book), previousAttention: previous }, NOW).findings.filter(item => item.symbol === symbol);
  // The scan after the trim resolves the card; the one after that sees it resolved and must not raise it again.
  const [sell] = scan('MPC', 7.5);
  for (const state of ['open', 'resolved']) assert.deepEqual(scan('MPC', 4, [{ ...sell, state }]), []);
  const [cover] = scan('LCID', -650);
  assert.deepEqual([cover.action, cover.severity], ['trim', 'action-required']);
  for (const state of ['open', 'resolved']) {
    const [left] = scan('LCID', -400, [{ ...cover, state }]);
    assert.deepEqual([left.action, left.severity], ['untracked', undefined]);
    assert.equal(left.presentation.rows.find(row => row.label === 'Action').text, 'Real-Time Alert Cover some Oct 26 → no product view; watch closer.');
  }
});

test('a short partly covered before its card was first raised is Untracked, not red', () => {
  const { book } = foldStanceEvents(undefined, OCTOBER, NOW);
  const scan = shortCovers => evaluateResearchAttention({ ...verified([{ symbol: 'LCID', quantity: -400 }], book), shortCovers }, NOW).findings[0];
  assert.equal(scan([{ symbol: 'LCID', date: '2026-10-27', at: '2026-10-27T14:00:00.000Z' }]).action, 'untracked');
  assert.equal(scan([{ symbol: 'LCID', date: '2026-10-20', at: '2026-10-20T14:00:00.000Z' }]).severity, 'action-required');
  assert.equal(scan(null).severity, 'action-required');
});

test('a partial call expires after a week, an alert after a month and a removal after a quarter', () => {
  const old = [alert('MPC', 'SELL', 'Real-Time Alert: Sell Signal (x): MPC -KM', '2026-09-20'),
    alert('VLO', 'SELL-SOME', 'Real-Time Alert: Sell-SOME Signal (x): VLO -KM', '2026-10-19'),
    ledger('GIII', 'signal-strength', 'signal_strength_removed', 'data.removed[0]', 'GIII', '2026-07-20')];
  assert.deepEqual(foldStanceEvents(undefined, old, NOW).book.tickers, {});
  const recent = [alert('MPC', 'SELL', 'Real-Time Alert: Sell Signal (x): MPC -KM', '2026-09-28'), alert('VLO', 'SELL-SOME', 'Real-Time Alert: Sell-SOME Signal (x): VLO -KM', '2026-10-21')];
  assert.deepEqual(Object.keys(foldStanceEvents(undefined, recent, NOW).book.tickers).sort(), ['MPC', 'VLO']);
});

test('untrusted, future and unrelated-product rows are not stances', () => {
  const base = ledger('EFX', 'signal-strength', 'signal_strength_added', 'data.added[0]', 'EFX', '2026-10-26');
  for (const event of [{ ...base, mock: true }, { ...base, qualityStatus: 'pending' }, { ...base, publishedAt: '2026-10-28T00:00:00Z' },
    { ...base, productKey: 'the-call' }, { ...base, excerpt: 'EFX was discussed', fieldPath: 'article.bodyText' }]) {
    assert.deepEqual(stancesFromEvent(event, NOW), []);
  }
});

test('the ledger history reads only the stance products, one projected query per date', async () => {
  const calls = [];
  const dynamodb = { query: params => ({ promise: async () => { calls.push(params); return { Items: [{ entityId: 'EFX' }] }; } }) };
  const history = await loadStanceLedger(dynamodb, { days: 3, now: NOW });
  assert.deepEqual([history.from, history.through, history.events.length], ['2026-10-25', '2026-10-27', 3]);
  assert.deepEqual(calls.map(call => call.ExpressionAttributeValues[':date']).sort(), ['2026-10-25', '2026-10-26', '2026-10-27']);
  assert.deepEqual(Object.entries(calls[0].ExpressionAttributeValues).filter(([key]) => key.startsWith(':p')).map(([, value]) => value), ['signal-strength', 'etf-pro', 'real-time-alert', 'manual-text-entry']);
  assert.match(calls[0].KeyConditionExpression, /^#f\d+ = :date$/);
  assert.equal(calls[0].ExpressionAttributeNames[calls[0].KeyConditionExpression.split(' ')[0]], 'marketDate');
});

test('a trim targets the security’s own MIN and never crosses to the other side', () => {
  const { book } = foldStanceEvents(undefined, OCTOBER, NOW);
  const ctx = verified([{ symbol: 'MPC', quantity: 7.5 }], book);
  const asOf = ctx.holdings.asOf;
  ctx.holdings.currentHoldings.push({ holding: 'MPC', quantity: 7.5, currentHolding: { weightPct: 4.25, source: 'ibkr', basis: 'absolute_market_value_over_net_liquidation', asOf } });
  const metric = value => ({ value, observations: 14, status: 'available', source: 'Yahoo Finance chart API', asOf: '2026-10-26' });
  // ATR 3.70 on 185 sets MIN 3.25% (see the sizing tests): 7.5 at 4.25% trims to 5.74.
  ctx.holdings.ruleHoldings.push({ holding: 'MPC', quantity: 7.5, heldSide: 'LONG', trade: 'BULLISH', trend: 'BULLISH', weightPct: 4.25,
    signalContext: { trade: { status: 'published' }, trend: { status: 'published' } },
    sources: { trade: { publishedAt: '2026-10-27T12:00:00Z', citation: { id: 'cite_trade', sourceUri: feed('rr') } }, trend: { publishedAt: '2026-10-27T12:00:00Z', citation: { id: 'cite_trend', sourceUri: feed('rr') } } },
    sizingInputs: { atr14: metric(3.7), referencePrice: metric(185) } });
  const stance = evaluateResearchAttention(ctx, NOW).findings.find(item => item.presentation.stance).presentation.stance;
  assert.equal(stance.verdict, 'trim');
  assert.deepEqual(stance.current, { side: 'LONG', quantity: 7.5, weightPct: 4.25 });
  assert.deepEqual(stance.target, { side: 'LONG', quantity: 5.74, weightPct: 3.25 });
  assert.deepEqual(stance.order, { verb: 'SELL', quantity: 1.76, upTo: true, note: 'stays long' });
});

test('a full cover or sell leaves the product with no view; a Cover-SOME closes the short too, as on the RTA board', () => {
  const full = [ledger('XYZ', 'real-time-alert', 'position_change', 'data.alert.headline', 'BUY SIGNAL - COVERING SHORT XYZ', '2026-10-26')];
  const [row] = scanHoldings(foldStanceEvents(undefined, full, NOW).book, [{ symbol: 'XYZ', quantity: -10 }]);
  assert.deepEqual(row.opposing.map(item => [item.stance, item.action]), [['EXIT_SHORT', 'COVER']]);
  const ctx = verified([{ symbol: 'XYZ', quantity: -10 }], foldStanceEvents(undefined, full, NOW).book);
  const [card] = evaluateResearchAttention(ctx, NOW).findings;
  // A full cover on a short still held is an alert to close it (user-specified 2026-12-28).
  assert.deepEqual([card.action, card.severity, card.priority], ['exit', 'action-required', 0]);
  assert.deepEqual(card.presentation.stance.calls.map(item => item.action), ['COVER']);
  assert.deepEqual(card.presentation.stance.order, { verb: 'BUY', quantity: 10, note: 'to close short' });
  // Another product still listing the short does not soften it.
  const etf = foldStanceEvents(undefined, [...full, ledger('XYZ', 'etf-pro', 'position_change', 'data.changes[0]', 'ADD SHORT', '2026-10-20')], NOW).book;
  assert.equal(evaluateResearchAttention(verified([{ symbol: 'XYZ', quantity: -10 }], etf), NOW).findings[0].severity, 'action-required');
  // The body row arrives in a later fold: the alert is recorded as Cover-SOME and still closes the short.
  const later = foldStanceEvents(foldStanceEvents(undefined, full, NOW).book,
    [ledger('SOME', 'real-time-alert', 'position_change', 'article.bodyText', 'COVERING SHORT XYZ — book-SOME here', '2026-10-26')], NOW).book;
  assert.deepEqual([later.tickers.XYZ['real-time-alert'].action, later.tickers.XYZ['real-time-alert'].stance], ['COVER-SOME', 'EXIT_SHORT']);
  // The email subject on the captured report says SOME too.
  const subject = { ...full[0], sourceReport: { sourceMessageId: full[0].sourceMessageId, title: 'Real-Time Alert: Cover-SOME (booking SOME = process): XYZ -KM', bodyText: '' } };
  assert.equal(foldStanceEvents(undefined, [subject], NOW).book.tickers.XYZ['real-time-alert'].action, 'COVER-SOME');
});

test('a book from an older version is rebuilt rather than read', () => {
  const { book, changed } = foldStanceEvents({ version: 1, rosters: {}, tickers: { LCID: { 'real-time-alert': { stance: 'EXIT_SHORT' } } } }, [], NOW);
  assert.deepEqual([book.version, book.backfill, book.tickers, changed], [5, null, {}, false]);
});

test('a SOME that names another ticker does not make this alert partial', () => {
  const ewl = [ledger('EWL', 'real-time-alert', 'position_change', 'data.alert.headline', 'SELL SIGNAL EWL', '2026-10-26'),
    ledger('SOME', 'real-time-alert', 'position_change', 'article.bodyText', '…the move is to cover-SOME EWA and replace the short exposure…', '2026-10-26')];
  assert.equal(foldStanceEvents(undefined, ewl, NOW).book.tickers.EWL['real-time-alert'].action, 'SELL');
  for (const said of ['No one ever went broke booking SOME gains', 'we should sell-SOME into strength', 'sell-SOME EWL here']) {
    const own = [ewl[0], { ...ewl[1], excerpt: said }];
    assert.equal(foldStanceEvents(undefined, own, NOW).book.tickers.EWL['real-time-alert'].action, 'SELL-SOME', said);
  }
});

test('Signal Strength Shorts is retired: its rows are never a stance, under either product key', () => {
  const rows = [ledger('SKHY', 'signal-strength', 'signal_strength_short_removed', 'data.shorts.removed[8]', 'SKHY', '2026-10-27'),
    ledger('SKHY', 'signal-strength-shorts', 'signal_strength_short_removed', 'data.removed[8]', 'SKHY', '2026-10-27'),
    ledger('SKHY', 'signal-strength-shorts', 'signal_strength_short_added', 'data.added[0]', 'SKHY', '2026-10-27'),
    ledger('SKHY', 'signal-strength-shorts', 'signal_strength_added', 'data.added[0]', 'SKHY', '2026-10-27'), listed('SKHY', 'short', '2026-10-27', '2026-10-01')];
  for (const row of rows) assert.deepEqual(stancesFromEvent(row, NOW), []);
  assert.deepEqual(foldStanceEvents(undefined, rows, NOW).book.tickers, {});
});

test('an RTA "Sell Signal" whose own headline says SHORTING is a Short, whichever row is folded first', () => {
  const rows = [ledger('ODFL', 'real-time-alert', 'position_change', 'data.alert.headline', 'Real-Time Alert: Van Sciver Sell Signal (when to sell?): Old Dominion Freight (ODFL) -KM', '2026-10-26'),
    ledger('ODFL', 'real-time-alert', 'position_change', 'article.headline', 'SELL SIGNAL - SHORTING ODFL', '2026-10-26')];
  for (const events of [rows, [...rows].reverse()]) {
    const { book } = foldStanceEvents(undefined, events, NOW);
    assert.deepEqual([book.tickers.ODFL['real-time-alert'].action, book.history.ODFL.map(call => call.stance)], ['SHORT', ['SHORT']]);
  }
});

// The NVDA card of 2026-12-17: a Signal Strength removal from Oct 13 stood as the whole reason while that morning's
// Risk Ranges sheet printed NVDA Bearish.
const DEC17 = new Date('2026-12-17T16:30:00Z');
const NVDA_LEDGER = [['2026-09-14', 'removed'], ['2026-09-24', 'added'], ['2026-10-13', 'removed']]
  .map(([date, kind]) => ledger('NVDA', 'signal-strength', `signal_strength_${kind}`, `data.${kind}[0]`, 'NVDA', date));
const riskRange = (value, date = '2026-12-17') => ({
  decision: { trend: { status: 'available', value, sourceId: 'risk-ranges', sourceLabel: 'Risk Ranges', sourceDate: date, publishedAt: `${date}T12:45:52Z` }, trade: { status: 'unavailable', value: null } },
  directReferences: [{ productId: 'risk-ranges', productLabel: 'Risk Ranges', kind: 'primary_risk_range', matchType: 'direct', qualityStatus: 'indexed', marketDate: date, publishedAt: `${date}T12:45:52Z`,
    sourceUrl: `/api/hedgeye/screenshot/${date}/content?type=risk-ranges`, sourceMessageId: '1a2840ab5734414e', excerpt: `Trend ${value}` }],
});
function nvda(position, security, now = DEC17) {
  const { book } = foldStanceEvents(undefined, NVDA_LEDGER, now);
  const context = { ...verified([{ symbol: 'NVDA', ...position }], book), marketDate: now.toISOString().slice(0, 10) };
  context.research = { scanComplete: true, bySymbol: security ? { NVDA: security } : {} };
  context.holdings.asOf = new Date(now.getTime() - 5000).toISOString();
  return evaluateResearchAttention(context, now).findings.filter(item => item.symbol === 'NVDA');
}
const PUT = { quantity: 1, category: 'other', secType: 'OPT', right: 'P', contract: 'NVDA  270319P00120000' };

test('a newer bearish Risk Range leads an old Signal Strength removal, dates the card and is its first source', () => {
  const [card, ...others] = nvda({ quantity: 10 }, riskRange('BEARISH'));
  assert.equal(others.length, 0);
  assert.equal(card.severity, 'action-required');
  assert.deepEqual(card.presentation.stance.calls.map(call => [call.product, call.action, call.date, call.bias]), [
    ['Risk Ranges', 'TREND', '2026-12-17', 'BEARISH'], ['Signal Strength', 'REMOVE', '2026-10-13', 'NEUTRAL'], ['Signal Strength', 'LONG', '2026-09-24', 'BULLISH']]);
  assert.equal(card.publicationTime, '2026-12-17T12:45:52.000Z');
  assert.deepEqual([card.presentation.sourceLinks[0].label, card.presentation.sourceLinks[0].citation.sourceMessageId], ['Risk Ranges', '1a2840ab5734414e']);
  // The same reading printed again the next morning is not a new alert; a changed one is.
  const next = new Date('2026-12-18T16:30:00Z');
  assert.equal(nvda({ quantity: 10 }, riskRange('BEARISH', '2026-12-18'), next)[0].fingerprint, card.fingerprint);
  assert.notEqual(nvda({ quantity: 10 }, riskRange('NEUTRAL'))[0].fingerprint, card.fingerprint);
});

test('a newer reading that backs the held side outranks an old removal; an older one does not', () => {
  assert.deepEqual(nvda({ quantity: 10 }, riskRange('BULLISH')), []);
  const [card] = nvda({ quantity: 10 }, riskRange('BULLISH', '2026-10-01'));
  assert.equal(card.presentation.stance.calls[0].action, 'REMOVE');
  // With no reading at all the removal still stands by itself.
  assert.equal(nvda({ quantity: 10 }, null)[0].severity, 'action-required');
});

test('a dated reading no longer decision-grade is shown but never clears or drives an alert', () => {
  const early = { decision: {}, directReferences: [], lastVerifiedDecision: { trade: { status: 'historical', value: 'BULLISH', sourceId: 'early-look', sourceLabel: 'Early Look', sourceDate: '2026-12-02', publishedAt: '2026-12-02T12:49:00Z' } } };
  const [card] = nvda({ quantity: 10 }, early);
  // The removal the card is about leads; the dated reading follows it.
  assert.deepEqual(card.presentation.stance.calls.slice(0, 2), [{ product: 'Signal Strength', action: 'REMOVE', date: '2026-10-13', bias: 'NEUTRAL' },
    { product: 'Early Look', action: 'TRADE', date: '2026-12-02', bias: 'BULLISH' }]);
  assert.equal(card.publicationTime.slice(0, 10), '2026-10-13');
});

test('a newer Trend never clears a Sell-SOME or a name still listed the other way', () => {
  const now = DEC17;
  const { book } = foldStanceEvents(undefined, [alert('NVDA', 'SELL-SOME', 'Real-Time Alert: Sell-SOME Signal: NVDA -KM', '2026-12-15')], now);
  const context = { ...verified([{ symbol: 'NVDA', quantity: 10 }], book), marketDate: '2026-12-17', research: { scanComplete: true, bySymbol: { NVDA: riskRange('BULLISH') } } };
  context.holdings.asOf = new Date(now.getTime() - 5000).toISOString();
  const [card] = evaluateResearchAttention(context, now).findings.filter(item => item.severity === 'action-required');
  // The alert behind the card leads, above the newer Trend that backs the position.
  assert.deepEqual([card.action, ...card.presentation.stance.calls.map(call => `${call.product} ${call.action} ${call.date}`)],
    ['trim', 'Real-Time Alert SELL SOME 2026-12-15', 'Risk Ranges TREND 2026-12-17']);
});

test('one long put is a bearish position, never Long 1 share', () => {
  // Bearish Risk Range and a removed Long both agree with the put: nothing to raise.
  assert.deepEqual(nvda(PUT, riskRange('BEARISH')), []);
  assert.deepEqual(nvda({ ...PUT, right: null }, riskRange('BEARISH')), []);
  // A long call on the same name is the Long that the removal and the Risk Range oppose, closed in contracts.
  const [call] = nvda({ ...PUT, right: 'C', contract: 'NVDA  270319C00120000', quantity: 2 }, riskRange('BEARISH'));
  assert.deepEqual(call.presentation.stance.current, { side: 'LONG', quantity: 2, weightPct: null, label: 'Long calls' });
  assert.deepEqual(call.presentation.stance.order, { verb: 'SELL', quantity: 2, unit: 'contract', note: 'to close long' });
  assert.equal(call.presentation.rows.find(item => item.label === 'Order').text, 'SELL 2 contracts');
  assert.equal(call.quantity, 0);
});

test('stock decides the held side when options sit beside it, and two-way options take none', () => {
  const { heldPositions } = require('./heldPositions.cjs');
  const held = (...positions) => heldPositions(positions.map(position => ({ symbol: 'NVDA', ...position }))).get('NVDA');
  assert.deepEqual(held({ quantity: 10, category: 'other', secType: 'STK' }, PUT), { quantity: 10, option: null });
  assert.equal(held(PUT, { ...PUT, quantity: 1, right: 'C' }).option.side, null);
  assert.deepEqual(held({ ...PUT, quantity: -2 }).option, { side: 'LONG', contracts: 2, label: 'Short puts', closeVerb: 'BUY' });
});
