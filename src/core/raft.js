// Raft consensus as a pure state machine: no timers, no sockets, no disk.
//
// The host calls tick / receive / request with the current time, then drains
// ready(). The contract is strict: ready().disk must be durable BEFORE any of
// ready().messages or ready().replies leave the machine. The same class runs
// inside real OS processes, the fuzzer and the browser.
//
// Implemented: leader election with pre-vote, check-quorum, log replication
// with fast conflict back-up, commit restricted to the leader's own term,
// snapshots with InstallSnapshot, and linearizable reads through ReadIndex.
import { KV } from './kv.js';

export const TIMING = { heartbeat: 100, electionMin: 400, electionMax: 800 };

// Fold disk records back into the state a restarted node boots from.
export function replay(records) {
  const s = { term: 0, votedFor: null, snap: { index: 0, term: 0, data: null }, log: [] };
  for (const r of records) {
    if (r.t === 'hard') {
      s.term = r.term;
      s.votedFor = r.votedFor;
    } else if (r.t === 'append') {
      // An append at an existing position replaces that entry and all after it.
      s.log.length = Math.min(s.log.length, r.from - s.snap.index - 1);
      s.log.push(...r.entries);
    } else if (r.t === 'snap') {
      s.snap = { index: r.index, term: r.term, data: r.data };
      s.log = [...r.log];
    }
  }
  return s;
}

export class Raft {
  constructor({ id, peers, rng, now = 0, records = [], timing = TIMING, sabotage = {}, snapshotEvery = 200 }) {
    this.id = id;
    this.peers = peers.filter((p) => p !== id);
    this.majority = Math.floor(peers.length / 2) + 1;
    this.rng = rng;
    this.timing = timing;
    this.sabotage = sabotage;
    this.snapshotEvery = snapshotEvery;

    const s = replay(records);
    this.term = s.term;
    this.votedFor = s.votedFor;
    this.snap = s.snap;
    this.log = s.log; // log[0] is the entry right after the snapshot

    this.kv = new KV(sabotage);
    this.kv.restore(this.snap.data);
    this.commit = this.snap.index;
    this.applied = this.snap.index;
    this.staged = null; // a snapshot taken but not yet used to trim the log

    this.role = 'follower';
    this.leader = null;
    this.lastContact = -Infinity;
    this.now = now;
    this.pending = new Map(); // log index -> { term, ctx }
    this.reads = [];
    this.out = { disk: [], messages: [], replies: [], events: [] };
    this.resetElectionTimer();
  }

  // --- log helpers ---------------------------------------------------------
  get lastIndex() {
    return this.snap.index + this.log.length;
  }
  termAt(i) {
    if (i === this.snap.index) return this.snap.term;
    return this.log[i - this.snap.index - 1]?.term ?? -1;
  }
  append(from, entries) {
    this.log.length = from - this.snap.index - 1;
    this.log.push(...entries);
    this.out.disk.push({ t: 'append', from, entries });
  }
  saveHard() {
    this.out.disk.push({ t: 'hard', term: this.term, votedFor: this.votedFor });
  }
  // The whole durable state as records, used to rewrite a compacted WAL.
  dump() {
    return [
      { t: 'hard', term: this.term, votedFor: this.votedFor },
      { t: 'snap', ...this.snap, log: this.log.slice() },
    ];
  }

  // --- host interface ------------------------------------------------------
  ready() {
    const r = this.out;
    this.out = { disk: [], messages: [], replies: [], events: [] };
    return r;
  }

  tick(now) {
    this.now = now;
    if (this.role === 'leader') {
      if (now >= this.quorumCheckAt) {
        this.quorumCheckAt = now + this.timing.electionMax;
        const heard = this.peers.filter((p) => now - this.lastAck[p] <= this.timing.electionMax).length;
        // A leader that cannot reach a majority must stop acting like one.
        // The stale-read bug also removes this safety net.
        if (heard + 1 < this.majority && !this.sabotage.stale_reads) {
          this.becomeFollower(this.term, null);
          return;
        }
      }
      if (now >= this.heartbeatAt) this.broadcast();
    } else if (now >= this.electionAt) {
      this.campaign(true);
    }
  }

  request(req, ctx, now) {
    this.now = now;
    if (this.role !== 'leader') {
      this.out.replies.push({ ctx, error: 'not_leader', leader: this.leader });
      return;
    }
    if (req.op === 'get') {
      this.reads.push({ key: req.key, ctx, index: null, seq: 0 });
      this.startReads();
      return;
    }
    const { client, seq, op, key, value, expect } = req;
    this.append(this.lastIndex + 1, [{ term: this.term, cmd: { client, seq, op, key, value, expect } }]);
    this.pending.set(this.lastIndex, { term: this.term, ctx });
    this.advanceCommit();
    this.broadcast();
  }

  receive(m, now) {
    this.now = now;
    if (m.term > this.term) {
      // Pre-votes ask about a hypothetical term, so they must not raise ours.
      const hypothetical = m.pre && (m.type === 'vote' || m.granted);
      if (!hypothetical) this.becomeFollower(m.term, null);
    } else if (m.term < this.term) {
      if (m.type === 'append' || m.type === 'snapshot') {
        this.send(m.from, { type: 'appended', ok: false, hint: this.lastIndex + 1, ctx: 0 });
      } else if (m.type === 'vote') {
        this.send(m.from, { type: 'voted', pre: m.pre, granted: false });
      }
      return;
    }
    switch (m.type) {
      case 'vote': return this.onVote(m);
      case 'voted': return this.onVoted(m);
      case 'append': return this.onAppend(m);
      case 'snapshot': return this.onSnapshot(m);
      case 'appended': return this.onAppended(m);
    }
  }

  // --- elections -----------------------------------------------------------
  resetElectionTimer() {
    this.electionAt = this.now + this.rng.between(this.timing.electionMin, this.timing.electionMax);
  }

  becomeFollower(term, leader) {
    const was = this.role;
    if (term > this.term) {
      this.term = term;
      this.votedFor = null;
      this.saveHard();
    }
    this.role = 'follower';
    this.leader = leader;
    if (was !== 'follower') {
      this.resetElectionTimer();
      if (was === 'leader') this.out.events.push({ kind: 'stepdown', term: this.term });
    }
    // Outcome unknown: the client retries with the same sequence number.
    for (const { ctx } of this.pending.values()) this.out.replies.push({ ctx, error: 'lost_leadership', leader });
    for (const { ctx } of this.reads) this.out.replies.push({ ctx, error: 'lost_leadership', leader });
    this.pending.clear();
    this.reads = [];
  }

  // Pre-vote first: ask whether an election could be won before disturbing
  // the cluster with a higher term.
  campaign(pre) {
    this.resetElectionTimer();
    this.leader = null;
    this.votes = new Set([this.id]);
    if (pre) {
      this.role = 'precandidate';
    } else {
      this.role = 'candidate';
      this.term += 1;
      this.votedFor = this.id;
      this.saveHard();
      this.out.events.push({ kind: 'candidate', term: this.term });
    }
    if (this.votes.size >= this.majority) return pre ? this.campaign(false) : this.becomeLeader();
    for (const p of this.peers) {
      this.send(p, {
        type: 'vote', pre, term: this.term + (pre ? 1 : 0),
        lastIndex: this.lastIndex, lastTerm: this.termAt(this.lastIndex),
      });
    }
  }

  onVote(m) {
    const myLastTerm = this.termAt(this.lastIndex);
    const upToDate = m.lastTerm > myLastTerm || (m.lastTerm === myLastTerm && m.lastIndex >= this.lastIndex);
    let granted;
    if (m.pre) {
      const leaderAlive = this.role === 'leader' || this.now - this.lastContact < this.timing.electionMin;
      granted = m.term > this.term && upToDate && !leaderAlive;
    } else {
      const free = this.votedFor === null || this.votedFor === m.from || this.sabotage.double_vote;
      granted = upToDate && free && this.role !== 'leader';
      if (granted) {
        this.votedFor = m.from;
        this.saveHard();
        this.resetElectionTimer();
      }
    }
    // A granted pre-vote echoes the asked-about term; anything else carries ours.
    this.send(m.from, { type: 'voted', pre: m.pre, granted, term: granted ? m.term : this.term });
  }

  onVoted(m) {
    if (!m.granted) return;
    const waiting = m.pre
      ? this.role === 'precandidate' && m.term === this.term + 1
      : this.role === 'candidate' && m.term === this.term;
    if (!waiting) return;
    this.votes.add(m.from);
    if (this.votes.size >= this.majority) m.pre ? this.campaign(false) : this.becomeLeader();
  }

  becomeLeader() {
    this.role = 'leader';
    this.leader = this.id;
    this.next = {};
    this.match = {};
    this.lastAck = {};
    this.readAck = {};
    this.readSeq = 0;
    for (const p of this.peers) {
      this.next[p] = this.lastIndex + 1;
      this.match[p] = 0;
      this.lastAck[p] = this.now;
      this.readAck[p] = 0;
    }
    this.quorumCheckAt = this.now + this.timing.electionMax;
    this.out.events.push({ kind: 'leader', term: this.term });
    // Entries from older terms only commit behind one from this term, so
    // write a no-op straight away.
    this.append(this.lastIndex + 1, [{ term: this.term, cmd: null }]);
    this.advanceCommit();
    this.broadcast();
  }

  // --- replication ---------------------------------------------------------
  send(to, m) {
    this.out.messages.push({ term: this.term, ...m, from: this.id, to });
  }

  broadcast() {
    this.heartbeatAt = this.now + this.timing.heartbeat;
    for (const p of this.peers) this.replicate(p);
  }

  replicate(p) {
    const prev = this.next[p] - 1;
    if (prev < this.snap.index) {
      this.send(p, { type: 'snapshot', snap: this.snap, ctx: this.readSeq });
      this.next[p] = this.snap.index + 1;
      return;
    }
    const at = prev - this.snap.index;
    const entries = this.log.slice(at, at + 64);
    this.send(p, {
      type: 'append', prevIndex: prev, prevTerm: this.termAt(prev), entries, commit: this.commit, ctx: this.readSeq,
    });
    // Optimistic pipelining: assume it lands. A gap comes back as a rejection.
    this.next[p] = prev + entries.length + 1;
  }

  heardFromLeader(m) {
    if (this.role !== 'follower') this.becomeFollower(m.term, m.from);
    this.leader = m.from;
    this.lastContact = this.now;
    this.resetElectionTimer();
  }

  onAppend(m) {
    if (this.role === 'leader') return; // two leaders in one term: only possible with sabotage on
    this.heardFromLeader(m);
    let { prevIndex, prevTerm, entries } = m;
    if (prevIndex < this.snap.index) {
      entries = entries.slice(this.snap.index - prevIndex);
      prevIndex = this.snap.index;
      prevTerm = this.snap.term;
    }
    if (this.termAt(prevIndex) !== prevTerm) {
      // Skip back over the whole conflicting term rather than one entry a trip.
      let hint = Math.min(prevIndex, this.lastIndex + 1);
      const bad = this.termAt(hint);
      while (hint > this.snap.index + 1 && this.termAt(hint - 1) === bad) hint--;
      this.send(m.from, { type: 'appended', ok: false, hint, ctx: m.ctx });
      return;
    }
    for (let k = 0; k < entries.length; k++) {
      const i = prevIndex + 1 + k;
      if (i <= this.lastIndex && this.termAt(i) === entries[k].term) continue;
      if (i <= this.commit) this.rewind(i - 1);
      this.append(i, entries.slice(k));
      break;
    }
    const match = prevIndex + entries.length;
    this.commitTo(Math.min(m.commit, match));
    this.send(m.from, { type: 'appended', ok: true, match, ctx: m.ctx });
  }

  // Overwriting a committed entry is impossible in correct Raft. With a bug
  // switched on it happens, so report it and rebuild instead of crashing.
  rewind(to) {
    this.out.events.push({ kind: 'overwrite', index: to + 1, term: this.term });
    this.staged = null;
    this.kv.restore(this.snap.data);
    this.commit = this.applied = this.snap.index;
    while (this.applied < to) {
      this.applied++;
      this.kv.apply(this.log[this.applied - this.snap.index - 1].cmd);
    }
    this.commit = this.applied;
  }

  onSnapshot(m) {
    if (this.role === 'leader') return;
    this.heardFromLeader(m);
    if (m.snap.index > this.commit) {
      const keep = this.termAt(m.snap.index) === m.snap.term && m.snap.index <= this.lastIndex;
      this.log = keep ? this.log.slice(m.snap.index - this.snap.index) : [];
      this.snap = m.snap;
      this.staged = null;
      this.kv.restore(this.snap.data);
      this.commit = this.applied = this.snap.index;
      this.out.disk.push({ t: 'snap', ...this.snap, log: this.log.slice() });
      this.out.events.push({ kind: 'snapshot', index: this.snap.index });
    }
    this.send(m.from, { type: 'appended', ok: true, match: Math.max(m.snap.index, this.snap.index), ctx: m.ctx });
  }

  onAppended(m) {
    if (this.role !== 'leader') return;
    const p = m.from;
    this.lastAck[p] = this.now;
    this.readAck[p] = Math.max(this.readAck[p], m.ctx);
    if (m.ok) {
      this.match[p] = Math.max(this.match[p], Math.min(m.match, this.lastIndex));
      this.next[p] = Math.max(this.next[p], this.match[p] + 1);
      this.advanceCommit();
    } else {
      this.next[p] = Math.max(1, Math.min(this.next[p], m.hint));
      this.match[p] = Math.min(this.match[p], this.next[p] - 1);
    }
    this.finishReads();
    if (this.role === 'leader' && this.next[p] <= this.lastIndex) this.replicate(p);
  }

  advanceCommit() {
    const sorted = [this.lastIndex, ...this.peers.map((p) => this.match[p])].sort((a, b) => b - a);
    const n = this.sabotage.weak_quorum ? this.lastIndex : sorted[this.majority - 1];
    if (n > this.commit && this.termAt(n) === this.term) {
      this.commitTo(n);
      this.startReads();
    }
  }

  commitTo(n) {
    if (n <= this.commit) return;
    this.commit = n;
    while (this.applied < this.commit) {
      this.applied++;
      const { term, cmd } = this.log[this.applied - this.snap.index - 1];
      const result = this.kv.apply(cmd);
      this.out.events.push({
        kind: 'apply', index: this.applied, term, sig: cmd ? `${cmd.client}/${cmd.seq}` : 'noop',
      });
      const waiter = this.pending.get(this.applied);
      if (waiter) {
        this.pending.delete(this.applied);
        this.out.replies.push({ ctx: waiter.ctx, result });
      }
    }
    this.compact();
  }

  // Take a snapshot, but only trim the log up to it a little later. The entries
  // kept behind it let a follower that is one packet late catch up normally
  // instead of being sent the whole database.
  compact() {
    if (!this.staged && this.applied - this.snap.index >= this.snapshotEvery) {
      this.staged = { index: this.applied, term: this.termAt(this.applied), data: this.kv.snapshot() };
    }
    if (!this.staged || this.applied - this.staged.index < Math.min(50, this.snapshotEvery)) return;
    this.log = this.log.slice(this.staged.index - this.snap.index);
    this.snap = this.staged;
    this.staged = null;
    this.out.disk.push({ t: 'snap', ...this.snap, log: this.log.slice() });
  }

  // --- linearizable reads --------------------------------------------------
  // Remember the commit index, prove we are still leader by hearing from a
  // majority, wait until that index is applied, then answer locally.
  startReads() {
    if (this.role !== 'leader') return;
    if (this.sabotage.stale_reads) {
      for (const r of this.reads) this.out.replies.push({ ctx: r.ctx, result: { value: this.kv.get(r.key) } });
      this.reads = [];
      return;
    }
    if (this.termAt(this.commit) !== this.term) return; // our commit index may still be behind
    const fresh = this.reads.filter((r) => r.index === null);
    if (!fresh.length) return;
    this.readSeq++;
    for (const r of fresh) {
      r.index = this.commit;
      r.seq = this.readSeq;
    }
    this.broadcast();
    this.finishReads();
  }

  finishReads() {
    if (!this.reads.length || this.role !== 'leader') return;
    const acks = [this.readSeq, ...this.peers.map((p) => this.readAck[p])].sort((a, b) => b - a);
    const confirmed = acks[this.majority - 1];
    this.reads = this.reads.filter((r) => {
      if (r.index === null || r.seq > confirmed || r.index > this.applied) return true;
      this.out.replies.push({ ctx: r.ctx, result: { value: this.kv.get(r.key) } });
      return false;
    });
  }

  // --- introspection for the dashboard -------------------------------------
  status(tail = 12) {
    const from = Math.max(0, this.log.length - tail);
    return {
      id: this.id, role: this.role, term: this.term, leader: this.leader, votedFor: this.votedFor,
      commit: this.commit, last: this.lastIndex, snapIndex: this.snap.index,
      tail: this.log.slice(from).map((e, k) => ({
        i: this.snap.index + from + k + 1, t: e.term,
        s: e.cmd ? `${e.cmd.op} ${e.cmd.key}${e.cmd.op === 'del' ? '' : ' = ' + e.cmd.value}` : 'new leader',
      })),
    };
  }
}
