// The replicated state machine. It must be deterministic: every node applies
// the same log and has to end up with byte-identical state.
const MAX_SESSIONS = 5000;

export class KV {
  constructor(sabotage = {}) {
    this.sabotage = sabotage;
    this.data = new Map();
    this.sessions = new Map(); // client -> { seq, result }, oldest first
  }

  get(key) {
    return this.data.has(key) ? this.data.get(key) : null;
  }

  apply(cmd) {
    if (!cmd) return null; // the no-op a new leader writes
    const { client, seq } = cmd;
    const session = this.sessions.get(client);
    // A client that never heard back resends the same (client, seq). Answer
    // from the session table so the write takes effect exactly once.
    if (session && seq <= session.seq && !this.sabotage.no_dedupe) {
      return seq === session.seq ? session.result : { stale: true };
    }
    const result = this.execute(cmd);
    this.sessions.delete(client);
    this.sessions.set(client, { seq, result });
    if (this.sessions.size > MAX_SESSIONS) {
      this.sessions.delete(this.sessions.keys().next().value);
    }
    return result;
  }

  execute({ op, key, value, expect }) {
    switch (op) {
      case 'put':
        this.data.set(key, value);
        return { ok: true };
      case 'del':
        this.data.delete(key);
        return { ok: true };
      case 'cas': {
        if (this.get(key) !== expect) return { ok: false };
        this.data.set(key, value);
        return { ok: true };
      }
      case 'incr': {
        const now = this.get(key) ?? 0; // a counter nobody has touched is zero
        if (typeof now !== 'number') return { ok: false };
        this.data.set(key, now + 1);
        return { ok: true, value: now + 1 };
      }
      default:
        return { ok: false, error: `unknown op ${op}` };
    }
  }

  snapshot() {
    return { data: [...this.data], sessions: [...this.sessions] };
  }

  restore(snap) {
    this.data = new Map(snap?.data ?? []);
    this.sessions = new Map(snap?.sessions ?? []);
  }
}
