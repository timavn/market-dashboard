'use strict';

const { RESEARCH_PRODUCTS } = require('../utils/researchProductRegistry.cjs');
const { statements } = require('./predictionMorningResearch.cjs');
const { emailPublishedAt } = require('../utils/researchPublicationTime.cjs');

// What the market day's Hedgeye products say about each section of The Brief, in the products' own words. Every product
// in the research registry is read (user-specified 2026-12-29): prose sentence by sentence, and the lists and tables
// some products publish instead of prose as one line a market. Nothing is summarized or inferred.

// Products sent every market day. The rest are listed only on the days they arrive.
const DAILY = ['hedgai-signals', 'market-structure', 'crypto-quant', 'risk-ranges', 'early-look', 'top-3-things', 'momo-tracker', 'the-call',
  'the-macro-show', 'etf-pro', 'portfolio-solutions', 'real-time-alert', 'signal-strength'];
const LABELS = { 'hedgai-signals': 'HedgAI', 'market-structure': 'Market Situation', 'the-macro-show': 'The Macro Show',
  'inflation-nowcast': 'Inflation Nowcast', 'go-anywhere': 'Go-Anywhere' };
// Crypto Quant is stored as the Bitcoin Trend Tracker. Positioning is the CFTC's own report, not a Hedgeye product.
const SNAPSHOT_PRODUCT = { 'bitcoin-trend-tracker': 'crypto-quant' };
const PRODUCTS = RESEARCH_PRODUCTS.filter((product) => !['cftc-positioning', 'bitcoin-trend-tracker'].includes(product.id))
  .map(({ id, label }) => ({ id, label: LABELS[id] || label, daily: DAILY.includes(id) }));

// `words` ignore case; `caps` are tickers and names that must match as printed ("Meta", never "meta"). `tickers` tie a
// product's structured rows to the market.
const topic = (section, label, { words, caps, tickers = [] }) => ({ section, label, tickers,
  words: words ? new RegExp(words, 'i') : null,
  caps: caps || tickers.length ? new RegExp(String.raw`(?<![\w$/])(?:${[...tickers.map((ticker) => ticker.replace('/', String.raw`\/`)), caps].filter(Boolean).join('|')})(?![\w/])`) : null });
const TENOR = (years, name) => String.raw`\b(?:UST\s*)?(?:${years}\s?-?\s?(?:yr|year)|${name}-year)\b(?=[^.;]{0,24}\b(?:treasury|yields?|bonds?|notes?|trend|trade)\b)|\bUST\s?${years}\s?-?(?:yr|year|Y)\b`;
const TOPICS = [
  topic('usd', 'US Dollar', { words: String.raw`\b(?:US|U\.S\.) dollar\b|\bdollar index\b|\bking dollar\b|(?<!\bcents on )\bthe dollar\b(?! (?:value|amount))|\b(?:strong|weak)(?:er)? dollar\b|\bdollar (?:strength|weakness)\b|\bgreenback\b`,
    tickers: ['USD', 'DXY', 'UUP'] }),
  topic('usd', 'Euro', { words: String.raw`\bthe euro\b|\beuro to us dollar\b`, tickers: ['EUR/USD', 'FXE', 'ULE'], caps: 'EUR' }),
  topic('usd', 'Yen', { words: String.raw`\byen\b`, tickers: ['USD/YEN', 'USD/JPY', 'FXY', 'YCS'], caps: 'JPY' }),
  topic('usd', 'British pound', { words: String.raw`\bbritish pound\b|\bpound sterling\b`, tickers: ['GBP/USD', 'FXB'], caps: 'GBP' }),
  topic('usd', 'Canadian dollar', { words: String.raw`\bcanadian dollar\b|\bloonie\b`, tickers: ['CAD/USD', 'FXC'], caps: 'CAD' }),
  topic('usd', 'Australian dollar', { words: String.raw`\baustralian dollar\b|\baussie\b`, tickers: ['AUD/USD', 'FXA'], caps: 'AUD' }),
  topic('usd', 'Swiss franc', { words: String.raw`\bswiss franc\b`, tickers: ['USD/CHF', 'FXF'], caps: 'CHF' }),
  topic('usd', 'Mexican peso', { words: String.raw`\bmexican peso\b`, tickers: ['USD/MXN'], caps: 'MXN' }),
  topic('usd', 'New Zealand dollar', { words: String.raw`\bnew zealand dollar\b|\bkiwi dollar\b`, tickers: ['NZD/USD'], caps: 'NZD' }),
  topic('usd', 'Chinese yuan', { words: String.raw`\byuan\b|\brenminbi\b`, tickers: ['USD/CNY'], caps: 'CNY|CNH' }),
  topic('usd', 'Currencies', { words: String.raw`\bcurrency (?:market|pair|exposure)s?\b`, caps: 'FX' }),

  topic('vol', 'VIX', { words: String.raw`\bvolatility index\b`, tickers: ['VIX'], caps: 'VVIX' }),
  topic('vol', 'Bond volatility', { words: String.raw`\b(?:bond|rates?|treasury) vol(?:atility)?\b`, caps: String.raw`MOVE(?= [Ii]ndex)` }),
  topic('vol', 'Dispersion', { words: String.raw`\bdispersion\b|\bimplied correlations?\b` }),
  topic('vol', 'Volatility', { words: String.raw`(?<!\b(?:bond|rate|rates|treasury) )\bvolatility\b(?! index)|\b(?:implied|realized|index|equity|short|long) vol\b|\bvol (?:dampening|control|regime|bands?)\b` }),

  topic('rates', '2-year yield', { words: TENOR(2, 'two'), tickers: ['UST2Y', 'UTWO'] }),
  topic('rates', '10-year yield', { words: TENOR(10, 'ten'), tickers: ['UST10Y'] }),
  topic('rates', '30-year yield', { words: TENOR(30, 'thirty'), tickers: ['UST30Y', 'PFIX'] }),
  topic('rates', 'Treasuries', { words: String.raw`\btreasur(?:y|ies)\b|(?<!\b(?:muni|municipal|corporate|corp|catastrophe|barry) )\bbonds?\b(?! volatility)|\byields\b|\byield curve\b|\bfixed income\b`,
    tickers: ['TLT', 'IEF', 'SHY', 'TIP', 'ZROZ', 'EDV', 'BNDD'] }),
  topic('rates', 'Inflation', { words: String.raw`\b(?:dis|de|re|stag)?inflation(?:ary)?\b|\bconsumer prices?\b|\bprice pressures?\b`, caps: 'CPI|PCE|PPI' }),
  topic('rates', 'Growth', { words: String.raw`\bgrowth nowcast|\beconomic growth\b|\bgrowth (?:estimate|is slowing|slowing|accelerating)\b|\bpayrolls?\b|\bjobless claims\b|\bretail sales\b|\blabou?r market\b|\bcooling growth\b`, caps: 'GDP|NFP|ISM' }),
  topic('rates', 'Fed', { words: String.raw`\bfederal reserve\b|\brate (?:cut|hike)s?\b`, caps: String.raw`(?:the |The )?Fed|FOMC|Powell` }),
  topic('rates', 'High yield', { words: String.raw`\bhigh[- ]yield\b|\bjunk bonds?\b`, tickers: ['HYG', 'UJB', 'JNK', 'SJB'] }),
  topic('rates', 'Investment grade', { words: String.raw`\binvestment[- ]grade\b`, tickers: ['LQD'] }),
  topic('rates', 'Credit', { words: String.raw`\bcredit spreads?\b|\bsenior loans?\b|\bprivate credit\b`, tickers: ['BKLN', 'CLOX', 'EMB', 'MBB', 'JBND', 'BUXX'] }),
  topic('rates', 'International bonds', { words: String.raw`\binternational (?:core )?(?:fixed income|bonds?)\b|\bbunds?\b|\bgilts?\b`, tickers: ['BNDX', 'DFGX'], caps: 'JGBs?|BTPs?|OATs?' }),

  topic('eq', 'S&P 500', { words: String.raw`\bS&P\s?500\b(?! equal)|\bSP500\b`, tickers: ['SPX', 'SPY', 'SPDN'] }),
  topic('eq', 'Nasdaq', { words: String.raw`\bnasdaq\b`, tickers: ['COMPQ', 'NDX', 'QQQ'] }),
  topic('eq', 'Russell 2000', { words: String.raw`\brussell(?: 2000)?\b|\bsmall[- ]caps?\b`, tickers: ['RUT', 'IWM'] }),
  topic('eq', 'Dow 30', { words: String.raw`\bdow (?:jones|30|industrials?)\b`, tickers: ['DJI', 'DIA'] }),
  topic('eq', 'S&P MidCap 400', { words: String.raw`\bmid[- ]caps?\b`, tickers: ['MDY'] }),
  topic('eq', 'Equal weight', { words: String.raw`\bequal[- ]weight\b`, tickers: ['RSP'] }),
  topic('eq', 'Mag 7', { words: String.raw`\bmag(?:nificent)?[ -]?(?:7|seven)\b` }),
  topic('eq', 'Equities', { words: String.raw`\b(?:US|U\.S\.|global|international) equit(?:y|ies)\b(?! drawdown)|\bstock market\b|\bbreadth\b|\blow[- ]beta\b|\bhigh[- ]beta\b`, tickers: ['BTAL', 'SPHB', 'GVIP'] }),
  topic('eq', 'Semiconductors', { words: String.raw`\bsemiconductors?\b|\bsemis\b`, tickers: ['SMH', 'SOXX'], caps: 'DRAM' }),
  topic('eq', 'Software', { words: String.raw`\bsoftware (?:stocks|sector|on dips|ETF)\b|\bbuying software\b|\bsoftware \(`, tickers: ['BUG', 'IGV'] }),
  topic('eq', 'Technology', { words: String.raw`\btech(?:nology)? (?:sector|stocks)\b`, tickers: ['XLK'] }),
  topic('eq', 'Communication', { words: String.raw`\bcommunication services\b`, tickers: ['XLC'] }),
  topic('eq', 'Discretionary', { words: String.raw`\bconsumer discretionary\b`, tickers: ['XLY', 'IYC'] }),
  topic('eq', 'Financials', { words: String.raw`\bfinancials (?:sector|ETF)\b`, tickers: ['XLF', 'KRE'] }),
  topic('eq', 'Health care', { words: String.raw`\bhealth ?care (?:sector|ETF)\b|\bbiotech(?:nology)?\b`, tickers: ['XLV', 'IBB', 'XBI'] }),
  topic('eq', 'Industrials', { words: String.raw`\bindustrials (?:sector|ETF)\b`, tickers: ['XLI'] }),
  topic('eq', 'Energy', { words: String.raw`\benergy (?:sector|stocks|equities)\b|\boil services\b`, tickers: ['XLE', 'XOP', 'OIH'] }),
  topic('eq', 'Materials', { words: String.raw`\bmaterials (?:sector|ETF)\b`, tickers: ['XLB'] }),
  topic('eq', 'Staples', { words: String.raw`\bconsumer staples (?:stocks|sector|ETF)\b`, tickers: ['XLP'] }),
  topic('eq', 'Utilities', { words: String.raw`\butilities\b`, tickers: ['XLU'] }),
  topic('eq', 'Real estate', { words: String.raw`\breal estate (?:sector|select)\b|\bREITs?\b`, tickers: ['XLRE', 'VNQ'] }),
  topic('eq', 'Germany', { words: String.raw`\bgerman(?:y| equities| stocks)\b`, tickers: ['DAX', 'EWG'] }),
  topic('eq', 'Europe', { words: String.raw`\beuropean (?:equities|stocks)\b|\bstoxx\b`, tickers: ['VGK', 'FEZ'] }),
  topic('eq', 'UK', { words: String.raw`\bUK equities\b`, tickers: ['EWU'], caps: 'FTSE' }),
  topic('eq', 'France', { words: String.raw`\bfrench (?:equities|stocks)\b`, tickers: ['EWQ'], caps: 'CAC' }),
  topic('eq', 'Spain', { words: String.raw`\bspain\b|\bspanish (?:equities|stocks)\b`, tickers: ['EWP'], caps: 'IBEX' }),
  topic('eq', 'Japan', { words: String.raw`\bjapan(?:ese)?\b(?! yen)|\bnikkei\b`, tickers: ['NIKK', 'EWJ', 'DXJ'] }),
  topic('eq', 'China', { words: String.raw`\bshanghai\b|\bchinese (?:equities|stocks)\b|\bhang seng\b|\bhong kong\b`, tickers: ['SSEC', 'CNYA', 'FXI', 'KWEB', 'EWH'] }),
  topic('eq', 'Korea', { words: String.raw`\bsouth korean?\b|\bkospi\b`, tickers: ['EWY'] }),
  topic('eq', 'Taiwan', { words: String.raw`\btaiwan(?:ese)?\b`, tickers: ['EWT'] }),
  topic('eq', 'India', { words: String.raw`\bindian? (?:equities|stocks|exposure)\b|\band india\b`, tickers: ['INDA', 'SMIN', 'EPI'] }),
  topic('eq', 'Apple', { caps: 'Apple', tickers: ['AAPL'] }),
  topic('eq', 'Amazon', { caps: 'Amazon', tickers: ['AMZN'] }),
  topic('eq', 'Alphabet', { caps: 'Alphabet|Google', tickers: ['GOOGL', 'GOOG'] }),
  topic('eq', 'Meta', { caps: 'Meta(?: Platforms)?', tickers: ['META'] }),
  topic('eq', 'Microsoft', { caps: 'Microsoft', tickers: ['MSFT'] }),
  topic('eq', 'Netflix', { caps: 'Netflix', tickers: ['NFLX'] }),
  topic('eq', 'Nvidia', { caps: 'Nvidia|NVIDIA', tickers: ['NVDA'] }),
  topic('eq', 'Tesla', { caps: 'Tesla', tickers: ['TSLA'] }),

  topic('msr', 'Dealer gamma', { words: String.raw`\bgamma\b|\bmarket makers?\b|\bdealer (?:positioning|hedging)\b` }),
  topic('msr', 'Systematic flows', { words: String.raw`\bsystematic\b|\bvol(?:atility)?[- ]control\b|\brisk parity\b`, caps: 'CTAs?' }),

  topic('cmd', 'WTI crude', { words: String.raw`(?<!\b(?:brent|olive|palm|soybean|cooking) )\boil\b(?! (?:services|refiners|stocks|equities|majors))|(?<!\bbrent )\bcrude\b`, tickers: ['WTIC', 'WTI', 'USO'] }),
  topic('cmd', 'Brent crude', { words: String.raw`\bbrent\b`, tickers: ['BRENT', 'BNO'] }),
  topic('cmd', 'Natural gas', { words: String.raw`\bnat(?:ural)? ?gas\b`, tickers: ['NATGAS', 'UNG'] }),
  topic('cmd', 'Gasoline', { words: String.raw`\bgasoline\b`, tickers: ['UGA'] }),
  topic('cmd', 'Gold', { words: String.raw`\bgold\b(?! (?:miners?|bond))`, tickers: ['GLD', 'GOLD', 'IAU'] }),
  topic('cmd', 'Silver', { words: String.raw`\bsilver\b(?! (?:miners?|lining))`, tickers: ['SILVER', 'SLV'] }),
  topic('cmd', 'Copper', { words: String.raw`\bcopper\b(?! miners?)`, tickers: ['COPPER', 'CPER'] }),
  topic('cmd', 'Platinum', { words: String.raw`\bplatinum\b`, tickers: ['PPLT'] }),
  topic('cmd', 'Palladium', { words: String.raw`\bpalladium\b`, tickers: ['PALL'] }),
  topic('cmd', 'Corn', { words: String.raw`\bcorn\b`, tickers: ['CORN'] }),
  topic('cmd', 'Wheat', { words: String.raw`\bwheat\b`, tickers: ['WEAT'] }),
  topic('cmd', 'Soybeans', { words: String.raw`\bsoybeans?\b`, tickers: ['SOYB'] }),
  topic('cmd', 'Commodities', { words: String.raw`\bcommodit(?:y|ies)\b|\bsugar\b|\bcoffee prices\b`, tickers: ['CRB', 'DBC'] }),

  topic('cry', 'Bitcoin', { words: String.raw`\bbitcoin\b|₿TC`, tickers: ['BITCOIN', 'BTC', 'IBIT', 'BITO'] }),
  topic('cry', 'Ether', { words: String.raw`\bether(?:eum)?\b`, tickers: ['ETH', 'ETHA', 'ETHE'] }),
  topic('cry', 'Solana', { words: String.raw`\bsolana\b`, tickers: ['SOL', 'BSOL'] }),
  topic('cry', 'XRP', { tickers: ['XRP', 'XRPC'] }),
  topic('cry', 'BNB', { tickers: ['BNB'] }),
  topic('cry', 'Dogecoin', { words: String.raw`\bdogecoin\b`, tickers: ['DOGE'] }),
  topic('cry', 'Cardano', { words: String.raw`\bcardano\b`, tickers: ['ADA'] }),
  topic('cry', 'Chainlink', { words: String.raw`\bchainlink\b` }),
  topic('cry', 'Crypto', { words: String.raw`\bcrypto(?:currenc(?:y|ies))?\b|\bstablecoins?\b` }),
];
const SECTIONS = [...new Set(TOPICS.map((item) => item.section))];
const named = (item, text) => Boolean(item.words?.test(text) || item.caps?.test(text));
const topicOfTicker = (ticker) => TOPICS.find((item) => item.tickers.includes(String(ticker || '').toUpperCase())) || null;

// Wrapper, navigation, bylines and disclaimers around a product's own words.
const WRAPPER = /view larger image|view (?:it|link|in your browser)|having trouble|prepared exclusively|unauthorized party|transmission in error|click here|^access |dashboard\s*$|^how to use|^\W*https?:|^@|^\d{1,2}\/\d{1,2}\/\d{4}\b|all rights reserved|registered trademark|unsubscribe|not an? (?:investment|offer)|risk range\S* signals?:|summary has been enhanced|enhanced with a\.?i|may not represent the full scope|disclaimer|^the macro show:|^the call @|video "how to"|reference proxy|risk range calculations|since inception|sharpe ratio|batting average/i;
const ENDING = /\n\s*(?:Please visit\s*\n|EDITOR'?S NOTE\b|How to Use ETF Pro Plus Updates)/i;
/** A product's own words, without the email around them. */
const ownWords = (snapshot) => {
  const text = String(snapshot?.article?.bodyText || snapshot?.article?.summary || '');
  const end = text.search(ENDING);
  return end > 0 ? text.slice(0, end) : text;
};
// "vs." and "Inc." do not end a sentence, and some summaries leave a space before the full stop that does.
const HELD = '\u0001';
const sentences = (text) => statements(text.replace(/ +\.(?=\s)/g, '.').replace(/\b(vs|Inc|Corp|Co|Ltd|No|approx)\.[ \t\u00a0]+/g, `$1.${HELD}`))
  .map((statement) => statement.replaceAll(HELD, ' '));

// "Interest Rates: Watch 5.05% and 4.99%" heads the sentences under it, which say the same thing in full.
const isHeading = (statement) => {
  if (/[.!?…”"')\]]$/.test(statement) || /=|\b(?:LONG|SHORT|NEUTRAL|BULLISH|BEARISH|TRADE|TREND)\b/.test(statement)) return false;
  if (!/[a-z]/.test(statement)) return !/\d/.test(statement);
  if (!statement.includes(':') && LEVEL.test(statement)) return false;
  const words = statement.split(/\s+/).filter((word) => /^[A-Za-z]{4,}/.test(word));
  return words.length > 0 && words.length <= 12 && words.filter((word) => /^[A-Z]/.test(word)).length / words.length >= 0.7;
};
// A line earns its place with a level, a signal, a position or a market condition; an aside or a question has none.
const LEVEL = /\$\d|\d(?:\.\d+)?%|\b\d+ ?(?:bps|basis points)\b|\b\d{1,3}(?:,\d{3})+\b|\b\d+\.\d+\b|\b\d{4}-\d{4}\b/;
const SIGNAL = /\bbullish\b|\bbearish\b|\bTRADE\b|\bTREND\b|\b(?:trade|trend) (?:signals?|levels?|breaks?)\b|\brisk ranges?\b|\blower[- ]highs?\b|\bhigher[- ]lows?\b|\bbroken? (?:trade|trend)\b|\bbuy signals?\b/;
const POSITION = /\b(?:longs?|shorts?|short-selling|covered|covering|adding|added|reduced|removed|sold|bought|buy(?:ing)?|puts?|exposure|positions?|positioned)\b/i;
const CONDITION = /\bgamma\b|\bdispersion\b|\bvolatility\b|\bbreadth\b|\bstrikes?\b|\bCTAs?\b|\bcycle (?:highs?|lows?|peak)\b|\bdrawdowns?\b|\bnowcast\b|\bslowing\b|\baccelerating\b/i;
const saysSomething = (statement, product) => !/\?[”"’']?$/.test(statement) && (LEVEL.test(statement) || SIGNAL.test(statement) || CONDITION.test(statement)
  // Early Look is an essay around its calls, so a bare mention of owning something is not one.
  || (product !== 'early-look' && POSITION.test(statement)));
// Early Look's levels table is the Risk Ranges publication's own numbers.
const LEVELS_ROW = /\([A-Z0-9/]+\)\s+[\d.,]+\s*[-–]\s*[\d.,]+%?\s*\((?:bullish|bearish|neutral)\)\s*$/i;
// "Old Dominion Freight Line, Inc. (ODFL) : …" is about that company, whatever else it mentions.
const COMPANY = /^[^:]{2,90}?\(([A-Z.]{1,6})\)\s*:/;
const LIST = /^((?:buys?|shorts?|longs?|bullish|bearish|neutrals?|adding|removing|sells?|top movers|bottom movers)(?: (?:added|closed|trend))?)\s*:\s*(.+)$/i;
const PRODUCT_TITLE = /^(?:MOMO Tracker|CRYPTO QUANT|HedgAI Signals)\s*\|\s*/i;
const TIMES = /\s*\(\d{1,2}:\d{2}(?::\d{2})?\)/g;
const CLAUSE = /(\s*;\s*|\s+[–—]\s+|(?<=[a-z0-9%)][.!?]|[.!?][”"’'])\s+(?=[A-Z]))/;
// A statement up to this long is shown whole; a longer one keeps the clauses about the section.
const WHOLE = 240;
const tidy = (text) => {
  const clean = text.replace(TIMES, '').replace(/\s+([.,;:)])(?=\s|$|[.,;:])/g, '$1').replace(/\s+/g, ' ').replace(/^[\s•–—-]+|[\s,;:–—-]+$/g, '');
  return clean.charAt(0).toUpperCase() + clean.slice(1);
};

/** The part of a statement about some topics: whole when short, else its first to last clause that names one. */
function partAbout(statement, topics) {
  if (statement.length <= WHOLE) return statement;
  const parts = statement.split(CLAUSE);
  const hits = parts.map((part, index) => (index % 2 === 0 && topics.some((item) => named(item, part)) ? index : -1)).filter((index) => index >= 0);
  return hits.length ? parts.slice(hits[0], hits.at(-1) + 1).join('') : statement;
}

// Investing Ideas is a note on each stock; a sentence counts only when it opens on a market here, not on that stock.
const opensOnMarket = (statement, topics) => !/^[A-Z]{2,5} (?:is|was|remains|continues|represents|will)\b/.test(statement)
  && topics.some((entry) => named(entry, statement.slice(0, 48)));

/** Long sentences strung together with semicolons read as one point each. */
const points = (statement) => (statement.length > WHOLE && !COMPANY.test(statement) && !LIST.test(statement) ? statement.split(/\s*;\s+/) : [statement]);

/** Every section's lines from one product's prose. */
function proseLines(snapshot, product) {
  const lines = [];
  for (const statement of sentences(ownWords(snapshot)).flatMap(points)) {
    if (WRAPPER.test(statement) || LEVELS_ROW.test(statement)) continue;
    const list = statement.match(LIST);
    if (list) {
      const items = list[2].split(/,\s*(?![^()]*\))/).map((item) => item.trim()).filter(Boolean);
      for (const section of SECTIONS) {
        const kept = items.map((item) => ({ item, topics: TOPICS.filter((entry) => entry.section === section && named(entry, item)) })).filter((entry) => entry.topics.length);
        if (kept.length) lines.push({ section, markets: [...new Set(kept.flatMap((entry) => entry.topics.map((item) => item.label)))],
          text: tidy(`${tidy(list[1].toLowerCase())}: ${kept.map((entry) => entry.item).join(', ')}`), quote: kept[0].item });
      }
      continue;
    }
    if (isHeading(statement) || !saysSomething(statement, product)) continue;
    const company = statement.match(COMPANY);
    const subject = company ? topicOfTicker(company[1]) : null;
    if (company && !subject) continue;
    for (const section of SECTIONS) {
      const topics = TOPICS.filter((entry) => entry.section === section && named(entry, statement));
      if (!topics.length || (subject && subject.section !== section)) continue;
      if (product === 'investing-ideas' && !opensOnMarket(statement, topics)) continue;
      const text = tidy(partAbout(statement, topics).replace(PRODUCT_TITLE, ''));
      const markets = topics.filter((entry) => named(entry, text)).map((entry) => entry.label);
      if (text.length > 12) lines.push({ section, markets: subject ? [subject.label] : markets.length ? markets : topics.map((entry) => entry.label), text, quote: statement });
    }
  }
  return lines;
}

const title = (word) => (word ? word[0].toUpperCase() + word.slice(1).toLowerCase() : '');
const moved = (value, period) => {
  const steps = Number((String(value || '').match(/\d+/) || [])[0]);
  return steps ? `${period} ${/▼|-/.test(value) ? 'down' : 'up'} ${steps}` : null;
};
const decimals = (value) => (String(value).split('.')[1] || '').length;
// Both ends of a range print the same number of decimals.
const rangeOf = (row) => {
  const [low, high] = [Number(row?.lrr), Number(row?.hrr)];
  if (!(low < high)) return null;
  const digits = Math.max(decimals(low), decimals(high));
  return [low, high].map((value) => value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })).join('–');
};

/**
 * What a product publishes as a list or table: each entry's market, its own words, and the `lead` it is listed under.
 * Entries with the same lead share a line in each section.
 */
const TABLES = {
  // Each Trend change has its own line; the other ranges a section holds share one once there are more than a few.
  'risk-ranges': (snapshot) => {
    const changes = new Map((snapshot.trendChanges || []).map((change) => [change.ticker, change]));
    const rows = [...new Set([...changes.keys(), ...Object.keys(snapshot.data || {})])].map((ticker) => ({ ticker, change: changes.get(ticker), range: rangeOf(snapshot.data?.[ticker]) }));
    const count = {};
    for (const row of rows) { const section = topicOfTicker(row.ticker)?.section; count[section] = (count[section] || 0) + 1; }
    return rows.map(({ ticker, change, range }) => {
      const trend = title(snapshot.data?.[ticker]?.trend);
      if (change) return { ticker, item: [`Trend ${title(change.oldTrend)} → ${title(change.newTrend)}`, range && `range ${range}`].filter(Boolean).join(', '), quote: `${ticker} changed from`, alone: true };
      if (!range) return null;
      return count[topicOfTicker(ticker)?.section] > 6 ? { ticker, item: `${ticker} ${range} ${trend}`, quote: `${ticker} (`, separator: ' · ', markets: ['Risk Ranges'] }
        : { ticker, item: `Range ${range}, Trend ${trend}`, quote: `${ticker} (`, alone: true };
    }).filter(Boolean);
  },
  'crypto-quant': (snapshot) => Object.entries(snapshot.data?.cryptos || {}).filter(([, row]) => rangeOf(row))
    .map(([ticker, row]) => ({ ticker, item: `Range ${rangeOf(row)}, Trend ${title(row.trend)}`, alone: true })),
  'etf-pro': (snapshot) => (snapshot.data?.changes || []).map((change) => ({ ticker: change.ticker, messageId: change.sourceMessageId,
    lead: `${change.action === 'REMOVE' ? 'Removed' : 'Added'} ${String(change.side || change.call || '').toLowerCase()}`, item: `${change.etf} (${change.ticker})`, quote: `(${change.ticker})` })),
  'go-anywhere': (snapshot) => ['added', 'removed'].flatMap((key) => (Array.isArray(snapshot.data?.[key]) ? snapshot.data[key] : [])
    .map((entry) => entry?.ticker || entry).filter((ticker) => typeof ticker === 'string').map((ticker) => ({ ticker, lead: title(key), item: ticker, quote: ticker }))),
  'portfolio-solutions': (snapshot) => {
    const rankings = snapshot.data?.rankings || [];
    return rankings.map((row) => {
      const moves = [moved(row.weekAgo, 'week'), moved(row.monthAgo, 'month')].filter(Boolean).join(', ');
      return { ticker: row.ticker, lead: `Rank of ${rankings.length}`, item: `${row.ticker} ${row.rank}${moves ? ` (${moves})` : ''}`, quote: 'Macro ETFs by Rank', markets: ['ETF ranks'] };
    });
  },
  'signal-strength': (snapshot) => ['added', 'removed'].flatMap((key) => (snapshot.data?.[key] || []).map((ticker) => ({ ticker, lead: title(key), item: ticker, quote: ticker }))),
  'real-time-alert': (snapshot) => (snapshot.data?.alerts || []).map((alert) => ({ ticker: alert.ticker, time: alert.eventTime,
    messageId: alert.sourceMessageId, lead: `${title(alert.action)} signal`, item: alert.ticker, quote: alert.ticker })),
};
// These emails are tables and instructions; the lines above carry everything they say about a market.
const TABLES_ONLY = new Set(['risk-ranges', 'etf-pro', 'go-anywhere', 'signal-strength', 'portfolio-solutions']);

function tableLines(snapshot, product) {
  const lines = [];
  for (const { ticker, lead = '', item, alone = false, separator = ', ', markets, ...rest } of TABLES[product]?.(snapshot) || []) {
    const found = topicOfTicker(ticker);
    if (!found) continue;
    const open = alone ? null : lines.find((line) => line.section === found.section && line.lead === lead && !line.alone && line.messageId === rest.messageId);
    if (open) {
      open.text += `${separator}${item}`;
      if (!markets && !open.markets.includes(found.label)) open.markets.push(found.label);
    } else lines.push({ section: found.section, markets: markets || [found.label], lead, alone, text: lead ? `${lead}: ${item}` : item, ...rest });
  }
  if (product === 'portfolio-solutions') {
    // The manager's own note on the day's trades, a sentence at a time.
    const note = (String(snapshot?.article?.bodyText || '').match(/Keith['’]s Commentary:\s*["“]([^"”]+)["”]/i) || [])[1];
    for (const sentence of note ? note.split(/(?<=\.)\s+(?=[A-Z])/) : []) {
      for (const section of SECTIONS) {
        const topics = TOPICS.filter((entry) => entry.section === section && named(entry, sentence));
        if (topics.length) lines.push({ section, markets: topics.map((entry) => entry.label), text: tidy(sentence), quote: sentence });
      }
    }
  }
  if (product === 'momo-tracker') {
    const rows = Object.entries(snapshot.data || {}).filter(([, row]) => Number.isFinite(row?.upside) && Number.isFinite(row?.downside));
    if (rows.length) lines.push({ section: 'eq', markets: ['Stocks'],
      text: `Upside / downside in the range: ${rows.map(([ticker, row]) => `${ticker} +${Math.abs(row.upside)}% / -${Math.abs(row.downside)}%`).join(', ')}` });
  }
  if (product === 'inflation-nowcast') {
    for (const item of snapshot.data?.forecasts || []) {
      const { base, lower, upper } = item.scenarios || {};
      if (Number.isFinite(base)) lines.push({ section: 'rates', markets: ['Inflation'], messageId: item.source?.messageId,
        text: `${item.metric}, ${item.forecastMonth}: base ${base}%, low ${lower}%, high ${upper}%` });
    }
  }
  return lines;
}

/** When a product was sent: the time its email prints, else when the email arrived. */
const sentAt = (snapshot) => emailPublishedAt(snapshot) || snapshot?.scrapedAt || null;

/**
 * Every section's lines for the market day, product by product in the order they were sent.
 * snapshots: the day's stored publications. Also returns each daily product with its send time, or missing.
 */
function buildBriefResearch({ snapshots = [], marketDate = null, productsRead = true } = {}) {
  const byProduct = new Map(snapshots.filter((snapshot) => !marketDate || snapshot.date === marketDate)
    .map((snapshot) => [SNAPSHOT_PRODUCT[snapshot.snapshotType] || snapshot.snapshotType, snapshot]));
  const products = PRODUCTS.filter((product) => product.daily || byProduct.has(product.id)).map((product) => {
    const snapshot = byProduct.get(product.id);
    return { id: product.id, label: product.label, status: snapshot ? 'out' : productsRead ? 'missing' : 'unread', time: snapshot ? sentAt(snapshot) : null,
      messageId: snapshot ? snapshot.gmailMessageId || snapshot.sourceMessageId || null : null };
  });
  const place = (product) => (product.time ? Date.parse(product.time) : Infinity);
  products.sort((left, right) => Number(left.status !== 'out') - Number(right.status !== 'out') || (place(left) - place(right) || 0));
  const sections = Object.fromEntries(SECTIONS.map((section) => [section, []]));
  for (const product of products.filter((item) => item.status === 'out')) {
    const snapshot = byProduct.get(product.id);
    const seen = new Set();
    for (const line of [...tableLines(snapshot, product.id), ...(TABLES_ONLY.has(product.id) ? [] : proseLines(snapshot, product.id))]) {
      // The report's own words are printed in full in its own section.
      if (line.section === 'msr' && product.id === 'market-structure') continue;
      const key = `${line.section}|${line.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sections[line.section].push({ product: product.id, label: product.label, time: line.time || product.time, messageId: line.messageId || product.messageId,
        markets: line.markets, text: line.text, quote: line.quote || null });
    }
  }
  return { products, sections };
}

module.exports = { PRODUCTS, buildBriefResearch, sentAt };
