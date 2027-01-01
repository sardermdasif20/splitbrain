// A client session. It has one operation in flight at a time, resends with the
// same sequence number until answered, and gives up after a while.
export class Client {
  constructor({ name, rng, nodes, nextOp = null, think = [40, 220], timeout = 500, giveUp = 4000, send, audit }) {
    Object.assign(this, { base: name, name, rng, nodes, nextOp, think, timeout, giveUp, send, audit });
    this.session = 0;
    this.seq = 0;
    this.current = null;
    this.queue = []; // operations typed in by a human
    this.nextAt = 0;
    this.target = rng.pick(nodes);
  }

  tick(now) {
    const c = this.current;
    if (!c) {
      const manual = this.queue.shift();
      if (manual) this.begin(manual.op, now, manual.done);
      else if (this.nextOp && now >= this.nextAt) this.begin(this.nextOp(this.name), now);
      return;
    }
    if (now - c.start > this.giveUp) {
      this.audit.abandon(c.id, now);
      this.current = null;
      this.nextAt = now;
      // The old session may still have a write in flight. Never reuse it.
      this.name = `${this.base}.${++this.session}`;
      this.seq = 0;
      c.done?.({ error: 'timeout' });
    } else if (now >= c.retryAt) {
      if (c.waiting) this.target = this.rng.pick(this.nodes); // that node never answered
      this.attempt(now);
    }
  }

  begin(op, now, done) {
    this.seq++;
    this.current = { op, start: now, done, id: this.audit.invoke(op, this.name, now), attempts: 0 };
    this.attempt(now);
  }

  attempt(now) {
    const c = this.current;
    c.attempts++;
    c.waiting = true;
    c.retryAt = now + this.timeout;
    this.send(this.target, { client: this.name, seq: this.seq, ...c.op });
  }

  reply(r, now) {
    const c = this.current;
    if (!c || r.client !== this.name || r.seq !== this.seq) return;
    if (r.error) {
      this.target = r.leader && r.leader !== this.target ? r.leader : this.rng.pick(this.nodes);
      c.waiting = false;
      c.retryAt = now + this.rng.between(20, 80);
      return;
    }
    this.current = null;
    this.nextAt = now + this.rng.between(...this.think);
    this.audit.complete(c.id, r.result, now);
    c.done?.({ result: r.result });
  }
}
