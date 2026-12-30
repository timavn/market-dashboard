const test = require('node:test');
const assert = require('node:assert/strict');
const { PRODUCTS, buildBriefResearch } = require('./marketBriefResearch.cjs');

const DAY = '2026-12-29';
const email = (snapshotType, bodyText, extra = {}) => ({ snapshotType, date: DAY, gmailMessageId: `m-${snapshotType}`,
  scrapedAt: `${DAY}T12:30:00+00:00`, publishedAt: `${DAY}T00:00:00+00:00`, article: { bodyText }, ...extra });
const build = (...snapshots) => buildBriefResearch({ snapshots, marketDate: DAY });
const texts = (research, section) => research.sections[section].map((line) => line.text);

test('a sentence goes to every section it speaks about, with its product, time and email', () => {
  const research = build(email('top-3-things', ' 12/29/2026 08:30 AM EST\n\n OIL remains Bearish TRADE and TREND while the 10yr Yield is Bullish TREND at 4.99%\n'));
  assert.deepEqual(research.sections.cmd[0], { product: 'top-3-things', label: 'Top 3 Things', time: '2026-12-29T13:30:00.000Z', messageId: 'm-top-3-things',
    markets: ['WTI crude'], text: 'OIL remains Bearish TRADE and TREND while the 10yr Yield is Bullish TREND at 4.99%',
    quote: 'OIL remains Bearish TRADE and TREND while the 10yr Yield is Bullish TREND at 4.99%' });
  assert.deepEqual(research.sections.rates[0].markets, ['10-year yield']);
  assert.equal(research.sections.eq.length, 0);
});

test('the email wrapper, headings, questions and asides are left out', () => {
  const research = build(email('early-look', [
    'This research was prepared exclusively for someone@example.com as a subscriber.', 'Interest Rates: Watch Yields Closely',
    'Will most of the season be known as a Bull or Bear Market for Bonds?', 'Georgia wasn\'t talking about me buying bonds.',
    'UST 10yr TREND = 4.99%', 'Please visit\nhttps://app.hedgeye.com\nBonds are bullish 5% in the disclaimer.'].join('\n\n')));
  assert.deepEqual(texts(research, 'rates'), ['UST 10yr TREND = 4.99%']);
});

test('"vs." and "Inc." do not cut a sentence short', () => {
  const research = build(email('top-3-things', 'Still big lower-highs for Bond Yields vs. Inflation\'s Cycle High of 3.95% y/y'));
  assert.deepEqual(texts(research, 'rates'), ['Still big lower-highs for Bond Yields vs. Inflation\'s Cycle High of 3.95% y/y']);
});

test('a list keeps only the items a section covers', () => {
  const research = build(email('the-macro-show', 'BULLISH : iShares 20+ Year Treasury Bond ETF (TLT; reduced to minimum ), utilities (XLU returned to bullish trend ), Broadcom (AVGO), German DAX (DAX)'),
    email('hedgai-signals', 'Buys Added: Materials XLB , Soybeans'));
  assert.ok(texts(research, 'eq').includes('Bullish: utilities (XLU returned to bullish trend), German DAX (DAX)'));
  assert.ok(texts(research, 'rates').includes('Bullish: iShares 20+ Year Treasury Bond ETF (TLT; reduced to minimum)'));
  assert.ok(texts(research, 'cmd').includes('Buys added: Soybeans'));
});

test('a company\'s own note is not a market line, whatever it mentions', () => {
  const research = build(email('the-call', 'The RealReal, Inc. (REAL) : REAL is a long and a takeout candidate for Amazon.com, Inc. (AMZN), up 30%.\n\nOil has not moved to a bullish trade signal.'));
  assert.equal(research.sections.eq.length, 0);
  assert.deepEqual(texts(research, 'cmd'), ['Oil has not moved to a bullish trade signal.']);
});

test('Risk Ranges give one line a market, with a Trend change spelled out', () => {
  const research = build(email('risk-ranges', 'UST10Y changed from Neutral to Bullish', { trendChanges: [{ ticker: 'UST10Y', oldTrend: 'NEUTRAL', newTrend: 'BULLISH' }],
    data: { UST10Y: { lrr: 4.84, hrr: 5.11, trend: 'BULLISH' }, UST2Y: { lrr: 4.69, hrr: 4.92, trend: 'BULLISH' }, BITCOIN: { lrr: 44004, hrr: 50881, trend: 'BEARISH' } } }));
  assert.deepEqual(texts(research, 'rates'), ['Trend Neutral → Bullish, range 4.84–5.11', 'Range 4.69–4.92, Trend Bullish']);
  assert.deepEqual(texts(research, 'cry'), ['Range 44,004–50,881, Trend Bearish']);
});

test('ETF Pro changes of one kind share a line and keep their own email', () => {
  const change = (action, side, etf, ticker) => ({ action, side, etf, ticker, sourceMessageId: 'm-etf' });
  const research = build(email('etf-pro', '', { data: { changes: [change('ADD', 'Long', 'Utilities Sector', 'XLU'), change('ADD', 'Long', 'Biotechnology', 'IBB'),
    change('REMOVE', 'Short', 'Technology Sector', 'XLK'), change('REMOVE', 'Short', 'Philippines', 'EPHE')] } }));
  assert.deepEqual(research.sections.eq.map(({ text, markets, messageId }) => ({ text, markets, messageId })), [
    { text: 'Added long: Utilities Sector (XLU), Biotechnology (IBB)', markets: ['Utilities', 'Health care'], messageId: 'm-etf' },
    { text: 'Removed short: Technology Sector (XLK)', markets: ['Technology'], messageId: 'm-etf' }]);
});

test('the Market Situation Report\'s own words stay out of its own section', () => {
  const research = build(email('market-structure', 'Market makers remain in neutral gamma, driving index volatility lower.'));
  assert.equal(research.sections.msr.length, 0);
  assert.equal(research.sections.vol.length, 1);
  assert.equal(research.sections.vol[0].time, '2026-12-29T12:30:00+00:00');
});

test('every daily product is listed, the ones not out yet last, and another day\'s email never counts', () => {
  const research = buildBriefResearch({ marketDate: DAY, snapshots: [email('risk-ranges', ''), { ...email('early-look', 'Bonds are bullish TREND.'), date: '2026-12-28' }] });
  assert.equal(research.products[0].id, 'risk-ranges');
  assert.equal(research.products.find((product) => product.id === 'early-look').status, 'missing');
  assert.equal(research.products.some((product) => product.id === 'investing-ideas'), false);
  assert.equal(research.sections.rates.length, 0);
  assert.ok(PRODUCTS.some((product) => product.id === 'us-macro-notes'));
});

test('a failed read says so instead of calling every product missing', () => {
  assert.ok(buildBriefResearch({ marketDate: DAY, productsRead: false }).products.every((product) => product.status === 'unread'));
});
