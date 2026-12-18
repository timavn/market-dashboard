const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createMarketCardNoteService, normalizeRequest, buildPrompt, parseAnswer, unsupportedNumbers, runHermesPrompt, NOTE_SOURCE } = require('./marketCardNote.cjs');

const body = (overrides = {}) => ({
  section: 'breadth', status: 'DELAYED', asOf: '2026-12-10T18:06:00Z',
  groups: [
    { id: 'participation', title: 'Participation', note: 'Decliners outnumber advancers.', rows: [
      { label: 'Advancing / declining', value: '86 / 417', definition: '503 / 503 verified constituents. Unchanged: 0.' },
      { label: 'Median constituent return', value: '-1.84%', definition: 'Equal weight.' },
    ] },
    { id: 'trend', title: 'Trend confirmation', note: '', rows: [
      { label: 'Above 50D average', value: '44%', definition: '' },
      { label: 'Above 200D average', value: '52%', definition: '' },
    ] },
  ],
  ...overrides,
});
const answer = notes => JSON.stringify(notes);

test('accepts only the six daily windows with bounded, well-formed groups', () => {
  assert.equal(normalizeRequest(body({ section: 'portfolio' })), null);
  assert.equal(normalizeRequest(body({ section: 'constructor' })), null);
  assert.match(buildPrompt(normalizeRequest(body({ section: 'leadership', methodology: 'SPY proxy.' }))), /Leadership window[\s\S]*Method: SPY proxy\./);
  assert.equal(normalizeRequest(body({ groups: [] })), null);
  assert.equal(normalizeRequest({ section: 'breadth', groups: [{ id: 'Bad Id', rows: [{ label: 'a', value: 'b' }] }] }), null);
  const request = normalizeRequest(body());
  assert.deepEqual(request.groups.map(group => group.id), ['participation', 'trend']);
  const prompt = buildPrompt(request);
  assert.match(prompt, /Advancing \/ declining: 86 \/ 417/);
  assert.match(prompt, /Do not call any tool/);
  assert.match(prompt, /"happening", "matters"/);
});

test('rejects an answer citing a figure outside the readings or missing a category', () => {
  const request = normalizeRequest(body());
  assert.deepEqual(unsupportedNumbers('417 of the S&P 500 fell; 44% hold the 50-day.', request), []);
  assert.deepEqual(unsupportedNumbers('About 83% fell.', request), ['83']);
  assert.equal(parseAnswer(answer({ happening: 'About 83% fell.', matters: 'Only 44% hold.' }), request), null);
  assert.equal(parseAnswer(answer({ happening: '417 fell.' }), request), null);
  assert.equal(parseAnswer('not json', request), null);
  assert.deepEqual(parseAnswer(`Here it is:\n${answer({ happening: '417 fell against 86.', matters: 'Only 44% hold.' })}`, request),
    { happening: '417 fell against 86.', matters: 'Only 44% hold.' });
});

test('a figure keeps the sign and the unit it was given', () => {
  const request = normalizeRequest(body({ groups: [{ id: 'mixed', title: 'Mixed', note: 'Range 25\u201375.', rows: [
    { label: 'Median return', value: '-1.84%' }, { label: 'Growth vs value', value: '+0.52 pp' }, { label: '10-year yield', value: '4.31%', definition: '+3.2 bp today' },
    { label: 'Above 50D average', value: '44%' } ] }] }));
  const rejected = text => unsupportedNumbers(text, request);
  for (const text of ['+1.84%', 'The median stock rose 1.84%.', 'A 1.84% gain.', 'up by about 1.84%']) assert.deepEqual(rejected(text), ['1.84'], text);
  for (const text of ['1.84 bp', 'fell 1.84 basis points', '1.84 percentage points']) assert.deepEqual(rejected(text), ['1.84'], text);
  assert.deepEqual(rejected('500% of it'), ['500']);
  assert.deepEqual(rejected('Yields fell 3.2 bp.'), ['3.2']);
  assert.deepEqual(rejected('Growth leads by 0.52%.'), ['0.52']);
  for (const text of ['-1.84%', '\u22121.84%', 'The median stock fell 1.84%.', 'a 1.84% decline', 'down 1.84 percent', 'The S&P 500 fell.', 'Growth leads by 0.52 percentage points.',
    'The 10-year rose 3.2 basis points to 4.31%.', 'Breadth fell to 44%.', 'between 25 and 75', '25-75', 'a 1.84% move', 'the 50-day average']) assert.deepEqual(rejected(text), [], text);
});

test('one accepted answer per set of readings; a rejected answer gets one retry and is never kept', async () => {
  let calls = 0;
  const bad = answer({ happening: 'About 83% fell.', matters: 'x' });
  const replies = [bad, bad, bad, answer({ happening: '417 fell.', matters: 'Only 44% hold.' })];
  const service = createMarketCardNoteService({ token: 'token', run: async ({ url, prompt }) => {
    assert.match(url, /token=token$/);
    assert.match(prompt, /86 \/ 417/);
    if (calls % 2 === 1) assert.match(prompt, /rejected because it cited figures that are not in the readings \(83\), or gave one the wrong sign or unit/);
    return replies[calls++];
  } });
  await assert.rejects(service.explain(body()), { code: 'CARD_NOTE_REJECTED', statusCode: 502 });
  const [first, second] = await Promise.all([service.explain(body()), service.explain(body())]);
  assert.equal(calls, 4);
  assert.equal(first.notes.matters, 'Only 44% hold.');
  assert.deepEqual(second.notes, first.notes);
  assert.equal((await service.explain(body())).cached, true);
  assert.equal(calls, 4);
  await assert.rejects(service.explain(body({ section: 'portfolio' })), { statusCode: 400 });
  await assert.rejects(createMarketCardNoteService({ token: '' }).explain(body()), { statusCode: 503 });
});

test('runs one hidden session under its own client label and removes it afterwards', async () => {
  const sent = [];
  const web = [];
  class FakeSocket extends EventEmitter {
    constructor() { super(); setImmediate(() => this.emit('open')); }
    send(raw) {
      const frame = JSON.parse(raw);
      sent.push(frame);
      const reply = result => setImmediate(() => this.emit('message', JSON.stringify({ id: frame.id, result })));
      if (frame.method === 'session.create') reply({ session_id: 'live-1', stored_session_id: 'stored-1', execution_generation: 0 });
      else if (frame.method === 'prompt.submit') {
        // The pinned Hermes accepts a prompt as queued.
        reply({ status: 'queued' });
        setImmediate(() => this.emit('message', JSON.stringify({ method: 'event', params: { type: 'message.complete', session_id: 'other', payload: { text: 'wrong' } } })));
        setImmediate(() => this.emit('message', JSON.stringify({ method: 'event', params: { type: 'message.complete', session_id: 'live-1', execution_generation: 1, payload: { text: 'done' } } })));
      } else reply({});
    }
    close() { this.closed = true; }
  }
  const fetchImpl = async (url, options = {}) => {
    web.push([options.method, url.replace(/request_id=[^&]+/, 'request_id=x')]);
    return { ok: true, status: 200, json: async () => ({ exists: true, runtime_revision: 3, runtime_generation: 1 }) };
  };
  assert.equal(await runHermesPrompt({ url: 'ws://test/api/ws?token=t', prompt: 'hello', WebSocketImpl: FakeSocket, fetchImpl }), 'done');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(sent.map(frame => frame.method), ['session.create', 'prompt.submit']);
  // Hermes accepts only its own source names; the note's name travels as the client label.
  assert.equal(sent[0].params.source, 'tool');
  assert.equal(sent[0].params.client.name, NOTE_SOURCE);
  assert.equal(sent[0].params.hidden, true);
  assert.equal('close_on_disconnect' in sent[0].params, false);
  assert.match(sent[0].params.title, /^Market card note [0-9a-f-]{36}$/);
  assert.equal(typeof sent[1].params.submission_id, 'string');
  // The session is deleted over the web route with its current revision and generation.
  assert.deepEqual(web, [
    ['GET', 'http://test/api/sessions/stored-1/mutation-snapshot'],
    ['DELETE', 'http://test/api/sessions/stored-1?request_id=x&expected_revision=3&expected_generation=1'],
  ]);
});
