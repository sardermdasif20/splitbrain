// The checker is the judge, so it gets judged first: against a brute-force
// search over every possible ordering, on thousands of small random histories.
import assert from 'node:assert/strict';
import test from 'node:test';
import { LinearizabilityChecker, observed } from '../src/core/linearizability.js';
import { makeRng } from '../src/core/rng.js';

function apply(state, op) {
  if (op.op === 'get') return [state, state];
  if (op.op === 'put') return [op.value, true];
  if (op.op === 'del') return [null, true];
  if (op.op === 'incr') return typeof (state ?? 0) === 'number' ? [(state ?? 0) + 1, (state ?? 0) + 1] : [state, false];
  return state === op.expect ? [op.value, true] : [state, false];
}

// ops: { op, start, end (Infinity = never answered), result }
function bruteForce(ops, state = null) {
  if (ops.every((o) => o.end === Infinity)) return true;
  const firstEnd = Math.min(...ops.map((o) => o.end));
  return ops.some((o, i) => {
    if (o.start > firstEnd) return false;
    const [next, res] = apply(state, o.op);
    if (o.end !== Infinity && res !== o.result) return false;
    return bruteForce(ops.filter((_, j) => j !== i), next);
  });
}

function answer({ op, result }) {
  if (op.op === 'get') return { value: result };
  if (op.op === 'incr') return result === false ? { ok: false } : { ok: true, value: result };
  return { ok: result };
}

function online(ops) {
  const c = new LinearizabilityChecker();
  const events = ops.flatMap((o, id) => [
    { at: o.start, run: () => c.invoke(id, o.op, 'c', o.start) },
    o.end === Infinity
      ? { at: o.quit, run: () => c.abandon(id) }
      : { at: o.end, run: () => c.complete(id, answer(o), o.end) },
  ]);
  events.sort((a, b) => a.at - b.at);
  return events.every((e) => !e.run());
}

test('agrees with brute force on random histories', () => {
  const r = makeRng(7);
  const verdicts = { true: 0, false: 0 };
  for (let n = 0; n < 8000; n++) {
    const ops = Array.from({ length: 2 + r.int(5) }, () => {
      const kind = r.pick(['get', 'get', 'put', 'cas', 'del', 'incr']);
      const op = { op: kind, key: 'k', value: r.int(3), expect: r.pick([null, 0, 1, 2]) };
      const start = r.next();
      const stop = start + r.next() * 0.5;
      const lost = r.chance(0.2);
      const result = kind === 'get' ? r.pick([null, 0, 1, 2]) : kind === 'cas' ? r.chance(0.5) : kind === 'incr' ? 1 + r.int(4) : true;
      return { op, start, end: lost ? Infinity : stop, quit: stop, result };
    });
    const expected = bruteForce(ops);
    verdicts[expected]++;
    assert.equal(online(ops), expected, JSON.stringify(ops));
  }
  assert.ok(verdicts.true > 500 && verdicts.false > 500, 'both verdicts are exercised');
});

test('a stale read is caught and explained', () => {
  const c = new LinearizabilityChecker();
  c.invoke(1, { op: 'put', key: 'x', value: 1 }, 'a', 0);
  c.complete(1, { ok: true }, 1);
  c.invoke(2, { op: 'put', key: 'x', value: 2 }, 'a', 2);
  c.complete(2, { ok: true }, 3);
  c.invoke(3, { op: 'get', key: 'x' }, 'b', 4);
  const bad = c.complete(3, { value: 1 }, 5);
  assert.deepEqual(bad.possible, [2]);
  assert.equal(observed({ op: 'get' }, {}), null);
});

test('a counter that moves twice for one request is caught', () => {
  const c = new LinearizabilityChecker();
  c.invoke(1, { op: 'incr', key: 'n' }, 'a', 0);
  assert.equal(c.complete(1, { ok: true, value: 1 }, 1), null);
  c.invoke(2, { op: 'incr', key: 'n' }, 'b', 2);
  assert.deepEqual(c.complete(2, { ok: true, value: 3 }, 3).possible, [1]);
});
