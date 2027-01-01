import assert from 'node:assert/strict';
import test from 'node:test';
import { runSeed } from '../scripts/fuzz.js';
import { KV } from '../src/core/kv.js';
import { Raft, replay } from '../src/core/raft.js';
import { makeRng } from '../src/core/rng.js';
import { World } from '../src/core/world.js';

const quiet = (opts) => {
  const w = new World({ seed: 11, ...opts });
  w.run(2000);
  return w;
};
const ask = (w, op, wait = 8000) => {
  let answer;
  w.you.queue.push({ op, done: (r) => (answer = r) });
  for (const end = w.now + wait; !answer && w.now < end;) w.run(w.now + 20);
  return answer;
};

test('a healthy cluster elects exactly one leader and serves reads and writes', () => {
  const w = quiet({ clients: 0 });
  assert.equal(w.ids.filter((id) => w.nodes[id].role === 'leader').length, 1);
  assert.deepEqual(ask(w, { op: 'put', key: 'x', value: 5 }).result, { ok: true });
  assert.deepEqual(ask(w, { op: 'get', key: 'x' }).result, { value: 5 });
  assert.deepEqual(ask(w, { op: 'cas', key: 'x', expect: 4, value: 9 }).result, { ok: false });
  assert.deepEqual(ask(w, { op: 'cas', key: 'x', expect: 5, value: 9 }).result, { ok: true });
  assert.deepEqual(ask(w, { op: 'del', key: 'x' }).result, { ok: true });
  assert.deepEqual(ask(w, { op: 'get', key: 'x' }).result, { value: null });
});

test('incr counts from zero and leaves text alone', () => {
  const w = quiet({ clients: 0 });
  assert.deepEqual(ask(w, { op: 'incr', key: 'n' }).result, { ok: true, value: 1 });
  assert.deepEqual(ask(w, { op: 'incr', key: 'n' }).result, { ok: true, value: 2 });
  ask(w, { op: 'put', key: 'city', value: 'Tokyo' });
  assert.deepEqual(ask(w, { op: 'incr', key: 'city' }).result, { ok: false });
  assert.deepEqual(ask(w, { op: 'get', key: 'city' }).result, { value: 'Tokyo' });
});

test('a resent incr counts once', () => {
  const kv = new KV();
  const cmd = { op: 'incr', key: 'n', client: 'a', seq: 1 };
  assert.deepEqual(kv.apply(cmd), { ok: true, value: 1 });
  assert.deepEqual(kv.apply(cmd), { ok: true, value: 1 }, 'same answer as the first time');
  assert.equal(kv.get('n'), 1);
  assert.deepEqual(kv.apply({ ...cmd, seq: 2 }), { ok: true, value: 2 });
});

// After a timeout nobody can know whether the increment landed. So the count must
// be at least every confirmed one, and at most those plus the unknown ones.
function countOnBadNetwork(seed, sabotage) {
  const w = new World({ seed, clients: 0, sabotage });
  w.run(2000);
  w.act('loss', 0.33);
  let confirmed = 0;
  let unknown = 0;
  for (let i = 0; i < 25; i++) {
    const r = ask(w, { op: 'incr', key: 'n' });
    if (!r?.result) {
      unknown++;
      continue;
    }
    confirmed++;
    if (r.result.value < confirmed || r.result.value > confirmed + unknown) return false;
  }
  return confirmed > 0;
}

test('no increment is lost or doubled on a network that drops a third of all messages', () => {
  const seeds = Array.from({ length: 20 }, (_, i) => i + 1);
  for (const s of seeds) assert.ok(countOnBadNetwork(s), `seed ${s}`);
  assert.ok(seeds.some((s) => !countOnBadNetwork(s, { no_dedupe: true })), 'and the planted bug does get caught');
});

test('confirmed data survives killing every node at once', () => {
  const w = quiet({ clients: 0 });
  ask(w, { op: 'put', key: 'x', value: 'still here' });
  w.act('killAll');
  w.run(w.now + 1000);
  w.act('reviveAll');
  assert.deepEqual(ask(w, { op: 'get', key: 'x' }).result, { value: 'still here' });
});

test('a leader trapped in the minority confirms nothing, and the majority moves on', () => {
  const w = quiet({ clients: 0 });
  const old = w.leaderId();
  w.act('splitBrain');
  const before = w.nodes[old].commit;
  w.run(w.now + 3000);
  assert.notEqual(w.leaderId(), old);
  assert.equal(w.nodes[old].role === 'leader', false, 'the old leader stepped down by itself');
  assert.equal(w.nodes[old].commit, before);
  assert.deepEqual(ask(w, { op: 'put', key: 'x', value: 1 }).result, { ok: true });
});

test('without a majority the cluster refuses to answer rather than guess', () => {
  const w = quiet({ clients: 0 });
  w.act('shatter');
  assert.deepEqual(ask(w, { op: 'get', key: 'x' }), { error: 'timeout' });
});

test('pre-vote: an isolated node does not inflate its term', () => {
  const w = quiet({ clients: 0 });
  const loner = w.ids.find((id) => id !== w.leaderId());
  const term = w.nodes[loner].term;
  w.cutBetween([loner]);
  w.run(w.now + 20000);
  assert.equal(w.nodes[loner].term, term);
});

test('a node that missed the compacted log catches up from a snapshot', () => {
  const w = quiet({ snapshotEvery: 20 });
  const lagging = w.ids.find((id) => id !== w.leaderId());
  w.act('kill', lagging);
  w.run(w.now + 15000);
  w.act('revive', lagging);
  w.run(w.now + 2000);
  assert.ok(w.feed.some((e) => e.kind === 'snapshot'));
  assert.ok(w.nodes[lagging].commit > 40);
});

test('disk records replay to the same state, before and after compaction', () => {
  const n = new Raft({ id: 'a', peers: ['a'], rng: makeRng(1), snapshotEvery: 7 });
  const disk = [];
  n.tick(1e6);
  for (let i = 1; i <= 30; i++) {
    n.request({ client: 'c', seq: i, op: 'put', key: `k${i % 3}`, value: i }, {}, 1e6 + i);
    const { disk: recs } = n.ready();
    disk.push(...recs);
  }
  for (const s of [replay(disk), replay(n.dump())]) {
    assert.deepEqual(s, { term: n.term, votedFor: 'a', snap: n.snap, log: n.log });
  }
});

test('the same seed replays the same history', () => {
  const a = runSeed(99).world;
  const b = runSeed(99).world;
  assert.deepEqual(a.view(), b.view());
});
