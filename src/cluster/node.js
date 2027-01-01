// One database node: a real OS process with its own TCP port and its own file.
// It hosts the same Raft class the simulator does.
import net from 'node:net';
import { Raft } from '../core/raft.js';
import { makeRng } from '../core/rng.js';
import { frame, onFrames } from './frames.js';
import { Wal } from './wal.js';

const { id, ports, file, sabotage } = JSON.parse(process.argv[2]);
const now = () => performance.timeOrigin + performance.now();

const wal = new Wal(file);
const raft = new Raft({
  id, peers: Object.keys(ports), rng: makeRng(process.pid ^ Date.now()), now: now(), records: wal.records, sabotage,
});
wal.records = null;

let faults = { cut: [], delay: 0, loss: 0 };
let unsaved = []; // only used by the "amnesia" bug
let events = [];
let sent = [];

// --- group commit: everything that arrives in one turn of the event loop
// shares a single fsync ---
let scheduled = false;
function schedule() {
  if (scheduled) return;
  scheduled = true;
  setImmediate(flush);
}

function flush() {
  scheduled = false;
  const r = raft.ready();
  if (r.disk.length) {
    if (r.disk.some((d) => d.t === 'snap')) {
      wal.rewrite(raft.dump());
      unsaved = [];
    } else if (sabotage.amnesia) {
      unsaved.push(...r.disk);
    } else {
      wal.append(r.disk);
    }
  }
  events.push(...r.events);
  if (r.events.some((e) => e.kind === 'leader')) report();
  for (const m of r.messages) transmit(m);
  for (const { ctx, ...body } of r.replies) ctx.socket.write(frame({ client: ctx.client, seq: ctx.seq, ...body }));
}
if (sabotage.amnesia) setInterval(() => wal.append(unsaved.splice(0)), 3000);

// --- peers ---
const links = {};
function link(to) {
  if (links[to]) return links[to];
  const s = net.connect(ports[to], '127.0.0.1');
  s.setNoDelay(true);
  s.on('error', () => {});
  s.on('close', () => delete links[to]);
  return (links[to] = s);
}

// Faults are injected here, on the way out: cut links, random loss, latency.
function transmit(m) {
  const lost = faults.cut.includes(m.to) || Math.random() < faults.loss;
  const delay = faults.delay * (0.5 + Math.random() * 1.1);
  if (sent.length < 40) sent.push({ to: m.to, type: m.type, n: m.entries?.length ?? 0, ok: m.ok ?? m.granted, delay, lost, at: now() });
  if (!lost) setTimeout(() => link(m.to).write(frame(m)), delay);
}

net.createServer((socket) => {
  onFrames(socket, (m) => {
    if (m.type) {
      if (faults.cut.includes(m.from)) return;
      raft.receive(m, now());
    } else {
      raft.request(m, { socket, client: m.client, seq: m.seq }, now());
    }
    schedule();
  });
}).listen(ports[id], '127.0.0.1');

setInterval(() => {
  raft.tick(now());
  schedule();
}, 15);

// --- telemetry to the supervisor ---
function report() {
  if (!process.connected) return;
  process.send({ status: raft.status(), events, sent });
  events = [];
  sent = [];
}
setInterval(report, 60);
process.on('message', (m) => (faults = m));
process.on('disconnect', () => process.exit()); // never outlive the supervisor
