import assert from 'node:assert/strict';
import { test } from 'node:test';

import { drawSurprise, isDue } from './surprise.ts';

const DAY = 24 * 60 * 60 * 1000;
const config = { phrases: ['Kaixo'], minDays: 7, maxDays: 21 };

test('is due the first time, and then only once the wait is over', () => {
  assert.equal(isDue(null, 0), true);
  assert.equal(isDue({ nextAt: 100, last: 'heart' }, 99), false);
  assert.equal(isDue({ nextAt: 100, last: 'heart' }, 100), true);
});

test('waits between the minimum and the maximum number of days', () => {
  assert.equal(drawSurprise(config, undefined, 0, () => 0).state.nextAt, 7 * DAY);
  const { nextAt } = drawSurprise(config, undefined, 0, () => 0.999).state;
  assert.ok(nextAt > 20 * DAY && nextAt < 21 * DAY);
});

test('can show every option, but never the same twice in a row', () => {
  const seen = new Set<string>();
  let last: string | undefined;
  for (let i = 0; i < 500; i++) {
    const { state } = drawSurprise(config, last, 0);
    assert.notEqual(state.last, last);
    last = state.last;
    seen.add(last);
  }
  assert.deepEqual([...seen].sort(), ['heart', 'phrase:Kaixo', 'robin']);
});
