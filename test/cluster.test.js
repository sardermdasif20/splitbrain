// The same guarantees, with real processes, real sockets and real files.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Cluster, serve } from '../src/cluster/supervisor.js';
import { Wal } from '../src/cluster/wal.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'splitbrain-'));

test('the WAL drops a torn last record and keeps the rest', () => {
  const file = path.join(tmp(), 'a.wal');
  const w = new Wal(file);
  w.append([{ t: 'hard', term: 1 }, { t: 'hard', term: 2 }]);
  w.close();
  fs.appendFileSync(file, 'deadbeef {"t":"hard","te');
  const again = new Wal(file);
  assert.deepEqual(again.records.map((r) => r.term), [1, 2]);
  again.append([{ t: 'hard', term: 3 }]);
  again.close();
  const last = new Wal(file);
  assert.deepEqual(last.records.map((r) => r.term), [1, 2, 3]);
  last.close();
});

test('five real processes survive kill -9, a split and a full blackout', { timeout: 45000 }, async (t) => {
  const c = new Cluster({ basePort: 17101, dir: path.join(tmp(), 'data') });
  const server = serve(c, 17100);
  t.after(() => {
    c.close();
    server.closeAllConnections();
    server.close();
  });
  c.act('delay', 5);
  const url = 'http://localhost:17100/kv/greeting';
  const until = async (what, cond) => {
    for (let i = 0; i < 200; i++) {
      if (await cond()) return;
      await sleep(50);
    }
    assert.fail(`timed out: ${what}`);
  };
  const put = async (v) => (await fetch(url, { method: 'PUT', body: v })).status === 200;
  const get = async () => (await (await fetch(url)).json()).value;

  await until('first write', () => put('hello'));
  assert.equal(await get(), 'hello');

  const hit = async () => (await fetch('http://localhost:17100/kv/hits', { method: 'POST' })).json();
  assert.deepEqual(await hit(), { ok: true, value: 1 });
  assert.deepEqual(await hit(), { ok: true, value: 2 });

  const first = c.leaderId();
  c.act('killLeader');
  await until('a new leader', () => c.leaderId() && c.leaderId() !== first);
  await until('read after failover', async () => (await get()) === 'hello');

  c.act('heal');
  c.act('splitBrain');
  await until('write in the majority', () => put('split'));
  c.act('heal');

  c.act('killAll');
  await sleep(300);
  c.act('reviveAll');
  await until('read after blackout', async () => (await get()) === 'split');

  await until('some traffic', () => c.auditor.done > 100);
  assert.deepEqual(c.auditor.violations, []);

  const evil = await fetch('http://localhost:17100/act', {
    method: 'POST', headers: { origin: 'https://evil.example' }, body: '{"name":"killAll"}',
  });
  assert.equal(evil.status, 403);
});
