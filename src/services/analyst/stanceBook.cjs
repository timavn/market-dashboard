// One standing stance per ticker per product list, folded from the research
// ledger. Every product reads the same models, so the whole live book is
// compared against the latest dated stance of each list, not against the day
// an update happened to be published.
// Version 2 reads SOME from alert bodies. Version 3 reads a Real-Time Alert Cover-SOME as closing the short, as the
// RTA board does, and a "Sell Signal" that shorts as a Short. Version 5 drops the Signal Strength Shorts list. An older
// book is rebuilt from the ledger.
const STANCE_BOOK_VERSION = 5;
const STANCE_PRODUCTS = new Set(['signal-strength', 'etf-pro', 'real-time-alert']);
// Signal Strength Shorts was a trial that ended; its last list is from 2026-10-30. Its stored rows are never a
// stance, an alert or coverage for a position (user-specified 2026-11-24).
const RETIRED_STANCE_PRODUCTS = new Set(['signal-strength-shorts']);
const retiredStanceEvent = event => RETIRED_STANCE_PRODUCTS.has(event?.productKey) || String(event?.eventType || '').startsWith('signal_strength_short_');
// Signal Strength shorts read off a pasted Daily Movers list (user-specified 2026-12-01): the only place the short
// side is visible without that product. A manual entry fills a list that holds nothing for the ticker, never
// replaces an emailed call, and stands only for the New York day it was pasted.
const MANUAL_SHORT_SLOT = 'signal-strength:movers';
// Manual Text Entry is a product of its own in the research ledger: each row is one printed line of a pasted Daily
// Movers list or an uploaded positions export, stored as printed. What a row means for a list is decided here.
const MANUAL_PRODUCT = 'manual-text-entry';
const newYorkDay = now => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
const SLOT_LABELS = {
  'signal-strength:long': 'Signal Strength', [MANUAL_SHORT_SLOT]: 'Signal Strength Shorts',
  'etf-pro:long': 'ETF Pro', 'etf-pro:short': 'ETF Pro Shorts', 'real-time-alert': 'Real-Time Alert',
};
// A removal stays a standing instruction for a quarter; an alert is a Trade-duration
// call; a Sell-SOME is a one-time trim, done or stale within a week.
const EXIT_RETENTION_DAYS = 90;
const ALERT_RETENTION_DAYS = 30;
const PARTIAL_RETENTION_DAYS = 7;
// Each ticker keeps its latest calls, whichever product made them, so an alert can show
// the last few times it was added or removed. A few spare cover calls on the side not held.
const HISTORY_LIMIT = 6;
const DAY_MS = 86400000;
// The stance a held side reads from each entry: what it supports, what it opposes, and whether partially.
const EFFECTS = {
  LONG: { supports: 'LONG', opposes: 'SHORT' }, SHORT: { supports: 'SHORT', opposes: 'LONG' },
  EXIT_LONG: { opposes: 'LONG' }, EXIT_SHORT: { opposes: 'SHORT' },
  REDUCE_LONG: { opposes: 'LONG', partial: true }, REDUCE_SHORT: { opposes: 'SHORT', partial: true },
};
// Cover-SOME closes the short (user-specified 2026-11-24): Hedgeye's own headline for it is "COVERING SHORT", the RTA
// board drops the name, and the next call on it is a fresh short. Sell-SOME stays a trim, as on the board.
const ALERT_STANCES = { BUY: 'LONG', 'BUY-SOME': 'LONG', SHORT: 'SHORT', SELL: 'EXIT_LONG', 'SELL-SOME': 'REDUCE_LONG', COVER: 'EXIT_SHORT', 'COVER-SOME': 'EXIT_SHORT' };
const ALERT_LABELS = { BUY: 'Buy', 'BUY-SOME': 'Buy-SOME', SHORT: 'Short', SELL: 'Sell', 'SELL-SOME': 'Sell-SOME', COVER: 'Cover', 'COVER-SOME': 'Cover-SOME' };

const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const symbolOf = value => ({ 'BRK-B': 'BRK.B', 'BRK B': 'BRK.B', 'BF-B': 'BF.B' }[String(value).toUpperCase()] || String(value || '').toUpperCase());
const text = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
const days = (from, to) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;
const untrusted = event => ['mock', 'isMock', 'seed', 'seeded', 'fixture', 'synthetic', 'inferred', 'fallback', 'stale', 'cacheOnly'].some(flag => event[flag] === true);

function emptyStanceBook() {
  return { version: STANCE_BOOK_VERSION, updatedAt: null, backfill: null, rosters: {}, partialAlerts: {}, tickers: {}, history: {} };
}
function parsedExcerpt(event, symbol) {
  try {
    const parsed = JSON.parse(event.excerpt);
    return parsed && !Array.isArray(parsed) && symbolOf(parsed.ticker || parsed.symbol) === symbol ? parsed : null;
  } catch { return null; }
}
// "Real-Time Alert: Sell-SOME Signal (context): Name (MPC) -KM" or
// "BUY SIGNAL - COVERING SHORT LCID": the subject must be this exact ticker.
function headlineAction(value, symbol) {
  const headline = text(value).replace(/^\*+|\*+$/g, '');
  const titled = headline.match(/^Real-Time Alert:\s*(.+?)\s+Signal\b.*:\s*(?:[^:]*\(([A-Z][A-Z0-9.-]*)\)|([A-Z][A-Z0-9.-]*))\s*-\s*[A-Z]{1,4}$/);
  if (titled) return symbolOf(titled[2] || titled[3]) === symbol ? titled[1] : null;
  const signal = headline.match(/^((?:BUY|SELL|SHORT|COVER)\s+SIGNAL(?:\s*-\s*.+?)?)\s+([A-Z][A-Z0-9.-]*)$/i);
  return signal && symbolOf(signal[2]) === symbol ? signal[1] : null;
}
function alertAction(value) {
  const phrase = text(value).toUpperCase();
  if (!phrase) return null;
  if (/\bCOVER(?:ING)?[\s-]+SOME\b/.test(phrase)) return 'COVER-SOME';
  if (/\bSELL(?:ING)?[\s-]+SOME\b/.test(phrase)) return 'SELL-SOME';
  if (/\bBUY(?:ING)?[\s-]+SOME\b/.test(phrase)) return 'BUY-SOME';
  if (/\bCOVER(?:ING)?\b|\bBUY[\s-]+TO[\s-]+COVER\b/.test(phrase)) return 'COVER';
  if (/\bSHORT(?:ING)?\b/.test(phrase)) return 'SHORT';
  if (/\bSELL(?:ING)?\b|\bEXIT\b/.test(phrase)) return 'SELL';
  if (/\bBUY(?:ING)?\b/.test(phrase)) return 'BUY';
  return null;
}
// "Cover-SOME", "selling SOME", "We'll book-SOME": an alert that books only part
// of a position. The web headline often drops it ("BUY SIGNAL - COVERING SHORT");
// the email subject and body keep it.
const SOME = /\b(?:book(?:ing)?|cover(?:ing)?|sell(?:ing)?|trim(?:ming)?)[\s-]+SOME\b/i;
const PARTIAL = { SELL: 'SELL-SOME', COVER: 'COVER-SOME' };
function reportPartial(event, action) {
  const report = event.sourceReport;
  if (!PARTIAL[action] || !report || report.sourceMessageId !== event.sourceMessageId) return action;
  return SOME.test(text(report.title)) || SOME.test(text(report.bodyText)) ? PARTIAL[action] : action;
}
// Any row of an alert message that says SOME marks the alert partial, whichever
// token the row was indexed under, unless the SOME names another ticker
// ("cover-SOME EWA" inside an EWL alert). Returns the tickers it names; null
// for an untargeted SOME.
const SOME_TARGET = new RegExp(`${SOME.source}(?:\\s+\\$?([A-Z]{2,5})\\b)?`, 'gi');
function partialAlertTargets(event) {
  if (event?.productKey !== 'real-time-alert' || !event.sourceMessageId || !['validated', 'indexed'].includes(event.qualityStatus) || untrusted(event)) return [];
  // Only an uppercase word is a ticker: "sell-SOME into strength" names none.
  return [...text(event.excerpt).matchAll(SOME_TARGET)].map(match => match[1] && /^[A-Z]{2,5}$/.test(match[1]) && !['ON', 'OF', 'IN', 'AT', 'THE', 'AND', 'NOW'].includes(match[1]) ? match[1] : null);
}
const partialFor = (marks, symbol) => Boolean(marks?.targets?.some(target => target === null || target === symbol));
function asPartial(entry) {
  const action = PARTIAL[entry.action];
  return action ? { ...entry, action, label: ALERT_LABELS[action], stance: ALERT_STANCES[action] } : entry;
}
function typedSide(event, source) {
  const side = String(event.positionSide || source?.side || source?.positionSide || '').trim().toUpperCase();
  return ['LONG', 'SHORT'].includes(side) ? side : null;
}

// Each accepted event becomes one or more { symbol, slot, entry }. Anything
// that does not name its own ticker with an explicit action is not a stance.
function stancesFromEvent(event, now) {
  if (!event || !(STANCE_PRODUCTS.has(event.productKey) || event.productKey === MANUAL_PRODUCT) || retiredStanceEvent(event) || untrusted(event)
    || !['validated', 'indexed'].includes(event.qualityStatus)
    || !['security', 'ticker', 'equity', 'etf'].includes(String(event.entityType).toLowerCase())) return [];
  const symbol = symbolOf(event.entityId);
  const date = String(event.marketDate || event.publishedAt || '').slice(0, 10);
  const at = Number.isFinite(Date.parse(event.publishedAt)) ? new Date(event.publishedAt).toISOString() : `${date}T00:00:00.000Z`;
  if (!TICKER.test(symbol) || !DATE.test(date) || Date.parse(at) > now.getTime()) return [];
  const base = { date, at, since: date, product: event.productKey, sourceUri: event.sourceUrl || (event.sourceMessageId ? `gmail://message/${event.sourceMessageId}` : null)
    || (event.productKey === MANUAL_PRODUCT && /^[a-f0-9]{64}$/.test(String(event.contentSha256)) ? `note://manual/${event.contentSha256}` : null), sourceMessageId: event.sourceMessageId || null };
  if (!base.sourceUri) return [];
  const source = parsedExcerpt(event, symbol);
  const bare = text(event.excerpt).toUpperCase() === symbol || !event.fieldPath;
  const out = (slot, stance, label, extra = {}) => ({ symbol, slot, entry: { ...base, stance, label, ...extra } });

  if (event.productKey === MANUAL_PRODUCT) {
    const products = Array.isArray(source?.products) ? source.products : [];
    if (event.eventType !== 'manual_listing' || !source) return [];
    const side = ['LONG', 'SHORT'].includes(source.side) ? source.side : null;
    const name = typeof source.name === 'string' && source.name.trim() ? { name: source.name.trim().slice(0, 80) } : {};
    const found = [];
    // A mover tagged Signal Strength that the page does not print as Long: the short list, which no email delivers.
    if (source.kind === 'movers' && products.includes('signal-strength') && side !== 'LONG') {
      found.push(out(MANUAL_SHORT_SLOT, 'SHORT', 'Daily Movers', { manual: true, product: 'signal-strength', ...name }));
    }
    if (source.kind === 'positions' && products.includes('etf-pro') && side) {
      const since = DATE.test(String(source.entryDate)) && source.entryDate <= date ? source.entryDate : date;
      found.push(out(`etf-pro:${side.toLowerCase()}`, side, 'Listed', { manual: true, product: 'etf-pro', since, ...name }));
    }
    return found;
  }

  if (event.productKey === 'signal-strength') {
    const type = event.eventType;
    if (type === 'signal_strength_membership') {
      if (!source) return [];
      const since = DATE.test(String(source.entryDate)) && source.entryDate <= date ? source.entryDate : date;
      const name = typeof source.name === 'string' && source.name.trim() ? { name: source.name.trim().slice(0, 80) } : {};
      return [out('signal-strength:long', 'LONG', 'Listed', { since, roster: true, ...name })];
    }
    if (!bare) return [];
    if (type === 'signal_strength_added') return [out('signal-strength:long', 'LONG', 'Added')];
    // The main list is bullish signals only; its removal exits a Long.
    if (type === 'signal_strength_removed') return [out('signal-strength:long', 'EXIT_LONG', 'Removed')];
    return [];
  }

  if (event.productKey === 'etf-pro') {
    // Ledger rows carry "ADD LONG" at data.changes[n]; typed mail events carry action + side.
    const change = /^data\.changes\[\d+\]$/.test(event.fieldPath || '') ? text(event.excerpt).toUpperCase().match(/^(ADD|REMOVE)\s+(LONG|SHORT)$/) : null;
    const action = change ? change[1] : String(event.action || source?.action || '').trim().toUpperCase();
    const side = change ? change[2] : typedSide(event, source);
    if (!change && !(bare || source)) return [];
    if (action === 'ADD' && side) return [out(`etf-pro:${side.toLowerCase()}`, side, `Added ${side === 'LONG' ? 'Long' : 'Short'}`)];
    if (['REMOVE', 'ROSTER-REMOVAL'].includes(action)) {
      // A removal without a stated side still applies to whichever side is held.
      return (side ? [side] : ['LONG', 'SHORT']).map(held => out(`etf-pro:${held.toLowerCase()}`, `EXIT_${held}`, `Removed ${held === 'LONG' ? 'Long' : 'Short'}`));
    }
    return [];
  }

  // Real-Time Alerts: the headline is the most specific statement of the action.
  const headline = headlineAction(source?.headline, symbol) || headlineAction(event.excerpt, symbol);
  let action = alertAction(headline) || alertAction(source?.signalPhrase) || alertAction(source?.action)
    || (bare || source ? alertAction(event.action || event.actionType) : null);
  if (!action) return [];
  action = reportPartial(event, action);
  const said = source?.headline || (headline ? text(event.excerpt).replace(/^\*+|\*+$/g, '') : '');
  return [out('real-time-alert', ALERT_STANCES[action], ALERT_LABELS[action], { action, ...(said ? { headline: said.slice(0, 240) } : {}) })];
}

// Newer market date wins; on the same date a removal or exit outranks a listing,
// since a missed exit costs more than a removal reviewed and kept. One alert
// restated at the same instant ("SELL SIGNAL MPC") keeps its explicit SOME.
const RANK = { LONG: 0, SHORT: 0, REDUCE_LONG: 1, REDUCE_SHORT: 1, EXIT_LONG: 2, EXIT_SHORT: 2 };
// One alert read two ways at the same instant: the explicit SOME wins, and "SELL SIGNAL - SHORTING X" (a Short)
// wins over its subject's bare "Sell Signal", which alone would read as selling a long.
const restated = (entry, kept) => (/SOME/.test(entry.action || '') !== /SOME/.test(kept.action || '') ? /SOME/.test(entry.action || '')
  : entry.action === 'SHORT' && kept.action === 'SELL');
function newer(slot, entry, current) {
  if (!current) return true;
  if (entry.date !== current.date) return entry.date > current.date;
  if (entry.at !== current.at) return entry.at > current.at;
  if (slot === 'real-time-alert') return restated(entry, current);
  return RANK[entry.stance] > RANK[current.stance];
}
function prune(book, today, localDay = today) {
  for (const [symbol, calls] of Object.entries(book.history || {})) {
    book.history[symbol] = calls.filter(call => !(call.manual && call.date < localDay));
    if (!book.history[symbol].length) delete book.history[symbol];
  }
  for (const [symbol, slots] of Object.entries(book.tickers)) {
    for (const [slot, entry] of Object.entries(slots)) {
      const age = days(entry.date, today);
      const expired = entry.manual ? entry.date < localDay : slot === 'real-time-alert' ? age > (EFFECTS[entry.stance].partial ? PARTIAL_RETENTION_DAYS : ALERT_RETENTION_DAYS)
        : entry.stance.startsWith('EXIT_') ? age > EXIT_RETENTION_DAYS
          : entry.roster && book.rosters[slot] && days(entry.seen || entry.date, book.rosters[slot]) > ALERT_RETENTION_DAYS;
      if (expired) delete slots[slot];
    }
    if (!Object.keys(slots).length) delete book.tickers[symbol];
  }
}
// One call per product, stance and day, newest first: a listing is dated by its entry
// and cites the first edition that listed it, and on the same day a change outranks the
// listing it starts. An alert is one call per instant, whichever way it was restated, and
// keeps its SOME.
const callDay = entry => (entry.roster ? entry.since : entry.date);
const sameCall = (slot, entry) => call => call.slot === slot
  && (slot === 'real-time-alert' ? call.at === entry.at : call.stance === entry.stance && callDay(call) === callDay(entry));
function replaces(entry, kept) {
  if (Boolean(kept.roster) !== Boolean(entry.roster)) return Boolean(kept.roster);
  if (restated(entry, kept)) return true;
  if (restated(kept, entry)) return false;
  return entry.at < kept.at || (entry.at === kept.at && (entry.sourceUri || '') < (kept.sourceUri || ''));
}
function record(book, symbol, slot, entry) {
  const calls = book.history[symbol] || (book.history[symbol] = []);
  const same = calls.findIndex(sameCall(slot, entry));
  if (same >= 0) {
    if (!replaces(entry, calls[same])) return;
    calls.splice(same, 1);
  }
  calls.push({ ...entry, slot });
  calls.sort((a, b) => callDay(b).localeCompare(callDay(a)) || b.at.localeCompare(a.at));
  calls.splice(HISTORY_LIMIT);
}
// Folding is idempotent: the same events can be replayed every scan.
function foldStanceEvents(stored, events = [], now = new Date()) {
  const book = stored?.version === STANCE_BOOK_VERSION ? JSON.parse(JSON.stringify(stored)) : emptyStanceBook();
  // History started after version 2; such a book fills it from the events it folds from now on.
  book.history ||= {};
  const before = JSON.stringify([book.rosters, book.partialAlerts, book.tickers, book.history]);
  for (const event of events) {
    const targets = partialAlertTargets(event);
    if (!targets.length) continue;
    const marks = book.partialAlerts[event.sourceMessageId] || (book.partialAlerts[event.sourceMessageId] = { date: String(event.marketDate || event.publishedAt || '').slice(0, 10), targets: [] });
    for (const target of targets) if (!marks.targets.includes(target)) marks.targets.push(target);
  }
  const localDay = newYorkDay(now);
  // Manual entries fold last, against everything the emailed products said.
  for (const event of [...events].sort((a, b) => Number(a?.productKey === MANUAL_PRODUCT) - Number(b?.productKey === MANUAL_PRODUCT))) {
    for (const { symbol, slot, entry } of stancesFromEvent(event, now)) {
      if (entry.manual) {
        const held = book.tickers[symbol] || {};
        const standingLong = held['signal-strength:long']?.stance === 'LONG' && !droppedListing(book, 'signal-strength:long', held['signal-strength:long']);
        // Not new, not today's, or against the emailed list: nothing is added.
        if (entry.date !== localDay || (held[slot] && !held[slot].manual) || (slot === MANUAL_SHORT_SLOT && standingLong)
          || (slot.startsWith('etf-pro:') && (held['etf-pro:long'] || held['etf-pro:short']) && !held[slot]?.manual)) continue;
      }
      // Every call reaches the history, even one older than its slot's latest, so folding order never matters.
      record(book, symbol, slot, entry);
      const slots = book.tickers[symbol] || (book.tickers[symbol] = {});
      const current = slots[slot];
      const dropped = current?.roster && book.rosters[slot] && (current.seen || current.date) < book.rosters[slot];
      if (entry.roster && !(book.rosters[slot] >= entry.date)) book.rosters[slot] = entry.date;
      // A repeated listing keeps its entry date and cites the latest edition that
      // still lists it. A reaffirmed listing is not a new call (see scanHoldings).
      if (current && !dropped && current.stance === entry.stance && ['LONG', 'SHORT'].includes(entry.stance) && entry.date >= current.date) {
        if (entry.roster) {
          if (entry.date > current.date) Object.assign(current, { date: entry.date, at: entry.at, sourceUri: entry.sourceUri, sourceMessageId: entry.sourceMessageId, label: 'Listed' });
          if (entry.name && !current.name) current.name = entry.name;
          Object.assign(current, { roster: true, seen: current.date, since: entry.since < current.since ? entry.since : current.since });
        }
        // The edition that adds a name also lists it; "Added" says more.
        if (entry.label === 'Added' && entry.date === current.date) Object.assign(current, { label: 'Added', since: entry.since > current.since ? current.since : entry.since });
        continue;
      }
      if (newer(slot, entry, current)) slots[slot] = entry.roster ? { ...entry, seen: entry.date } : entry;
    }
  }
  // A body row can arrive after its headline, even in a later fold.
  for (const [symbol, slots] of Object.entries(book.tickers)) {
    const alert = slots['real-time-alert'];
    if (alert && partialFor(book.partialAlerts[alert.sourceMessageId], symbol)) slots['real-time-alert'] = asPartial(alert);
  }
  for (const [symbol, calls] of Object.entries(book.history)) {
    const marked = calls.map(call => (call.slot === 'real-time-alert' && partialFor(book.partialAlerts[call.sourceMessageId], symbol) ? asPartial(call) : call));
    book.history[symbol] = [];
    for (const call of marked) record(book, symbol, call.slot, call);
  }
  const today = now.toISOString().slice(0, 10);
  for (const [message, marks] of Object.entries(book.partialAlerts)) if (days(marks.date, today) > ALERT_RETENTION_DAYS) delete book.partialAlerts[message];
  prune(book, today, localDay);
  const changed = JSON.stringify([book.rosters, book.partialAlerts, book.tickers, book.history]) !== before;
  if (changed) book.updatedAt = now.toISOString();
  return { book, changed };
}

// A listing that dropped off its latest roster without a removal is unknown, not a stance.
const droppedListing = (book, slot, entry) => Boolean(entry.roster && book?.rosters?.[slot] && (entry.seen || entry.date) < book.rosters[slot]);
// Compare every held position to its ticker's standing stances. An opposing
// stance stands unless some product supports the held side from a later date.
function scanHoldings(book, positions = []) {
  const held = new Map();
  for (const position of positions) {
    if (position.category === 'event_contract' || typeof position.quantity !== 'number') continue;
    const symbol = symbolOf(position.symbol);
    held.set(symbol, (held.get(symbol) || 0) + position.quantity);
  }
  const rows = [];
  for (const [symbol, quantity] of held) {
    if (!quantity) continue;
    const side = quantity > 0 ? 'LONG' : 'SHORT';
    const supporting = [];
    const opposing = [];
    for (const [slot, entry] of Object.entries(book?.tickers?.[symbol] || {})) {
      if (droppedListing(book, slot, entry)) continue;
      const effect = EFFECTS[entry.stance];
      const item = { ...entry, slot, productLabel: SLOT_LABELS[slot], partial: Boolean(effect?.partial) };
      if (effect?.supports === side) supporting.push(item);
      else if (effect?.opposes === side) opposing.push(item);
    }
    // Support counts from when it was established, so an unchanged listing never
    // outranks a newer change; an opposing listing stands while it is still listed.
    const latestSupport = supporting.map(item => item.since).sort().at(-1) || '';
    const standing = opposing.filter(item => !(latestSupport > item.date)).sort((a, b) => b.date.localeCompare(a.date) || a.slot.localeCompare(b.slot));
    // Earlier calls for or against the held side, newest first.
    const history = (book?.history?.[symbol] || []).filter(entry => [EFFECTS[entry.stance]?.supports, EFFECTS[entry.stance]?.opposes].includes(side))
      .map(entry => ({ ...entry, productLabel: SLOT_LABELS[entry.slot], partial: Boolean(EFFECTS[entry.stance].partial) }));
    rows.push({ symbol, side, quantity, opposing: standing, supporting, history });
  }
  return rows;
}

// History for a new book: the stance products' ledger rows for the last
// `days` calendar dates (products also publish on weekends), a few dates at a time.
const LEDGER_FIELDS = ['entityId', 'entityType', 'eventType', 'productKey', 'productLabel', 'fieldPath', 'excerpt', 'marketDate',
  'publishedAt', 'sourceUrl', 'sourceMessageId', 'qualityStatus', 'matchType', 'direction', 'eventKey', 'contentSha256'];
async function loadStanceLedger(dynamodb, { days = EXIT_RETENTION_DAYS, now = new Date(), tableName = 'ResearchEntityEventsV1', indexName = 'marketDate-index', concurrency = 6 } = {}) {
  const dates = Array.from({ length: days }, (_, index) => new Date(now.getTime() - index * DAY_MS).toISOString().slice(0, 10));
  const products = [...STANCE_PRODUCTS, MANUAL_PRODUCT];
  const names = Object.fromEntries(LEDGER_FIELDS.map((field, index) => [`#f${index}`, field]));
  const name = field => `#f${LEDGER_FIELDS.indexOf(field)}`;
  const query = async marketDate => {
    const items = [];
    let ExclusiveStartKey;
    do {
      const page = await dynamodb.query({ TableName: tableName, IndexName: indexName, KeyConditionExpression: `${name('marketDate')} = :date`,
        FilterExpression: `${name('productKey')} IN (${products.map((_, index) => `:p${index}`).join(', ')})`, ProjectionExpression: Object.keys(names).join(', '),
        ExpressionAttributeNames: names, ExpressionAttributeValues: { ':date': marketDate, ...Object.fromEntries(products.map((product, index) => [`:p${index}`, product])) },
        ...(ExclusiveStartKey ? { ExclusiveStartKey } : {}) }).promise();
      items.push(...(page.Items || []));
      ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
  };
  const events = [];
  for (let offset = 0; offset < dates.length; offset += concurrency) {
    for (const items of await Promise.all(dates.slice(offset, offset + concurrency).map(query))) events.push(...items);
  }
  return { from: dates.at(-1), through: dates[0], events };
}

const CALL_PRODUCTS = { 'signal-strength:long': 'Signal Strength', [MANUAL_SHORT_SLOT]: 'Signal Strength', 'etf-pro:long': 'ETF Pro', 'etf-pro:short': 'ETF Pro', 'real-time-alert': 'Real-Time Alert' };
// Each product call as an Action and Bias reading. Bias is the side the product
// still holds after its call: SOME keeps it; a full sell, cover or removal
// leaves no view. Nothing here infers a Trade or Trend.
function stanceCall(item) {
  const removal = item.stance.startsWith('EXIT_') && item.slot !== 'real-time-alert';
  const action = { LONG: item.action === 'BUY-SOME' ? 'ADD' : 'LONG', SHORT: 'SHORT', REDUCE_LONG: 'SELL SOME', REDUCE_SHORT: 'COVER SOME',
    EXIT_LONG: removal ? 'REMOVE' : 'SELL', EXIT_SHORT: removal ? 'REMOVE' : 'COVER' }[item.stance];
  const bias = { LONG: 'BULLISH', SHORT: 'BEARISH', REDUCE_LONG: 'BULLISH', REDUCE_SHORT: 'BEARISH', EXIT_LONG: 'NEUTRAL', EXIT_SHORT: 'NEUTRAL' }[item.stance];
  // A standing listing is dated by its entry; a change by its publication.
  return { product: CALL_PRODUCTS[item.slot], action, date: item.label === 'Listed' ? item.since : item.date, bias };
}
// Every product's call on one security: the standing ones, then the book's
// earlier calls, one row per product, action and day, newest first. Unlike
// scanHoldings this reads no held side; an Inbox card shows the calls that bear
// on the side held.
function securityCalls(book, symbol) {
  const standing = Object.entries(book?.tickers?.[symbol] || {}).filter(([slot, entry]) => !droppedListing(book, slot, entry))
    .map(([slot, entry]) => ({ ...entry, slot, standing: true }));
  const calls = new Map();
  for (const item of [...standing, ...(book?.history?.[symbol] || []).map(entry => ({ ...entry, standing: false }))]) {
    if (!EFFECTS[item.stance] || !CALL_PRODUCTS[item.slot]) continue;
    const call = stanceCall(item);
    const key = [call.product, call.action, call.date].join('|');
    if (!calls.has(key)) calls.set(key, { ...call, slot: item.slot, sourceProduct: item.product || null, sourceUri: item.sourceUri || null,
      standing: item.standing, partial: Boolean(EFFECTS[item.stance].partial) });
  }
  return [...calls.values()].sort((a, b) => b.date.localeCompare(a.date) || a.product.localeCompare(b.product));
}

module.exports = { MANUAL_PRODUCT, MANUAL_SHORT_SLOT, STANCE_BOOK_VERSION, STANCE_PRODUCTS, retiredStanceEvent, SLOT_LABELS, symbolOf, emptyStanceBook, stancesFromEvent, foldStanceEvents, scanHoldings, stanceCall, securityCalls, loadStanceLedger };
