import { SABOTAGE } from './core/arena.js';
import { World } from './core/world.js';
import { LESSONS } from './course.js';
import { Deck } from './deck.js';
import { Masterclass } from './masterclass.js';
import { Multiverse, realities } from './multiverse.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const store = {
  get(k, fallback) {
    try { return JSON.parse(localStorage.getItem(`splitbrain:${k}`)) ?? fallback; } catch { return fallback; }
  },
  set(k, v) {
    try { localStorage.setItem(`splitbrain:${k}`, JSON.stringify(v)); } catch { /* private window */ }
  },
};
const still = matchMedia('(prefers-reduced-motion: reduce)');

// --- two interchangeable clusters -----------------------------------------
// Both expose frame(dt), view, packets(), act() and ask(). The page does not
// care which one it is driving.
class Simulated {
  constructor() {
    this.world = new World({ seed: Math.floor(Math.random() * 1e9) });
    this.world.run(4000); // open mid-use
    this.clock = this.world.now;
    this.view = this.world.view();
  }
  frame(dt) {
    if (this.pace || !paused) this.clock += dt * (this.pace ?? speed());
    this.world.run(this.clock);
    this.view = this.world.view();
  }
  packets() {
    const { now, flying } = this.world;
    return flying.filter((m) => m.kind === 'peer').map((m) => ({
      from: m.from, to: m.to, lost: m.lost, type: m.body.type, n: m.body.entries?.length ?? 0,
      k: (now + (this.clock - now) - m.sent) / (m.at - m.sent),
    }));
  }
  act(name, arg) {
    this.world.act(name, arg);
    this.view = this.world.view();
  }
  ask(op) {
    return new Promise((done) => this.world.you.queue.push({ op, done }));
  }
  close() {}
}

const DRAWN_MS = 420; // real packets are far too quick to see

class Live {
  constructor(source) {
    this.source = source;
    this.seen = [];
    this.view = null;
    source.onmessage = (e) => {
      const { packets, ...view } = JSON.parse(e.data);
      this.view = view;
      const t = performance.now();
      for (const p of packets) this.seen.push({ ...p, born: t + (p.at - view.now) + 120 });
      this.seen = this.seen.filter((p) => t - p.born < DRAWN_MS).slice(-160);
    };
  }
  static connect() {
    return new Promise((resolve) => {
      if (!['localhost', '127.0.0.1'].includes(location.hostname)) return resolve(null);
      const source = new EventSource('/live');
      const live = new Live(source);
      const handle = source.onmessage;
      source.onmessage = (e) => {
        handle(e);
        source.onmessage = handle;
        resolve(live);
      };
      source.onerror = () => {
        if (live.view) return;
        source.close();
        resolve(null);
      };
    });
  }
  frame() {}
  packets() {
    const t = performance.now();
    return this.seen.map((p) => ({ ...p, k: (t - p.born) / DRAWN_MS })).filter((p) => p.k >= 0 && p.k <= 1);
  }
  act(name, arg = null) {
    fetch('/act', { method: 'POST', body: JSON.stringify({ name, arg }) }).catch(() => {});
  }
  async ask({ op, key, value }) {
    const method = { get: 'GET', put: 'PUT', del: 'DELETE', incr: 'POST' }[op];
    try {
      const r = await fetch(`/kv/${encodeURIComponent(key)}`, { method, body: op === 'put' ? value : undefined });
      return r.ok ? { result: await r.json() } : { error: 'timeout' };
    } catch {
      return { error: 'timeout' };
    }
  }
}

let cluster;
let live = null;
let sim = null;
let paused = false;
const speed = () => 0.03 * (100 ** ($('speed').value / 100)); // 0.03x to 3x

// --- stage -----------------------------------------------------------------
const stage = $('stage');
const net = $('net');
const nodeEls = new Map();
let spots = {};
let slash = null;
const scene = Multiverse.create($('space')); // null without WebGL2: the flat drawing below takes over
const picked = (name) => document.querySelector(`[name=${name}]:checked`).value;

function fit(canvas) {
  // Layout size, not on-screen size: a section may be tilted while it scrolls in.
  const r = { width: canvas.clientWidth, height: canvas.clientHeight };
  const d = devicePixelRatio || 1;
  if (canvas.width !== Math.round(r.width * d) || canvas.height !== Math.round(r.height * d)) {
    canvas.width = Math.round(r.width * d);
    canvas.height = Math.round(r.height * d);
  }
  const g = canvas.getContext('2d');
  g.setTransform(d, 0, 0, d, 0, 0);
  g.clearRect(0, 0, r.width, r.height);
  return { g, w: r.width, h: r.height };
}

let ink;
function readColours() {
  const probe = el('i');
  document.body.append(probe);
  const get = (v) => {
    probe.style.color = `var(${v})`;
    return getComputedStyle(probe).color;
  };
  ink = { ink: get('--ink'), soft: get('--soft'), line: get('--line'), bg: get('--bg'), panel: get('--panel'), hot: '#ff4f00' };
  probe.remove();
}

const wide = matchMedia('(min-width: 861px)');
function placeNodes(nodes, w, h) {
  spots = {};
  const cx = (w - (wide.matches ? 320 : 0)) / 2;
  nodes.forEach((n, i) => {
    const a = -Math.PI / 2 + (i / nodes.length) * Math.PI * 2;
    spots[n.id] = { x: cx + Math.cos(a) * Math.min(cx - 70, 380), y: h * 0.45 + Math.sin(a) * h * 0.3, r: 0, z: 1 };
  });
}

function moveLabels() {
  const middle = scene && scene.mode !== 'ride' ? scene.project([0, 0, 0]).y : 0;
  for (const [id, p] of Object.entries(spots)) {
    const e = nodeEls.get(id);
    // Worlds at the back wear their label on top, so it never hides the hole.
    const over = p.r && p.y < middle;
    e.style.transform = `translate(${p.x.toFixed(1)}px, ${(p.y + p.r * (over ? -1.3 : 1.3)).toFixed(1)}px) translate(-50%, ${over ? -100 : 0}%)`;
    e.style.visibility = p.z > 0.5 ? '' : 'hidden';
  }
}

// What a cable looks like on screen, for the slash test.
const cable = (a, b) => (scene ? scene.path(a, b) : [spots[a], spots[b]]);

function drawSpace(view, dt) {
  const panel = school.open ? $('class') : document.querySelector('.controls');
  const { focus, target } = school.cue;
  scene.focus = focus;
  scene.marks = target;
  scene.calm = still.matches;
  scene.mode = picked('camera');
  scene.pad = deck.open ? deckSpace() : wide.matches
    ? { left: !school.open ? 230 : innerWidth > 1180 ? 120 : 0, right: panel.offsetWidth + 20, top: innerWidth > 1180 ? 0 : school.open ? 90 : 40, bottom: $('verdict').offsetHeight + (innerWidth > 1180 ? 96 : 150) }
    : { left: 0, right: 0, top: 24, bottom: 44 };
  scene.frame(view, cluster.packets(), dt);
  spots = Object.fromEntries(view.nodes.map((n) => [n.id, scene.spot(n.id)]));
}

function drawSlash(g) {
  if (!slash || slash.trail.length < 2 || slash.turn) return;
  g.lineCap = 'round';
  const n = slash.trail.length;
  for (const [colour, width] of [[ink.hot, 9], ['#fff', 3]]) {
    g.strokeStyle = colour;
    for (let i = 1; i < n; i++) {
      g.lineWidth = (width * i) / n;
      g.beginPath();
      g.moveTo(slash.trail[i - 1].x, slash.trail[i - 1].y);
      g.lineTo(slash.trail[i].x, slash.trail[i].y);
      g.stroke();
    }
  }
}

const ROLE = { leader: 'Leader', follower: 'Follower', candidate: 'Wants votes', precandidate: 'Lost its leader', dead: 'Killed' };

function drawNodes(view) {
  for (const n of view.nodes) {
    let e = nodeEls.get(n.id);
    if (!e) {
      e = el('button', { type: 'button' }, el('b', {}, el('span')), el('span'), el('span'));
      e.addEventListener('click', (ev) => {
        if (ev.detail === 0) cluster.act('toggle', n.id); // keyboard; the pointer path is below
      });
      e.addEventListener('pointerenter', () => scene && (scene.hover = n.id));
      e.addEventListener('pointerleave', () => scene && (scene.hover = null));
      e.dataset.id = n.id;
      nodeEls.set(n.id, e);
      $('nodes').append(e);
    }
    const text = [n.id, ROLE[n.role], n.alive ? `Term ${n.term}, log ${n.commit}` : 'Revive'];
    e.className = `node ${n.role}`;
    const spans = e.querySelectorAll('span');
    text.forEach((t, i) => spans[i].textContent !== t && (spans[i].textContent = t));
    e.setAttribute('aria-label', `${text.join(', ')}. ${n.alive ? 'Press to kill' : 'Press to revive'}`);
  }
}

const pairs = (ids) => ids.flatMap((a, i) => ids.slice(i + 1).map((b) => [a, b]));

function drawNet(view) {
  const { g, w, h } = fit(net);
  placeNodes(view.nodes, w, h);
  const cut = new Set(view.blocked);
  for (const [a, b] of pairs(view.nodes.map((n) => n.id))) {
    const p = spots[a];
    const q = spots[b];
    const isCut = cut.has(`${a}|${b}`);
    g.lineWidth = 1.5;
    g.strokeStyle = ink.line;
    g.beginPath();
    if (isCut) {
      // two loose ends with a gap between them
      g.moveTo(p.x, p.y);
      g.lineTo(p.x + (q.x - p.x) * 0.36, p.y + (q.y - p.y) * 0.36);
      g.moveTo(q.x, q.y);
      g.lineTo(p.x + (q.x - p.x) * 0.64, p.y + (q.y - p.y) * 0.64);
      g.setLineDash([3, 5]);
    } else {
      g.moveTo(p.x, p.y);
      g.lineTo(q.x, q.y);
    }
    g.stroke();
    g.setLineDash([]);
  }
  if (!still.matches) {
    for (const m of cluster.packets()) {
      const gone = m.lost ? 0.36 : 1;
      if (m.k > gone || m.k < 0) continue;
      const p = spots[m.from];
      const q = spots[m.to];
      if (!p || !q) continue;
      // Each direction keeps to its own side of the line.
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      const x = p.x + (q.x - p.x) * m.k - ((q.y - p.y) / len) * 5;
      const y = p.y + (q.y - p.y) * m.k + ((q.x - p.x) / len) * 5;
      g.globalAlpha = m.lost ? 1 - m.k / gone : 1;
      drawPacket(g, m, x, y);
      g.globalAlpha = 1;
    }
  }
  drawSlash(g);
}

function drawPacket(g, m, x, y) {
  g.beginPath();
  if (m.type === 'vote' || m.type === 'voted') {
    g.fillStyle = ink.hot;
    g.moveTo(x, y - 7);
    g.lineTo(x + 7, y);
    g.lineTo(x, y + 7);
    g.lineTo(x - 7, y);
    g.fill();
  } else if (m.type === 'snapshot' || m.n) {
    const s = m.type === 'snapshot' ? 18 : 10;
    g.fillStyle = ink.ink;
    g.fillRect(x - s / 2, y - s / 2, s, s);
  } else if (m.type === 'append') {
    g.fillStyle = ink.soft;
    g.arc(x, y, 3, 0, 7);
    g.fill();
  } else {
    g.strokeStyle = ink.soft;
    g.lineWidth = 1.5;
    g.arc(x, y, 3.5, 0, 7);
    g.stroke();
  }
}

// Click a world, slash across cables, or turn the whole scene.
const crosses = (a, b, c, d) => {
  const side = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
};
const at = (e) => {
  const r = stage.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};
const worldAt = (p) => Object.entries(spots).filter(([, q]) => q.z > 0.5 && Math.hypot(q.x - p.x, q.y - p.y) < q.r + 8)
  .sort(([, a], [, b]) => a.z - b.z)[0]?.[0];
stage.addEventListener('contextmenu', (e) => scene && e.preventDefault());
stage.addEventListener('pointerdown', (e) => {
  if (e.button === 1) return;
  const turn = Boolean(scene) && (e.button === 2 || e.shiftKey || picked('tool') === 'turn');
  slash = { trail: [at(e)], hit: new Set(), node: e.button ? null : e.target.closest('.node')?.dataset.id ?? worldAt(at(e)), moved: false, turn };
  stage.setPointerCapture(e.pointerId);
});
stage.addEventListener('pointermove', (e) => {
  const p = at(e);
  if (!slash) {
    if (!scene || e.target.closest('.node')) return;
    scene.hover = worldAt(p) ?? null;
    stage.style.cursor = scene.hover ? 'pointer' : '';
    return;
  }
  const last = slash.trail.at(-1);
  if (!slash.moved && Math.hypot(p.x - last.x, p.y - last.y) < 8) return;
  slash.moved = true;
  if (slash.turn) {
    scene.orbit(p.x - last.x, p.y - last.y);
    slash.trail = [p];
    return;
  }
  for (const [a, b] of pairs(Object.keys(spots))) {
    const id = `${a}|${b}`;
    if (slash.hit.has(id)) continue;
    const line = cable(a, b);
    if (!line.some((q, i) => i && q.z > 0.1 && line[i - 1].z > 0.1 && crosses(last, p, line[i - 1], q))) continue;
    slash.hit.add(id);
    cluster.act('cut', [[a, b]]);
  }
  slash.trail.push(p);
  if (slash.trail.length > 18) slash.trail.shift();
});
stage.addEventListener('pointerup', () => {
  if (slash && !slash.moved && slash.node) cluster.act('toggle', slash.node);
  slash = null;
});
stage.addEventListener('pointercancel', () => (slash = null));

// --- one-minute timeline ----------------------------------------------------
const WINDOW = 60000;
let lanes = {}; // id -> [{ role, term, from, to }]
let bad = [];
let laneBox = null;

function record(view) {
  for (const n of view.nodes) {
    const list = (lanes[n.id] ??= []);
    const role = n.role === 'precandidate' ? 'candidate' : n.role;
    const last = list.at(-1);
    if (last && last.role === role && last.term === n.term) last.to = view.now;
    else {
      if (last) last.to = view.now;
      list.push({ role, term: n.term, from: view.now, to: view.now });
    }
    while (list.length && list[0].to < view.now - WINDOW) list.shift();
  }
}

function drawLanes(view) {
  const { g, w, h } = fit($('lanes'));
  const left = 38;
  const plot = w - left - 2;
  const rowH = 30;
  const x = (t) => left + Math.max(0, 1 - (view.now - t) / WINDOW) * plot;
  g.font = '500 14px Geist, system-ui, sans-serif';
  g.textBaseline = 'middle';
  view.nodes.forEach((n, i) => {
    const y = i * rowH + 3;
    const bh = rowH - 8;
    g.fillStyle = ink.ink;
    g.fillText(n.id, 0, y + bh / 2);
    for (const s of lanes[n.id] ?? []) {
      const x0 = x(s.from);
      const sw = Math.max(1, x(s.to) - x0 - 1);
      if (s.role === 'leader') {
        g.fillStyle = ink.hot;
        g.fillRect(x0, y, sw, bh);
        const label = sw > 74 ? `Term ${s.term}` : `${s.term}`;
        if (g.measureText(label).width + 12 < sw) {
          g.fillStyle = '#0c0d0e';
          g.fillText(label, x0 + 7, y + bh / 2 + 1);
        }
      } else if (s.role === 'candidate') {
        g.fillStyle = ink.ink;
        g.fillRect(x0, y, sw, bh);
      } else if (s.role === 'dead') {
        g.strokeStyle = ink.soft;
        g.setLineDash([2, 4]);
        g.beginPath();
        g.moveTo(x0, y + bh / 2);
        g.lineTo(x0 + sw, y + bh / 2);
        g.stroke();
        g.setLineDash([]);
        if (sw > 60) {
          g.fillStyle = ink.bg;
          g.fillRect(x0 + 6, y, 42, bh);
          g.fillStyle = ink.soft;
          g.fillText('Killed', x0 + 7, y + bh / 2 + 1);
        }
      } else {
        g.fillStyle = ink.line;
        g.fillRect(x0, y + bh / 2 - 3, sw, 6);
      }
    }
  });
  // Answers per second share the same time axis, in their own panel.
  const top = view.nodes.length * rowH + 34;
  const base = h - 24;
  const max = Math.max(10, ...view.stats.perSecond);
  g.fillStyle = ink.soft;
  g.fillText(`Requests answered each second (peak ${Math.max(...view.stats.perSecond)})`, left, top - 16);
  g.strokeStyle = ink.line;
  g.beginPath();
  g.moveTo(left, base + 0.5);
  g.lineTo(w, base + 0.5);
  g.stroke();
  const sec = Math.floor(view.now / 1000);
  const bw = plot / 60;
  view.stats.perSecond.forEach((v, k) => {
    const x0 = left + (1 - (view.now - (sec - 60 + k) * 1000) / WINDOW) * plot;
    const bh = (v / max) * (base - top);
    const from = Math.max(left, x0 + 1);
    const to = Math.min(w, x0 + bw - 1);
    if (!v || to <= from) return;
    g.fillStyle = ink.ink;
    g.fillRect(from, base - bh, to - from, bh);
  });
  g.fillStyle = ink.soft;
  g.fillText('60 s ago', left, h - 9);
  g.textAlign = 'right';
  g.fillText('now', w, h - 9);
  g.textAlign = 'left';
  for (const t of bad) {
    if (t < view.now - WINDOW) continue;
    g.fillStyle = ink.hot;
    g.fillRect(x(t) - 1.5, 0, 3, base);
  }
  laneBox = { left, plot, rowH, top, base, now: view.now, sec };
}

$('lanes').addEventListener('pointermove', (e) => {
  const tip = $('tip');
  const b = laneBox;
  const mx = e.offsetX;
  const my = e.offsetY;
  const t = b.now - (1 - (mx - b.left) / b.plot) * WINDOW;
  const node = cluster.view.nodes[Math.floor(my / b.rowH)];
  let text = null;
  if (mx >= b.left && node) {
    const s = lanes[node.id]?.find((q) => q.from <= t && t <= q.to);
    if (s) text = `${node.id}: ${ROLE[s.role].toLowerCase()}, term ${s.term ?? 0}`;
  } else if (mx >= b.left && my > b.top) {
    const n = cluster.view.stats.perSecond[Math.floor(t / 1000) - b.sec + 60];
    if (n !== undefined) text = `${n} answered, ${Math.round((b.now - t) / 1000)} s ago`;
  }
  tip.hidden = !text;
  if (!text) return;
  tip.textContent = text;
  tip.style.left = `${Math.min(mx + 12, $('chart').clientWidth - tip.offsetWidth)}px`;
  tip.style.top = `${my - 40}px`;
});
$('lanes').addEventListener('pointerleave', () => ($('tip').hidden = true));

// --- panels -----------------------------------------------------------------
const say = (id, text) => {
  if ($(id).textContent !== text) $(id).textContent = text;
};
const ms = (v) => (v === null ? '–' : `${Math.round(v)} ms`);

function drawState(view) {
  const leaders = view.nodes.filter((n) => n.role === 'leader');
  const stuck = view.now - view.stats.lastDone > 1500;
  let state;
  if (leaders.length > 1) state = `${leaders.length} leaders at once`;
  else if (stuck) state = view.nodes.every((n) => !n.alive) ? 'Everything is dead' : 'No majority';
  else state = leaders.length ? `${leaders[0].id} is in charge` : 'Choosing a leader';
  say('state', state);
  say('substate', stuck ? 'Refusing to answer rather than guess' : `${view.stats.perSecond.at(-2)} requests a second`);
  const split = realities(view).length;
  say('realities', split > 1 ? `The sky is torn into ${split} realities` : '');
}

const HINTS = {
  stale_reads: 'Try splitting the network.',
  weak_quorum: 'Try isolating the leader, then repairing everything.',
  amnesia: 'Try killing everything, then repairing it.',
  no_dedupe: 'Try losing a lot of packets, so clients have to resend.',
  double_vote: 'Try killing the leader a few times.',
};
let shownViolation = null;
function drawVerdict(view) {
  const v = view.violation;
  $('verdict').classList.toggle('lied', Boolean(v));
  say('lies', view.violations >= 50 ? '50+' : String(view.violations));
  say('lies-label', view.violations === 1 ? 'broken promise' : 'broken promises');
  say('checked', view.stats.checked.toLocaleString('en'));
  say('p50', ms(view.stats.p50));
  say('p99', ms(view.stats.p99));
  say('story', v ? v.text : view.sabotage
    ? `A bug is planted, but nobody has noticed yet. ${HINTS[view.sabotage]}`
    : 'Every answer so far fits one consistent history. Your move.');
  if (v === shownViolation || v?.text === shownViolation?.text) return;
  shownViolation = v;
  $('proof').replaceChildren();
  if (v) bad.push(v.now ?? view.now);
  if (!v?.history) return;
  const t0 = Math.min(...v.history.map((q) => q.start));
  const span = Math.max(...v.history.map((q) => q.end)) - t0 || 1;
  for (const q of v.history) {
    const bar = el('i');
    bar.style.marginLeft = `${((q.start - t0) / span) * 100}%`;
    bar.style.width = `${((q.end - q.start) / span) * 100}%`;
    $('proof').append(el('div', {}, el('span', { textContent: `${q.client}: ${q.text}` }), el('span', {}, bar)));
  }
}

let logKey = '';
function drawLogs(view) {
  const top = Math.max(...view.nodes.map((n) => n.last ?? 0));
  const count = 9;
  const from = Math.max(1, top - count + 1);
  const key = JSON.stringify(view.nodes.map((n) => [n.last, n.commit, n.term, n.alive, n.tail?.at(-1)?.t]));
  if (key === logKey) return;
  logKey = key;
  const cols = Array.from({ length: Math.min(count, top) }, (_, k) => from + k);
  const head = el('tr', {}, el('th', { textContent: 'Entry' }), ...cols.map((i) => el('th', { textContent: i, scope: 'col' })));
  const rows = view.nodes.map((n) => el('tr', {},
    el('th', { textContent: n.id, scope: 'row' }),
    ...cols.map((i) => {
      const e = n.tail?.find((q) => q.i === i);
      if (!e) return el('td', { textContent: i <= (n.snapIndex ?? 0) ? 'in snapshot' : '' });
      return el('td', { className: i <= n.commit ? 'c' : 'u' }, e.s, el('small', { textContent: `term ${e.t}` }));
    })));
  $('logs').replaceChildren(el('thead', {}, head), el('tbody', {}, ...rows));
}

let feedTop = 0;
function drawFeed(view) {
  const newest = view.feed.at(-1)?.id ?? 0;
  if (newest === feedTop) return;
  feedTop = newest;
  $('feed').replaceChildren(...[...view.feed].reverse().map((e) =>
    el('li', { className: e.kind }, el('time', { textContent: `${(e.at / 1000).toFixed(1)} s` }), el('span', { textContent: e.text }))));
}

// --- missions ---------------------------------------------------------------
const memo = {};
const MISSIONS = [
  ['Regime change', 'Kill the leader and wait for a new one.', (v) => {
    const l = v.nodes.find((n) => n.role === 'leader');
    if (memo.leader && v.nodes.find((n) => n.id === memo.leader.id)?.alive === false) memo.killed = memo.leader;
    if (l) memo.leader = { id: l.id, term: l.term };
    return Boolean(memo.killed && l && l.term > memo.killed.term);
  }],
  ['Two kings', 'Get two machines to believe they are leader at the same moment.', (v) =>
    v.nodes.filter((n) => n.role === 'leader').length > 1],
  ['Gridlock', 'Stop the database from answering without killing anything.', (v) =>
    v.nodes.every((n) => n.alive) && v.now - v.stats.lastDone > 2500],
  ['Phoenix', 'Kill all five, then get it answering again.', (v) => {
    if (v.nodes.every((n) => !n.alive)) memo.blackout = v.now;
    return Boolean(memo.blackout && v.stats.lastDone > memo.blackout);
  }],
  ['Hold the line', 'Let the chaos monkey rage for 60 seconds with no broken promise.', (v) => {
    if (!v.monkey || v.violations) memo.monkey = null;
    else memo.monkey ??= v.now;
    return Boolean(memo.monkey && v.now - memo.monkey > 60000);
  }],
  ['Catch a liar', 'Plant a bug, then create the chaos that exposes it.', (v) => Boolean(v.sabotage && v.violations)],
];
const done = new Set(store.get('missions', []));
$('missions').append(...MISSIONS.map(([name, how]) =>
  el('li', { className: done.has(name) ? 'done' : '' }, el('div', {}, el('strong', { textContent: name }), el('span', { textContent: how })))));
function checkMissions(view) {
  MISSIONS.forEach(([name, , test], i) => {
    if (!test(view) || done.has(name)) return;
    done.add(name);
    $('missions').children[i].className = 'done';
    store.set('missions', [...done]);
  });
}

// --- controls ---------------------------------------------------------------
document.querySelectorAll('[data-act]').forEach((b) =>
  b.addEventListener('click', () => cluster.act(b.dataset.act)));
$('monkey').addEventListener('click', () => cluster.act('monkey', !cluster.view.monkey));
$('pause').addEventListener('click', () => {
  paused = !paused;
  $('pause').setAttribute('aria-pressed', paused);
  $('pause').textContent = paused ? 'Resume' : 'Pause';
});
$('delay').addEventListener('input', (e) => cluster.act('delay', Number(e.target.value)));
$('loss').addEventListener('input', (e) => cluster.act('loss', e.target.value / 100));
$('speed').value = store.get('speed', 45);
$('speed').addEventListener('input', (e) => store.set('speed', Number(e.target.value)));
$('bug').append(
  new Option('No bug, correct code', ''),
  ...Object.entries({
    stale_reads: 'Leader never double-checks reads', weak_quorum: 'One copy counts as saved',
    amnesia: 'Disk lies about saving', no_dedupe: 'Resent writes run twice', double_vote: 'Machines vote twice',
  }).map(([v, t]) => Object.assign(new Option(t, v), { title: SABOTAGE[v] })));
$('bug').addEventListener('change', (e) => cluster.act('sabotage', e.target.value || null));

for (const id of ['op', 'key', 'value']) {
  $(id).value = store.get(id, $(id).value);
  $(id).addEventListener('input', () => store.set(id, $(id).value));
}
const showValue = () => ($('value-row').hidden = $('op').value !== 'put');
$('op').addEventListener('change', showValue);
showValue();
let asked = 0;
$('ask').addEventListener('submit', async (e) => {
  e.preventDefault();
  const op = { op: $('op').value, key: $('key').value.trim() };
  if (op.op === 'put') op.value = $('value').value;
  const word = { del: 'delete' }[op.op] ?? op.op;
  const name = `${word} ${op.key}${op.op === 'put' ? ` = ${op.value}` : ''}`;
  const li = el('li', { textContent: `${name}: waiting for a majority…` });
  if (!asked++) $('answers').replaceChildren();
  $('answers').prepend(li);
  while ($('answers').children.length > 5) $('answers').lastChild.remove();
  const r = await cluster.ask(op);
  const said = {
    get: () => r.result.value ?? 'nothing stored',
    incr: () => (r.result.ok ? `now ${r.result.value}` : 'refused, because the value is text'),
  }[op.op] ?? (() => 'saved on a majority');
  li.textContent = r.error
    ? `${name}: no majority answered in time`
    : `${name}: ${said()}`;
});

function drawControls(view) {
  $('monkey').setAttribute('aria-pressed', view.monkey);
  const sync = (id, v) => {
    if (document.activeElement !== $(id) || view.monkey) $(id).value = v;
  };
  sync('delay', view.net.delay);
  sync('loss', view.net.loss * 100);
  if (document.activeElement !== $('bug')) $('bug').value = view.sabotage ?? '';
  say('speed-out', `${speed().toFixed(2)}×`);
  say('delay-out', `${Math.round(view.net.delay)} ms`);
  say('loss-out', `${Math.round(view.net.loss * 100)}%`);
}

// --- boot -------------------------------------------------------------------
function use(mode, practice) {
  cluster = practice ?? (mode === 'live' ? live : (sim ??= new Simulated()));
  lanes = {};
  bad = [];
  feedTop = 0;
  logKey = '';
  shownViolation = null;
  $('proof').replaceChildren();
  for (const k of Object.keys(memo)) delete memo[k];
  $('speed-row').hidden = $('pause').hidden = mode === 'live';
  say('pace', mode === 'live' ? 'Real packets, drawn in slow motion' : '');
  $(`mode-${mode}`).checked = true;
}
document.querySelectorAll('[name=mode]').forEach((r) => r.addEventListener('change', () => use(r.value)));

// --- masterclass --------------------------------------------------------------
// Lessons get a practice cluster of their own; yours carries on untouched.
let before = null;
function practise(name, pace) {
  before ??= cluster === live ? 'live' : 'sim';
  document.body.classList.add(name);
  use('sim', new Simulated());
  cluster.pace = pace;
  document.querySelector('[name=camera][value=orbit]').checked = true;
  scrollTo(0, 0);
  scene?.rebuild();
  const mine = cluster;
  return { act: (act, arg) => mine.act(act, arg), ask: (op) => mine.ask(op), view: () => mine.view };
}
function resume() {
  document.body.classList.remove('class', 'judge', 'deck', 'names');
  if (scene) Object.assign(scene, { shot: null, journey: null, solo: null });
  use(before);
  before = null;
}

const school = new Masterclass($('class'), {
  load: () => store.get('class', {}),
  save: (p) => store.set('class', p),
  start: () => practise('class', 0.3),
  moved: () => scene?.nudge(),
  stop() {
    resume();
    invite();
    $('learn').focus();
  },
});
function invite() {
  const n = school.progress.done.length;
  $('learn').textContent = `${!n ? 'Start' : n < LESSONS.length ? 'Continue' : 'Open'} the masterclass`;
}
invite();

// --- presentation ---------------------------------------------------------------
const deck = new Deck($('deck'), {
  start: () => practise('deck', 0.3),
  show(slide, first) {
    cluster.pace = slide.pace ?? 0.3;
    document.body.classList.toggle('names', Boolean(slide.names));
    if (!scene) return;
    scene.solo = slide.solo ?? null;
    if (slide.build && !first) scene.rebuild();
    scene.fly(slide.shot, slide.move);
  },
  stop() {
    resume();
    $('present').focus();
  },
  class: () => school.enter(),
});
const deckSpace = () => (wide.matches
  ? { left: innerWidth * 0.46, right: 0, top: 34, bottom: 84 }
  // Narrow: the words sit at the bottom and the scene gets whatever is above them.
  : { left: 0, right: 0, top: 40, bottom: stage.clientHeight - ($('deck').querySelector('.page').firstElementChild?.offsetTop ?? stage.clientHeight / 2) + 44 });
$('present').addEventListener('click', () => deck.enter());
$('learn').addEventListener('click', () => school.enter());

new ResizeObserver(() => ($('views').style.bottom = wide.matches ? `${$('verdict').offsetHeight + 60}px` : '')).observe($('verdict'));
let onScreen = true; // no point drawing space while reading the tables below
new IntersectionObserver(([e]) => (onScreen = e.isIntersecting)).observe(stage);
$('space').hidden = $('views').hidden = !scene;
let previous = performance.now();
let slowAt = 0;
function loop(t) {
  const dt = Math.min(100, t - previous);
  previous = t;
  cluster.frame(dt);
  const { view } = cluster;
  if (view) {
    drawNodes(view);
    if (onScreen) {
      if (scene) {
        drawSpace(view, dt);
        drawSlash(fit(net).g);
      } else drawNet(view);
      moveLabels();
    }
    record(view);
    if (school.open) {
      school.tick(view);
      const cue = school.cue;
      cluster.pace = cue.pace;
      document.body.classList.toggle('judge', cue.verdict);
    } else if (deck.open) deck.tick(view);
    else checkMissions(view);
    if (t > slowAt) {
      slowAt = t + 100;
      drawState(view);
      drawVerdict(view);
      drawLanes(view);
      drawLogs(view);
      drawFeed(view);
      drawControls(view);
    }
  }
  requestAnimationFrame(loop);
}

readColours();

live = await Live.connect();
$('modes').hidden = !live;
use(live ? 'live' : 'sim');
requestAnimationFrame(loop);
