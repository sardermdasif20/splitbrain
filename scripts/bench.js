// Throughput and latency of the real cluster: five processes, real sockets,
// fsync before every acknowledgement, no artificial delay.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { frame, onFrames } from '../src/cluster/frames.js';
import { Cluster } from '../src/cluster/supervisor.js';

const SECONDS = 4;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'splitbrain-bench-'));
const c = new Cluster({ basePort: 18101, clients: 0, dir: path.join(dir, 'data') });
c.act('delay', 5);
c.net.delay = 0;
c.changed();
while (!c.leaderId()) await sleep(50);
await sleep(500);

async function run(label, sessions, makeOp) {
  const socket = net.connect(c.ports[c.leaderId()], '127.0.0.1');
  const times = [];
  const state = new Map();
  let stop = false;
  const next = (client) => {
    if (stop) return;
    const s = state.get(client);
    s.seq++;
    s.at = performance.now();
    socket.write(frame({ client, seq: s.seq, ...makeOp(s.seq) }));
  };
  onFrames(socket, (r) => {
    if (r.error) throw new Error(`leader changed during the benchmark: ${r.error}`);
    times.push(performance.now() - state.get(r.client).at);
    next(r.client);
  });
  for (let i = 0; i < sessions; i++) {
    state.set(`${label}${i}`, { seq: 0, at: 0 });
    next(`${label}${i}`);
  }
  await sleep(SECONDS * 1000);
  stop = true;
  await sleep(200);
  socket.destroy();
  times.sort((a, b) => a - b);
  const q = (p) => times[Math.floor(times.length * p)].toFixed(1);
  console.log(`${label.padEnd(7)} ${String(sessions).padStart(3)} clients  ${Math.round(times.length / SECONDS).toLocaleString('en').padStart(7)} ops/s   p50 ${q(0.5)} ms   p99 ${q(0.99)} ms`);
}

const put = (n) => ({ op: 'put', key: `k${n % 100}`, value: n });
const get = (n) => ({ op: 'get', key: `k${n % 100}` });
await run('writes', 1, put);
await run('writes', 64, put);
await run('reads', 64, get);
c.close();
await sleep(300);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
