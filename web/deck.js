// A slide deck that flies through the live scene. Each slide is a camera shot,
// a few words, and sometimes an attack on a real running cluster.
import { turn } from './transitions.js';

const leader = (v) => v.nodes.filter((n) => n.role === 'leader').sort((a, b) => b.term - a.term)[0];

// shot:  at (machine id, 'leader' or null for the centre), high (radians above
//        the plane), turn (radians around; for a
//        leader, measured from the side that faces away from the centre), reach (how much of the world to fit)
// move:  camera flight (glide, arc, dive)   style: how the words turn
// acts:  [milliseconds after arriving, action, argument]
export const SLIDES = [
  {
    title: 'SplitBrain', text: 'A database that keeps its promises while its machines are dying.',
    shot: { at: null, high: 0.3, turn: 0.5, reach: 8.5 }, move: 'glide', style: 'fly', build: true,
    say: 'This is a distributed database. What is behind me is not a video. It is five copies of it running right now.',
  },
  {
    title: 'One machine is one accident away', text: 'A failed disk, a tripped cable, a bad update. If your data lives in one place, so does your risk.',
    shot: { at: 'n3', high: 0.22, turn: -0.5, reach: 3.1 }, move: 'dive', style: 'cube', solo: 'n3',
    say: 'Start with the problem. Everything on one machine means one failure can take the service down, or lose the data.',
  },
  {
    title: 'So keep five copies', text: 'Now a new problem: five machines that must agree on everything, over a network that can fail at any moment.',
    shot: { at: null, high: 0.75, turn: 0.1, reach: 9 }, move: 'arc', style: 'fold',
    say: 'Copies are easy. Agreement is the hard part, because messages get lost and machines stop without warning.',
  },
  {
    title: 'One leads, four follow', text: 'The machines elect a leader. Every change goes through it, in one order, so the copies cannot drift apart.',
    shot: { at: 'leader', high: 0.4, turn: 0.55, reach: 5 }, move: 'glide', style: 'cube', names: true,
    live: (v) => (leader(v) ? `Right now ${leader(v).id} leads, in term ${leader(v).term}` : 'Electing a leader'),
    say: 'The method is called Raft. The sun is the leader. Votes decide who leads, and a majority is needed to win.',
  },
  {
    title: 'Three of five make it permanent', text: 'Once a majority has a change on disk, it is history. Like anything that crosses the edge of a black hole, it never comes back.',
    shot: { at: null, high: 0.5, turn: -0.9, reach: 5.6 }, move: 'dive', style: 'fly',
    live: (v) => `${Math.max(...v.nodes.map((n) => n.commit ?? 0)).toLocaleString('en')} entries committed so far`,
    say: 'This is the key rule. Any two majorities share at least one machine, so a confirmed write is always known to someone in the next majority.',
  },
  {
    title: 'Kill the leader', text: 'The others notice the silence, hold an election, and carry on without it.',
    shot: { at: null, high: 0.55, turn: 0.35, reach: 8.6 }, move: 'arc', style: 'cube', names: true, pace: 0.16,
    acts: [[2200, 'killLeader']],
    live: (v) => {
      const gone = v.nodes.find((n) => !n.alive);
      if (!gone) return 'Watch the sun';
      return leader(v) ? `${gone.id} died. ${leader(v).id} took over in term ${leader(v).term}` : `${gone.id} is dead. Nobody is in charge`;
    },
    say: 'This is happening live. At normal speed the change of leader takes about a second. Here it is slowed down so you can see the votes, the orange diamonds.',
  },
  {
    title: 'Tear the network in two', text: 'Both sides are healthy, but only one has a majority. The smaller side goes quiet instead of guessing.',
    shot: { at: null, high: 1.2, turn: 0, reach: 10.4 }, move: 'dive', style: 'fold', names: true, pace: 0.3,
    acts: [[1900, 'splitBrain']],
    live: (v) => {
      if (!v.blocked.length) return 'One network, one reality';
      // Until the larger side has voted, the only leader is the one that was cut off.
      const far = (n) => v.blocked.filter((p) => p.split('|').includes(n.id)).length;
      const able = v.nodes.find((n) => n.role === 'leader' && far(n) < 3);
      return able ? `Two realities. Only the side led by ${able.id} can save anything` : 'Two realities. The larger side is electing a leader';
    },
    say: 'This failure is where the name comes from. If both sides accepted writes you would get two different truths, a split brain. Here that cannot happen.',
  },
  {
    title: 'Tested by 3,000 disasters', text: 'A simulator crashed machines, cut links and lost messages while an independent judge checked every answer.',
    facts: [['1.18 million', 'operations checked'], ['17,936', 'elections'], ['0', 'broken promises']],
    shot: { at: null, high: 0.9, turn: -0.4, reach: 11.5 }, move: 'arc', style: 'cube',
    say: 'Each of the 3,000 runs comes from one seed, so any failure can be replayed exactly. To check the judge itself, five bugs can be planted, and it catches all of them.',
  },
  {
    title: 'Now try to break it', text: 'Raft, storage, networking, the checker and this 3D engine are all written from scratch, with no outside libraries.',
    shot: { at: null, high: 0.45, turn: 0.6, reach: 7.4 }, move: 'dive', style: 'fly', names: true, last: true,
    say: 'Hand over the mouse. Let them kill machines and cut cables. That is the best part of the demo.',
  },
];

const AUTO = 9000;

const h = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(Boolean));
  return e;
};

export class Deck {
  /** hooks: start() -> host, stop(), show(slide, first), class() */
  constructor(root, hooks) {
    this.root = root;
    this.hooks = hooks;
    this.index = -1;
    this.timers = [];
    this.page = h('div', { className: 'page' });
    this.page.setAttribute('aria-live', 'polite');
    this.notes = h('p', { className: 'notes', hidden: true });
    const key = (label, run, className = '') => {
      const b = h('button', { type: 'button', textContent: label, className });
      b.addEventListener('click', run);
      return b;
    };
    this.back = key('Back', () => this.step(-1));
    this.next = key('Next', () => this.step(1), 'primary');
    this.auto = key('Play', () => this.play(!this.playing));
    this.noteKey = key('Notes', () => this.note(this.notes.hidden));
    this.full = key('Full screen', () => this.fullscreen());
    this.full.hidden = !document.fullscreenEnabled;
    this.dots = h('div', { className: 'dots' }, ...SLIDES.map((s, i) => {
      const b = key('', () => this.go(i));
      b.setAttribute('aria-label', `Slide ${i + 1}: ${s.title}`);
      return b;
    }));
    root.append(this.page, this.notes, h('div', { className: 'bar' }, this.dots,
      h('div', { className: 'keys' }, key('Leave', () => this.leave()), this.full, this.noteKey, this.auto, this.back, this.next)));
    addEventListener('keydown', (e) => this.key(e));
  }

  get open() {
    return !this.root.hidden;
  }
  get slide() {
    return SLIDES[this.index];
  }

  enter() {
    this.host = this.hooks.start();
    this.root.hidden = false;
    this.index = -1;
    this.page.replaceChildren();
    this.go(0);
    this.next.focus({ preventScroll: true });
  }

  leave() {
    if (!this.open) return;
    this.clear();
    this.play(false);
    this.root.hidden = true;
    if (document.fullscreenElement) document.exitFullscreen();
    this.hooks.stop();
  }

  clear() {
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }

  step(by) {
    const to = this.index + by;
    if (to >= 0 && to < SLIDES.length) this.go(to);
  }

  go(i) {
    if (i === this.index) return;
    const back = i < this.index;
    const first = this.index < 0;
    this.index = i;
    const s = this.slide;
    this.clear();
    this.host.act('heal');
    for (const [after, name, arg] of s.acts ?? []) this.timers.push(setTimeout(() => this.host.act(name, arg), after));

    const title = h(i ? 'h2' : 'h1', {}, ...s.title.split(' ').flatMap((w, k) => [k ? ' ' : '', h('span', { textContent: w })]));
    this.line = s.live ? h('p', { className: 'live', textContent: s.live(this.host.view()) }) : null;
    const facts = s.facts && h('dl', {}, ...s.facts.map(([n, what]) => h('div', {}, h('dt', { textContent: what }), h('dd', { textContent: n }))));
    let end = null;
    if (s.last) {
      end = h('div', { className: 'end' });
      for (const [label, run] of [['Open the controls', () => this.leave()], ['Take the masterclass', () => { this.leave(); this.hooks.class(); }]]) {
        const b = h('button', { type: 'button', textContent: label });
        b.addEventListener('click', run);
        end.append(b);
      }
    }
    const parts = [title, h('p', { className: 'text', textContent: s.text }), facts, this.line, end].filter(Boolean);
    turn(this.page, parts, { style: s.style, back, pieces: [...title.children, ...parts.slice(1)] });
    this.hooks.show(s, first);

    this.notes.textContent = s.say;
    this.back.disabled = i === 0;
    this.next.disabled = i === SLIDES.length - 1;
    [...this.dots.children].forEach((d, k) => d.setAttribute('aria-current', k === i));
    if (this.playing) this.queue();
  }

  /** Called every frame: keep the live line true. */
  tick(view) {
    const text = this.line && this.slide?.live?.(view);
    if (text && this.line.textContent !== text) this.line.textContent = text;
  }

  play(on) {
    this.playing = on;
    this.auto.setAttribute('aria-pressed', on);
    this.auto.textContent = on ? 'Pause' : 'Play';
    clearTimeout(this.ahead);
    if (on) this.queue();
  }
  queue() {
    clearTimeout(this.ahead);
    if (this.index === SLIDES.length - 1) return this.play(false);
    this.ahead = setTimeout(() => this.step(1), AUTO);
  }

  note(on) {
    this.notes.hidden = !on;
    this.noteKey.setAttribute('aria-pressed', on);
  }

  fullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  }

  key(e) {
    if (!this.open || e.ctrlKey || e.metaKey || e.altKey) return;
    const onButton = e.target.closest?.('button');
    const act = {
      ArrowRight: () => this.step(1), PageDown: () => this.step(1), ' ': () => this.step(1),
      ArrowLeft: () => this.step(-1), PageUp: () => this.step(-1),
      Home: () => this.go(0), End: () => this.go(SLIDES.length - 1),
      Escape: () => this.leave(), f: () => this.fullscreen(), n: () => this.note(this.notes.hidden),
    }[e.key];
    if (!act || (e.key === ' ' && onButton)) return; // space presses the focused button
    e.preventDefault();
    act();
  }
}
