// Deterministic simulation: a whole cluster, its network and its disks inside
// one thread, driven by a virtual clock and one seed. Same seed, same history,
// down to the last dropped packet.
import { Arena } from './arena.js';
import { Raft, TIMING } from './raft.js';
import { makeRng } from './rng.js';

const TICK = 10;

export class World extends Arena {
  constructor({ seed = 1, snapshotEvery = 200, timing = TIMING, duplicate = 0.02, ...rest } = {}) {
    super({ rng: makeRng(seed), ...rest });
    this.seed = seed;
    this.now = 0;
    this.timing = timing;
    this.snapshotEvery = snapshotEvery;
    this.duplicate = duplicate;
    this.nodes = {};
    this.disks = {};
    this.flying = []; // binary heap by arrival time
    this.order = 0;
    this.epoch = 0;
    this.reset();
  }

  reset() {
    this.epoch++;
    this.flying = [];
    for (const id of this.ids) {
      this.disks[id] = { safe: [], volatile: [], flushAt: 0 };
      this.boot(id);
    }
  }

  boot(id) {
    this.nodes[id] = new Raft({
      id, peers: this.ids, rng: this.rng.fork(), now: this.now, records: this.disks[id].safe,
      timing: this.timing, sabotage: this.sabotage, snapshotEvery: this.snapshotEvery,
    });
  }

  kill(id) {
    this.last = { ...this.last, [id]: this.nodes[id].status() };
    this.nodes[id] = null;
    this.disks[id].volatile = []; // whatever was not flushed is gone
  }

  revive(id) {
    this.boot(id);
  }

  nodeStatus(id) {
    const n = this.nodes[id];
    if (n) return { ...n.status(), alive: true };
    return { ...this.last?.[id], id, alive: false, role: 'dead' };
  }

  // --- virtual network ---
  push(item) {
    const h = this.flying;
    item.order = this.order++;
    let i = h.push(item) - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (!before(h[i], h[up])) break;
      [h[i], h[up]] = [h[up], h[i]];
      i = up;
    }
  }

  pop() {
    const h = this.flying;
    const top = h[0];
    const end = h.pop();
    if (!h.length) return top;
    h[0] = end;
    for (let i = 0; ;) {
      let m = i;
      const l = 2 * i + 1;
      if (l < h.length && before(h[l], h[m])) m = l;
      if (l + 1 < h.length && before(h[l + 1], h[m])) m = l + 1;
      if (m === i) return top;
      [h[i], h[m]] = [h[m], h[i]];
      i = m;
    }
  }

  transmit(from, to, body, kind) {
    const lost = this.rng.chance(this.net.loss) || (kind === 'peer' && this.isCut(from, to));
    const copies = this.rng.chance(this.duplicate) ? 2 : 1;
    for (let k = 0; k < copies; k++) {
      const at = this.now + this.net.delay * this.rng.between(0.5, 1.6);
      this.push({ at, sent: this.now, from, to, body, kind, lost });
    }
  }

  clientSend(to, req) {
    this.transmit(req.client, to, req, 'request');
  }

  deliver(m) {
    if (m.lost) return;
    if (m.kind === 'reply') return this.clientReply(m.body, this.now);
    const node = this.nodes[m.to];
    if (!node || (m.kind === 'peer' && this.isCut(m.from, m.to))) return;
    if (m.kind === 'peer') node.receive(m.body, this.now);
    else node.request(m.body, { client: m.body.client, seq: m.body.seq }, this.now);
    this.drain(m.to);
  }

  // Honour the Raft contract: disk first, then the outside world.
  drain(id) {
    const node = this.nodes[id];
    const { disk, messages, replies, events } = node.ready();
    const d = this.disks[id];
    if (disk.length) {
      if (disk.some((r) => r.t === 'snap')) {
        d.safe = node.dump();
        d.volatile = [];
      } else {
        d.volatile.push(...disk);
        if (!this.sabotage.amnesia) this.flush(d);
      }
    }
    for (const e of events) this.auditor.nodeEvent(id, e, this.now);
    for (const m of messages) this.transmit(id, m.to, m, 'peer');
    for (const r of replies) {
      const { ctx, ...body } = r;
      this.transmit(id, ctx.client, { ...ctx, ...body }, 'reply');
    }
  }

  flush(d) {
    d.safe.push(...d.volatile);
    d.volatile = [];
  }

  // Advance virtual time to `t`.
  run(t) {
    while (this.now + TICK <= t) {
      const next = this.now + TICK;
      while (this.flying.length && this.flying[0].at <= next) {
        const m = this.pop();
        this.now = Math.max(this.now, m.at);
        this.deliver(m);
      }
      this.now = next;
      for (const id of this.ids) {
        const d = this.disks[id];
        if (d.volatile.length && this.now >= d.flushAt) {
          this.flush(d);
          d.flushAt = this.now + 3000;
        }
        if (!this.nodes[id]) continue;
        this.nodes[id].tick(this.now);
        this.drain(id);
      }
      this.tickClients(this.now);
    }
  }
}

function before(a, b) {
  return a.at < b.at || (a.at === b.at && a.order < b.order);
}
