// Everything a chaos session needs that does not depend on HOW nodes run:
// clients, the auditor, network cuts and the list of attacks. The simulator
// and the real multi-process cluster both extend this class.
import { Auditor } from './auditor.js';
import { Client } from './client.js';
import { Monkey } from './monkey.js';

export const SABOTAGE = {
  stale_reads: 'The leader answers reads from memory without checking it is still leader',
  weak_quorum: 'The leader confirms a write as soon as it has its own copy',
  amnesia: 'The disk says "saved" before it has saved anything',
  no_dedupe: 'A resent request is treated as a new one',
  double_vote: 'Nodes may vote for several candidates in one election',
};

const COUNTER = 'count'; // only ever incremented, so a write applied twice shows at once
const KEYS = ['apple', 'mango', 'peach', COUNTER];

export class Arena {
  constructor({ size = 5, clients = 6, rng, sabotage = {}, think }) {
    this.ids = Array.from({ length: size }, (_, i) => `n${i + 1}`);
    this.rng = rng;
    this.sabotage = { ...sabotage };
    this.clientCount = clients;
    this.think = think;
    this.blocked = new Set(); // "n1|n2", ids in order
    this.net = { delay: 40, loss: 0 };
    this.monkey = new Monkey(rng.fork());
    this.monkeyOn = false;
    this.feed = [];
    this.feedId = 0;
    this.newAudit();
  }

  newAudit() {
    this.auditor = new Auditor({ onEvent: (kind, text, now) => this.log(kind, text, now) });
    this.value = 0;
    this.generation = {};
    const common = {
      nodes: this.ids, audit: this.auditor,
      send: (to, req) => this.clientSend(to, req), think: this.think,
    };
    this.clients = Array.from({ length: this.clientCount }, (_, i) =>
      new Client({ ...common, name: `c${i + 1}`, rng: this.rng.fork(), nextOp: () => this.workload(i % 3 === 2) }));
    this.you = new Client({ ...common, name: 'you', rng: this.rng.fork() });
    this.clients.push(this.you);
  }

  log(kind, text, now = this.now) {
    this.feed.push({ id: ++this.feedId, at: now, kind, text });
    if (this.feed.length > 60) this.feed.shift();
  }

  // Every third client only reads. Writers soon notice a leader that has lost
  // its majority, because their writes hang. Readers are the ones who can be fooled.
  workload(readOnly) {
    const base = this.rng.pick(KEYS);
    let g = this.generation[base] ?? 1;
    const name = () => (g === 1 ? base : `${base}${g}`);
    while (this.auditor.checker.unknowns(name()) >= 10) g++;
    this.generation[base] = g;
    const key = name();
    const roll = this.rng.next();
    if (readOnly || roll < 0.35) return { op: 'get', key };
    if (base === COUNTER) return { op: 'incr', key };
    if (roll < 0.8) return { op: 'put', key, value: ++this.value };
    const expect = Math.max(1, this.value - this.rng.int(4));
    return { op: 'cas', key, expect, value: ++this.value };
  }

  tickClients(now) {
    for (const c of this.clients) c.tick(now);
    if (this.monkeyOn) this.monkey.tick(now, this);
  }

  clientReply(r, now) {
    this.clients.find((c) => c.name === r.client)?.reply(r, now);
  }

  // --- network cuts ---
  pair(a, b) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }
  isCut(a, b) {
    return this.blocked.has(this.pair(a, b));
  }
  cutBetween(groupA) {
    const inside = new Set(groupA);
    for (const a of groupA) for (const b of this.ids) if (!inside.has(b)) this.blocked.add(this.pair(a, b));
  }
  leaderId() {
    const up = this.ids.map((id) => this.nodeStatus(id)).filter((n) => n.alive && n.role === 'leader');
    return up.sort((a, b) => b.term - a.term)[0]?.id ?? null;
  }

  // Every attack, by name. Hosts supply kill / revive / nodeStatus / reset.
  act(name, arg) {
    const known = (id) => this.ids.includes(id);
    const alive = (id) => this.nodeStatus(id).alive;
    switch (name) {
      case 'toggle':
        if (known(arg)) this.act(alive(arg) ? 'kill' : 'revive', arg);
        break;
      case 'kill':
        if (!known(arg) || !alive(arg)) return;
        this.kill(arg);
        this.log('kill', `${arg} was killed`);
        break;
      case 'revive':
        if (!known(arg) || alive(arg)) return;
        this.revive(arg);
        this.log('revive', `${arg} restarted from its disk`);
        break;
      case 'killLeader': {
        const l = this.leaderId();
        if (l) this.act('kill', l);
        break;
      }
      case 'killAll':
        this.ids.forEach((id) => this.act('kill', id));
        break;
      case 'reviveAll':
        this.ids.forEach((id) => this.act('revive', id));
        break;
      case 'cut':
        // arg: list of [a, b] pairs, each toggled
        for (const [a, b] of Array.isArray(arg) ? arg : []) {
          if (!known(a) || !known(b) || a === b) continue;
          const p = this.pair(a, b);
          const was = this.blocked.delete(p);
          if (!was) this.blocked.add(p);
          this.log(was ? 'heal' : 'cut', `The link between ${a} and ${b} was ${was ? 'repaired' : 'cut'}`);
        }
        break;
      case 'isolateLeader': {
        const l = this.leaderId();
        if (!l) return;
        this.cutBetween([l]);
        this.log('cut', `${l} was cut off from every other node`);
        break;
      }
      case 'splitBrain': {
        // Trap the leader in the minority: the nastiest place to put it.
        const l = this.leaderId() ?? this.ids[0];
        const rest = this.ids.filter((id) => id !== l);
        const small = [l, ...rest.slice(0, Math.ceil(this.ids.length / 2) - 2)];
        this.blocked.clear();
        this.cutBetween(small);
        this.log('cut', `The network split: ${small.join(', ')} on one side, the rest on the other`);
        break;
      }
      case 'shatter':
        this.ids.forEach((id) => this.cutBetween([id]));
        this.log('cut', 'Every link was cut');
        break;
      case 'heal':
        this.blocked.clear();
        this.net.loss = 0;
        this.act('reviveAll');
        this.log('heal', 'Everything was repaired');
        break;
      case 'loss':
        this.net.loss = Math.min(0.9, Math.max(0, Number(arg) || 0));
        break;
      case 'delay':
        this.net.delay = Math.min(400, Math.max(5, Number(arg) || 5));
        break;
      case 'monkey':
        this.monkeyOn = Boolean(arg);
        this.log('monkey', this.monkeyOn ? 'The chaos monkey was let loose' : 'The chaos monkey was caged');
        break;
      case 'sabotage':
        // Bugs corrupt data, so each switch starts again from a clean cluster.
        if (arg !== null && !(arg in SABOTAGE)) return;
        this.sabotage = arg ? { [arg]: true } : {};
        this.restart(arg ? `Bug planted: ${SABOTAGE[arg]}` : 'Bug removed, clean cluster started');
        break;
      case 'reset':
        this.restart('Clean cluster started');
        break;
    }
    this.changed?.();
  }

  restart(text) {
    this.blocked.clear();
    this.net.loss = 0;
    this.newAudit();
    this.reset();
    this.log('reset', text);
  }

  view() {
    const a = this.auditor;
    const sec = Math.floor(this.now / 1000);
    return {
      now: this.now,
      nodes: this.ids.map((id) => this.nodeStatus(id)),
      blocked: [...this.blocked],
      net: { ...this.net },
      monkey: this.monkeyOn,
      sabotage: Object.keys(this.sabotage)[0] ?? null,
      stats: {
        done: a.done, checked: a.checker.checked, gaveUp: a.gaveUp, lastDone: a.lastDone,
        p50: a.latency(0.5), p99: a.latency(0.99),
        perSecond: Array.from({ length: 61 }, (_, i) => a.buckets.get(sec - 60 + i) ?? 0),
      },
      violations: a.violations.length,
      violation: a.violations.find((v) => v.history) ?? a.violations[0] ?? null,
      feed: this.feed.slice(-30),
    };
  }
}
