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

test('one accepted answer per set of readings; a rejected answer gets one retry and is never kept', async () => {
  let calls = 0;
  const bad = answer({ happening: 'About 83% fell.', matters: 'x' });
  const replies = [bad, bad, bad, answer({ happening: '417 fell.', matters: 'Only 44% hold.' })];
  const service = createMarketCardNoteService({ token: 'token', run: async ({ url, prompt }) => {
    assert.match(url, /token=token$/);
    assert.match(prompt, /86 \/ 417/);
    if (calls % 2 === 1) assert.match(prompt, /rejected because it cited figures that are not in the readings \(83\)/);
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

test('runs one hidden session on its own source and removes it afterwards', async () => {
  const sent = [];
  class FakeSocket extends EventEmitter {
    constructor() { super(); setImmediate(() => this.emit('open')); }
    send(raw) {
      const frame = JSON.parse(raw);
      sent.push(frame);
      const reply = result => setImmediate(() => this.emit('message', JSON.stringify({ id: frame.id, result })));
      if (frame.method === 'session.create') reply({ session_id: 'live-1', stored_session_id: 'stored-1' });
      else if (frame.method === 'prompt.submit') {
        reply({ status: 'streaming' });
        setImmediate(() => this.emit('message', JSON.stringify({ method: 'event', params: { type: 'message.complete', session_id: 'other', payload: { text: 'wrong' } } })));
        setImmediate(() => this.emit('message', JSON.stringify({ method: 'event', params: { type: 'message.complete', session_id: 'live-1', payload: { text: 'done' } } })));
      } else reply({});
    }
    close() { this.closed = true; }
  }
  assert.equal(await runHermesPrompt({ url: 'ws://test', prompt: 'hello', WebSocketImpl: FakeSocket }), 'done');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(sent.map(frame => frame.method), ['session.create', 'prompt.submit', 'session.close', 'session.delete']);
  assert.equal(sent[0].params.source, NOTE_SOURCE);
  assert.equal(sent[0].params.hidden, true);
  assert.equal(sent[3].params.session_id, 'stored-1');
});
