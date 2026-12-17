// The Analyst's "What's happening" and "Why it matters" for an expanded daily market window.
//
// One hidden Hermes session per request, on the isolated Analyst profile, so the
// profile decides the model. The session is hidden, carries its own client
// label and is deleted afterwards; it never appears in the Analyst's chat history. The readings come
// from the dashboard and the answer may cite no figure outside them.

const { createHash, randomUUID } = require('node:crypto');
const { WebSocket } = require('ws');
const { createHermesWire, promptAccepted } = require('./hermesWire.cjs');

const NOTE_SOURCE = 'market-dashboard-card-note';
// What each window compares; the readings themselves come from the dashboard.
const SECTIONS = {
  breadth: ['Market Breadth', 'how many S&P 500 constituents take part in today\'s move (SPY holdings as the constituent universe)', 'how broad or narrow the move is'],
  leadership: ['Leadership', 'the strongest and weakest sector ETFs and the stocks adding most to and taking most from SPY', 'where the index move is coming from'],
  themes: ['Themes', 'thematic ETF proxies: software and semiconductors, then the strongest and weakest other themes', 'which parts of the market are being rotated into or out of'],
  factors: ['Factors', 'style and risk spreads between pairs of ETFs, in percentage points', 'what kind of stocks the market is paying for today'],
  movers: ['Winners & Losers', 'the largest percentage gains and declines among S&P 500 constituents', 'how extreme the single-stock moves are on each side'],
  rates: ['Rates', 'US Treasury yields, the shape of the yield curve, other countries\' 10-year yields and bond-market volatility; changes are in basis points (bp)', 'what the bond market is saying about growth, inflation and policy, and what that means for equities'],
  currency: ['Currency', 'the US dollar index, major and emerging-market currencies\' moves against the dollar, and 10-year yield gaps', 'whether the dollar move is broad and whether it looks like a risk move or a rates move'],
};
const MAX_GROUPS = 4;
const MAX_ROWS = 8;
const MODEL_TIMEOUT_MS = 90_000;
const CACHE_LIMIT = 24;

const text = (value, limit) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : '';

function normalizeRequest(body) {
  const section = text(body?.section, 40);
  if (!Object.hasOwn(SECTIONS, section)) return null;
  const groups = (Array.isArray(body?.groups) ? body.groups : []).slice(0, MAX_GROUPS).map(group => ({
    id: text(group?.id, 40),
    title: text(group?.title, 80),
    note: text(group?.note, 600),
    rows: (Array.isArray(group?.rows) ? group.rows : []).slice(0, MAX_ROWS).map(row => ({
      label: text(row?.label, 120), value: text(row?.value, 80), definition: text(row?.definition, 500),
    })).filter(row => row.label && row.value),
  })).filter(group => /^[a-z][a-z0-9-]*$/.test(group.id) && group.rows.length);
  if (!groups.length || new Set(groups.map(group => group.id)).size !== groups.length) return null;
  return { section, groups, asOf: text(body?.asOf, 60), status: text(body?.status, 20), methodology: text(body?.methodology, 900) };
}

function buildPrompt({ section, groups, asOf, status, methodology }) {
  const [name, covers, lens] = SECTIONS[section];
  const readings = groups.map(group => [
    `Category id: ${group.id}`,
    `Category: ${group.title}`,
    ...group.rows.map(row => `- ${row.label}: ${row.value}${row.definition ? ` (${row.definition})` : ''}`),
    group.note ? `Dashboard note: ${group.note}` : '',
  ].filter(Boolean).join('\n')).join('\n\n');
  return [
    `Write the explanation for the dashboard's ${name} window. It shows ${covers}.`,
    methodology ? `Method: ${methodology}` : '',
    'Use only the readings below. Do not call any tool, and do not look anything up.',
    `Readings${status ? ` (${status}${asOf ? `, ${asOf}` : ''})` : ''}:`,
    readings,
    `Read all categories together and write two short parts for a portfolio manager, one or two plain sentences each. "happening": what these readings say together about today's move. "matters": why that matters for ${lens}. Go beyond restating the dashboard notes.`,
    'Claim only what a reading states. A percentile range or a median describes the constituents at those points and between them: say nothing about the constituents above or below it, such as "even the stronger half is falling". A share above an average says nothing about the rest beyond their being at or below it. A ranked list shows only the names listed: say nothing about securities that are not in it.',
    'Rules: cite no number that is not in the readings above, and copy every number exactly as shown. A reading shown as — is unavailable; say so only if it matters. No trade advice, no forecasts, no headings, lists, or Markdown.',
    'Reply with one JSON object and nothing else, with exactly these keys: "happening", "matters".',
  ].filter(Boolean).join('\n\n');
}

const FIGURE = /\d[\d,]*(?:\.\d+)?/g;
const UNITS = [[/^\s*(?:percentage points?|pct pts?|ppts?|pp)\b/i, 'pp'], [/^\s*(?:basis points?|bps?)\b/i, 'bp'], [/^\s*(?:%|percent\b)/i, '%']];
const ROSE = /\b(?:up|rose|risen|rising|gain(?:ed|s|ing)?|add(?:ed|s|ing)?|climb(?:ed|s|ing)?|advanc(?:ed|es|ing)|rall(?:ied|ies|ying)|jump(?:ed|s|ing)?|higher)(?: by| about| around| roughly| of| a| an| another| nearly| almost)*\s*$/i;
const FELL = /\b(?:down|fell|fallen|falling|los(?:t|es|ing|s)|drop(?:ped|s|ping)?|declin(?:ed|es|ing|e)|slid|sank|slipp(?:ed|ing)|shed|lower)(?: by| about| around| roughly| of| a| an| another| nearly| almost)*\s*$/i;
const ROSE_AFTER = /^\s*(?:gain|rise|advance|rally|increase|higher)\b/i;
const FELL_AFTER = /^\s*(?:loss|fall|decline|drop|decrease|lower)\b/i;

// Each figure with the unit printed on it and its direction: its own sign, or in a sentence the
// verb beside it ("fell 1.84%"). A dash between two digits is a range, not a minus.
function figures(value, { prose = false } = {}) {
  const source = String(value);
  return [...source.matchAll(FIGURE)].map(match => {
    const before = source.slice(0, match.index);
    const after = source.slice(match.index + match[0].length);
    const unit = UNITS.find(([pattern]) => pattern.test(after));
    const rest = unit ? after.replace(unit[0], '') : after;
    const sign = before.match(/(?:^|[^\w.,)%])([+\-\u2212])\$?$/)?.[1];
    const said = !prose || sign ? null : ROSE.test(before) || ROSE_AFTER.test(rest) ? '+' : FELL.test(before) || FELL_AFTER.test(rest) ? '-' : null;
    return { token: match[0].replace(/,/g, ''), unit: unit?.[1] || null, sign: sign ? (sign === '+' ? '+' : '-') : said };
  });
}

// Every figure in the answer must be one it was given, in the unit it was given and not turned
// the other way. A figure written without a unit or a direction makes no claim about either.
function unsupportedNumbers(answer, request) {
  const given = [{ token: '500', unit: null, sign: null }, ...request.groups.flatMap(group => [
    request.methodology, group.title, group.note, ...group.rows.flatMap(row => [row.label, row.value, row.definition]),
  ]).flatMap(value => figures(value ?? ''))];
  return figures(answer, { prose: true }).filter(said => !given.some(reading => reading.token === said.token
    && (!said.unit || said.unit === reading.unit) && (!said.sign || !reading.sign || said.sign === reading.sign)))
    .map(({ token }) => token);
}

function parseAnswer(raw, request) {
  const body = String(raw || '');
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed;
  try { parsed = JSON.parse(body.slice(start, end + 1)); } catch (_) { return null; }
  const notes = {};
  for (const key of ['happening', 'matters']) {
    const note = text(parsed?.[key], 700);
    if (!note || unsupportedNumbers(note, request).length) return null;
    notes[key] = note;
  }
  return notes;
}

function runHermesPrompt({ url, prompt, WebSocketImpl = WebSocket, timeoutMs = MODEL_TIMEOUT_MS, fetchImpl }) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocketImpl(url);
    const target = new URL(url);
    const wire = createHermesWire({
      request: (method, params, limitMs) => send(method, params, limitMs),
      upstreamUrl: `${target.origin}${target.pathname}`,
      token: target.searchParams.get('token') || '',
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    const request = (method, params, limitMs) => wire.request(method, params, limitMs);
    const pending = new Map();
    let nextId = 0;
    let session = null;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Best-effort removal; the session is hidden either way.
      Promise.resolve(session ? request('session.delete', { session_id: session.stored_session_id || session.session_id }, 5_000) : null)
        .catch(() => {})
        .finally(() => { try { socket.close(); } catch (_) { /* already closed */ } });
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => finish(Object.assign(new Error('The Analyst did not answer in time.'), { code: 'CARD_NOTE_TIMEOUT' })), timeoutMs);
    function send(method, params, limitMs = 30_000) {
      const id = `card-note-${++nextId}`;
      return new Promise((done, fail) => {
        const wait = setTimeout(() => { pending.delete(id); fail(new Error(`${method} timeout`)); }, limitMs);
        pending.set(id, { done, fail, wait });
        try { socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); } catch (error) { clearTimeout(wait); pending.delete(id); fail(error); }
      });
    }
    socket.on('message', raw => {
      let frame;
      try { frame = JSON.parse(String(raw)); } catch (_) { return; }
      if (frame.id != null) {
        const entry = pending.get(frame.id);
        if (!entry) return;
        pending.delete(frame.id);
        clearTimeout(entry.wait);
        if (frame.error) entry.fail(new Error(frame.error.message || 'Hermes request failed')); else entry.done(frame.result);
        return;
      }
      const event = frame.method === 'event' ? frame.params : null;
      if (event) wire.noteEvent(event);
      if (!event || !session || event.session_id !== session.session_id) return;
      if (event.type === 'message.complete') finish(null, String(event.payload?.text || ''));
      if (event.type === 'error') finish(new Error(event.payload?.message || 'The Analyst turn failed.'));
    });
    socket.on('error', error => finish(error));
    socket.on('close', () => finish(new Error('The Analyst connection closed.')));
    socket.on('open', async () => {
      try {
        session = await request('session.create', {
          // Hermes reopens a session whose title already exists, so each note has its own.
          source: NOTE_SOURCE, title: `Market card note ${randomUUID()}`, follow_profile_config: true, hidden: true,
        });
        if (!session?.session_id) throw new Error('The Analyst session could not be created.');
        const accepted = await request('prompt.submit', { session_id: session.session_id, text: prompt });
        if (!promptAccepted(accepted)) throw new Error('The Analyst did not start the turn.');
      } catch (error) { finish(error); }
    });
  });
}

function createMarketCardNoteService({
  upstreamUrl = process.env.ANALYST_HERMES_URL || 'ws://127.0.0.1:9121/api/ws',
  token = process.env.HERMES_DASHBOARD_SESSION_TOKEN || '',
  run = runHermesPrompt,
  now = () => Date.now(),
} = {}) {
  const cache = new Map();
  const inflight = new Map();
  async function explain(body) {
    const request = normalizeRequest(body);
    if (!request) throw Object.assign(new Error('Unsupported card note request.'), { statusCode: 400, code: 'CARD_NOTE_INVALID' });
    if (!token) throw Object.assign(new Error('The Analyst is not available.'), { statusCode: 503, code: 'CARD_NOTE_UNAVAILABLE' });
    const key = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    if (cache.has(key)) return { ...cache.get(key), cached: true };
    if (!inflight.has(key)) {
      inflight.set(key, (async () => {
        const startedAt = now();
        const url = `${upstreamUrl}${upstreamUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
        const prompt = buildPrompt(request);
        const first = await run({ url, prompt });
        let notes = parseAnswer(first, request);
        if (!notes) {
          // One more try, naming what was wrong: usually a figure worked out from the readings.
          const stray = [...new Set(unsupportedNumbers(first, request))].slice(0, 8);
          notes = parseAnswer(await run({ url, prompt: `${prompt}\n\nYour previous answer was rejected${stray.length ? ` because it cited figures that are not in the readings (${stray.join(', ')}), or gave one the wrong sign or unit` : ' because it was not the JSON object asked for'}. Do not calculate new figures such as differences, sums, counts or averages. Answer again.` }), request);
        }
        if (!notes) throw Object.assign(new Error('The Analyst answer did not match the readings.'), { statusCode: 502, code: 'CARD_NOTE_REJECTED' });
        const result = { section: request.section, notes, writtenAt: new Date(now()).toISOString(), elapsedMs: now() - startedAt };
        cache.set(key, result);
        if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
        return result;
      })().finally(() => inflight.delete(key)));
    }
    return { ...(await inflight.get(key)), cached: false };
  }
  return { explain };
}

module.exports = { createMarketCardNoteService, normalizeRequest, buildPrompt, parseAnswer, unsupportedNumbers, runHermesPrompt, NOTE_SOURCE };
