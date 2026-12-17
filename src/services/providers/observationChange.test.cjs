const assert = require('node:assert/strict');
const test = require('node:test');
const { changeFromPrevious } = require('./observationChange.cjs');

test('a change is measured from the observation before it', () => {
  assert.deepEqual(changeFromPrevious(4.1, 4), { change: '0.10', changePercent: '2.50' });
  assert.deepEqual(changeFromPrevious('104.5', '105'), { change: '-0.50', changePercent: '-0.48' });
  assert.deepEqual(changeFromPrevious(4, 4), { change: '0.00', changePercent: '0.00' });
  // A negative spread that widens is a fall, not a blank or a gain.
  assert.deepEqual(changeFromPrevious(-0.5, -0.4), { change: '-0.10', changePercent: '-25.00' });
});

test('with no earlier observation there is no change, never 0.00%', () => {
  for (const previous of [undefined, null, '', '.', NaN]) {
    assert.deepEqual(changeFromPrevious(4.1, previous), { change: null, changePercent: null });
  }
  assert.deepEqual(changeFromPrevious(4.1, 0), { change: '4.10', changePercent: null });
});
