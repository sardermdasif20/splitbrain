import assert from 'node:assert/strict';
import test from 'node:test';
import { runSeed } from '../scripts/fuzz.js';
import { SABOTAGE } from '../src/core/arena.js';

test('150 seeds of random chaos break no promise', () => {
  for (let s = 1; s <= 150; s++) assert.deepEqual(runSeed(s).problems, [], `seed ${s}`);
});

for (const bug of Object.keys(SABOTAGE)) {
  test(`the audit catches the planted bug: ${bug}`, () => {
    for (let s = 1; s <= 200; s++) if (runSeed(s, { sabotage: bug }).problems.length) return;
    assert.fail('200 seeds and nobody noticed');
  });
}
