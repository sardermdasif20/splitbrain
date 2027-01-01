// Watches a cluster from the outside and records every broken promise.
import { LinearizabilityChecker } from './linearizability.js';

const show = (v) => (v === null ? 'nothing' : String(v));

export function describe(op, result) {
  if (op.op === 'get') return `get ${op.key} → ${show(result)}`;
  if (op.op === 'cas') return `cas ${op.key}: ${show(op.expect)} → ${op.value} (${result ? 'swapped' : 'refused'})`;
  if (op.op === 'incr') return `incr ${op.key} → ${result === false ? 'refused' : result}`;
  return op.op === 'del' ? `del ${op.key}` : `put ${op.key} = ${op.value}`;
}

export class Auditor {
  constructor({ onEvent = () => {} } = {}) {
    this.onEvent = onEvent;
    this.checker = new LinearizabilityChecker();
    this.leaders = new Map(); // term -> node
    this.applied = new Map(); // index -> signature
    this.violations = [];
    this.nextId = 1;
    this.done = 0;
    this.gaveUp = 0;
    this.buckets = new Map(); // second -> completed ops
    this.latencies = [];
    this.lastDone = 0;
    this.broken = new Set();
  }

  violation(kind, text, extra = {}) {
    // One report per broken promise is enough to act on; the rest is noise.
    if (this.violations.length < 50) this.violations.push({ kind, text, ...extra });
    if (!this.broken.has(kind)) this.onEvent('violation', text, extra.now);
    this.broken.add(kind);
  }

  // --- what the nodes did ---
  nodeEvent(id, e, now) {
    if (e.kind === 'leader') {
      const other = this.leaders.get(e.term);
      if (other && other !== id) {
        this.violation('two-leaders', `${other} and ${id} were both elected leader in term ${e.term}.`, { now });
      }
      this.leaders.set(e.term, id);
      this.onEvent('leader', `${id} won the election for term ${e.term}`, now);
    } else if (e.kind === 'apply') {
      const sig = `${e.term}:${e.sig}`;
      const other = this.applied.get(e.index);
      if (other === undefined) {
        this.applied.set(e.index, sig);
        this.applied.delete(e.index - 5000);
      } else if (other !== sig) {
        this.violation('diverged', `${id} applied a different command at log position ${e.index} than another node did.`, { now });
      }
    } else if (e.kind === 'overwrite') {
      this.violation('overwrite', `${id} was told to erase entry ${e.index}, which it had already committed.`, { now });
    } else if (e.kind === 'stepdown') {
      this.onEvent('stepdown', `${id} stepped down`, now);
    } else if (e.kind === 'snapshot') {
      this.onEvent('snapshot', `${id} was too far behind and received a full snapshot`, now);
    }
  }

  // --- what the clients saw ---
  invoke(op, client, now) {
    const id = this.nextId++;
    this.checker.invoke(id, op, client, now);
    return id;
  }

  complete(id, result, now) {
    this.latencies.push(now - this.checker.ops.get(id).start);
    if (this.latencies.length > 400) this.latencies.shift();
    this.done++;
    this.lastDone = now;
    const second = Math.floor(now / 1000);
    this.buckets.set(second, (this.buckets.get(second) ?? 0) + 1);
    this.buckets.delete(second - 180);
    const bad = this.checker.complete(id, result, now);
    if (!bad) return;
    const allowed = bad.possible.map(show).join(' or ');
    const text = bad.op.op === 'get'
      ? `Client ${bad.client} read ${bad.op.key} and got ${show(bad.result)}. The only values it could hold were ${allowed}.`
      : `Client ${bad.client} ran ${describe(bad.op, bad.result)}, which is impossible when ${bad.op.key} held ${allowed}.`;
    this.violation('not-linearizable', text, {
      now,
      history: bad.history.map((h) => ({ client: h.client, start: h.start, end: h.end, text: describe(h.op, h.result) })),
    });
  }

  abandon(id) {
    this.gaveUp++;
    this.checker.abandon(id);
  }

  latency(q) {
    if (!this.latencies.length) return null;
    const s = [...this.latencies].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(q * s.length))];
  }
}
