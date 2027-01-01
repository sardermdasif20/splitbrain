// An online linearizability checker (Wing & Gong search, just-in-time style).
//
// It never looks inside the database. It sees only what clients saw: when each
// operation started, when it finished, what it returned. It then asks whether
// ANY single order of those operations explains every answer. If none does, the
// database told somebody a lie.
//
// Keys are independent, so each has its own checker. A "configuration" is one
// possible world: the register's value, plus which in-flight operations have
// already taken effect in that world.

const norm = (v) => (v === undefined ? null : v);

function step(state, op) {
  switch (op.op) {
    case 'get': return [state, state];
    case 'put': return [op.value, true];
    case 'del': return [null, true];
    case 'cas': return state === op.expect ? [op.value, true] : [state, false];
    case 'incr': {
      const n = state ?? 0;
      return typeof n === 'number' ? [n + 1, n + 1] : [state, false];
    }
  }
  throw new Error(`unknown op ${op.op}`);
}

export function observed(op, result) {
  if (op.op === 'get') return norm(result.value);
  if (op.op === 'incr') return result.ok ? result.value : false; // the new count
  return result.ok === true;
}

class KeyChecker {
  constructor() {
    this.pending = new Map(); // id -> { op, abandoned }
    this.configs = [{ state: null, done: new Map() }];
    this.recent = [];
  }

  invoke(id, op) {
    this.pending.set(id, { op, abandoned: false });
  }

  // The client gave up. The write may still land at any later moment, so it
  // stays pending forever. An unanswered read has no effect on anything.
  abandon(id) {
    const p = this.pending.get(id);
    if (!p) return;
    p.abandoned = true;
    if (p.op.op === 'get') this.pending.delete(id);
    for (const c of this.configs) {
      if (!c.done.has(id)) continue;
      if (p.op.op === 'get') c.done.delete(id);
      else c.done.set(id, null); // nobody will ever compare this result
    }
    this.configs = this.prune(this.configs);
  }

  // Two worlds that differ only in which abandoned writes were used up: the
  // one that used fewer can still do everything the other can. Keep that one.
  makeSeen() {
    const seen = new Map();
    return (c) => {
      const live = [];
      const used = [];
      for (const [id, r] of c.done) (this.pending.get(id)?.abandoned ? used : live).push([id, r]);
      live.sort((a, b) => a[0] - b[0]);
      const key = JSON.stringify([c.state, live]);
      const sets = seen.get(key) ?? [];
      if (sets.some((s) => s.every((id) => c.done.has(id)))) return false;
      sets.push(used.map((u) => u[0]));
      seen.set(key, sets);
      return true;
    };
  }

  prune(configs) {
    const isNew = this.makeSeen();
    return [...configs].sort((a, b) => a.done.size - b.done.size).filter(isNew);
  }

  // Operation `id` returned `result`. Keep only the worlds in which that can
  // have happened. Returns null, or the set of possible values if none remain.
  complete(id, result) {
    const target = this.pending.get(id);
    const isNew = this.makeSeen();
    const survivors = [];
    const states = new Set();
    const queue = this.configs.filter(isNew);
    for (let q = 0; q < queue.length; q++) {
      const c = queue[q];
      states.add(c.state);
      if (c.done.has(id)) {
        if (c.done.get(id) === result) survivors.push(c);
        continue;
      }
      for (const [pid, p] of this.pending) {
        if (c.done.has(pid)) continue;
        const [state, res] = step(c.state, p.op);
        if (pid === id && res !== result) continue;
        if (p.abandoned && state === c.state) continue; // changes nothing, useless
        const done = new Map(c.done);
        done.set(pid, p.abandoned ? null : res);
        const next = { state, done };
        if (pid === id) survivors.push(next);
        else if (isNew(next)) queue.push(next);
      }
    }
    this.pending.delete(id);
    if (!survivors.length) {
      // Report once, then carry on from what was seen.
      const told = target.op.op === 'get' || (target.op.op === 'incr' && result !== false);
      const state = told ? result : target.op.value ?? null;
      this.pending.forEach((p, pid) => p.abandoned && this.pending.delete(pid));
      this.configs = [{ state, done: new Map() }];
      return [...states];
    }
    this.configs = this.prune(survivors.map((c) => {
      const done = new Map(c.done);
      done.delete(id);
      return { state: c.state, done };
    }));
    return null;
  }
}

export class LinearizabilityChecker {
  constructor() {
    this.keys = new Map();
    this.ops = new Map();
    this.checked = 0;
  }

  key(k) {
    if (!this.keys.has(k)) this.keys.set(k, new KeyChecker());
    return this.keys.get(k);
  }

  invoke(id, op, client, now) {
    this.ops.set(id, { id, op, client, start: now });
    this.key(op.key).invoke(id, op);
  }

  complete(id, result, now) {
    const rec = this.ops.get(id);
    this.ops.delete(id);
    const seen = observed(rec.op, result);
    const k = this.key(rec.op.key);
    k.recent.push({ ...rec, end: now, result: seen });
    if (k.recent.length > 10) k.recent.shift();
    this.checked++;
    const possible = k.complete(id, seen);
    if (!possible) return null;
    return { op: rec.op, client: rec.client, result: seen, possible, history: k.recent.slice(-6) };
  }

  abandon(id) {
    const rec = this.ops.get(id);
    if (!rec) return;
    this.ops.delete(id);
    this.key(rec.op.key).abandon(id);
  }

  // Writes with unknown outcome pile up under heavy chaos. The workload moves
  // to a fresh key before that makes the search expensive.
  unknowns(k) {
    let n = 0;
    this.keys.get(k)?.pending.forEach((p) => (n += p.abandoned ? 1 : 0));
    return n;
  }
}
