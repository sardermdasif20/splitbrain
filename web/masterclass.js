// The lesson panel: draws whatever course.js says and passes clicks back to it.
import { LESSONS, Lesson } from './course.js';
import { turn } from './transitions.js';

const h = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(Boolean));
  return e;
};
const paragraphs = (text) => text.split('\n\n').filter(Boolean).map((t) => h('p', { textContent: t }));

export class Masterclass {
  /** hooks: start() -> host for a fresh cluster, stop(), load(), save(progress) */
  constructor(panel, hooks) {
    this.panel = panel;
    this.hooks = hooks;
    this.progress = { done: [], exam: null, ...hooks.load() };
    this.run = null;
    this.voice = false;
  }

  get open() {
    return !this.panel.hidden;
  }
  /** What the stage should know: camera target, machines to point at, pace. */
  get cue() {
    const s = this.open && this.run && !this.run.finished ? this.run.step : null;
    if (!s || !this.view) return { focus: [], target: [], pace: 0.3, verdict: false };
    const ids = (f) => (typeof f === 'function' ? f(this.view, this.run.m) : []);
    return {
      focus: s.focus === 'hole' ? 'hole' : ids(s.focus),
      target: this.run.complete ? [] : ids(s.target),
      pace: this.run.complete ? (s.hold ? 0.02 : 0.3) : s.pace ?? (this.run.assisting ? 0.6 : 0.3),
      verdict: Boolean(s.verdict),
    };
  }

  enter() {
    this.panel.hidden = false;
    this.host = this.hooks.start();
    this.syllabus();
  }

  leave() {
    this.hush();
    this.run = null;
    this.panel.hidden = true;
    this.hooks.stop();
  }

  syllabus() {
    this.hush();
    this.run = null;
    const { done, exam } = this.progress;
    const next = LESSONS.findIndex((l) => !done.includes(l.title));
    const all = next < 0;
    this.show(
      h('h2', { textContent: 'Masterclass', tabIndex: -1 }),
      h('p', { textContent: all
        ? 'You have finished every lesson. Go back to any of them, or rehearse your summary.'
        : 'Learn how databases survive crashes by causing them. Each lesson runs on its own practice cluster, so nothing you break here matters.' }),
      h('ol', { className: 'lessons' }, ...LESSONS.map((l, i) => {
        const finished = done.includes(l.title);
        const b = h('button', { type: 'button', className: finished ? 'done' : '' },
          h('strong', { textContent: l.title }),
          h('span', { textContent: l.exam && exam !== null ? `Best score: ${exam} of ${l.steps.length}` : l.goal }));
        if (finished) b.setAttribute('aria-label', `${l.title}, finished`);
        b.addEventListener('click', () => this.begin(i));
        return h('li', {}, b);
      })),
      h('div', { className: 'foot' },
        this.button('Leave', () => this.leave()),
        all ? this.button('Rehearse summary', () => this.summary(), true)
          : this.button(done.length ? 'Continue' : 'Start', () => this.begin(next), true)),
    );
  }

  begin(i) {
    this.host = this.hooks.start();
    this.view = this.host.view();
    this.number = i;
    this.run = new Lesson(LESSONS[i], this.host);
    this.go(0);
  }

  go(step) {
    this.run.go(step, this.view);
    this.hush();
    this.wasBroken = false;
    if (this.run.finished) this.finish();
    else {
      this.draw();
      this.speak();
    }
  }

  finish() {
    const { lesson, right } = this.run;
    const { done } = this.progress;
    if (!done.includes(lesson.title)) done.push(lesson.title);
    if (lesson.exam) this.progress.exam = Math.max(this.progress.exam ?? 0, right);
    this.hooks.save(this.progress);
    if (lesson.exam) return this.summary(right);
    this.show(
      h('h2', { textContent: 'Lesson finished', tabIndex: -1 }),
      h('p', { textContent: 'Say this out loud in your own words. It makes a strong interview answer:' }),
      h('blockquote', { textContent: lesson.line }),
      h('div', { className: 'foot' },
        this.button('All lessons', () => this.syllabus()),
        this.button(LESSONS[this.number + 1].exam ? 'Take the exam' : 'Next lesson', () => this.begin(this.number + 1), true)),
    );
  }

  summary(score) {
    this.run = null;
    const lines = LESSONS.filter((l) => l.line).map((l) => l.line);
    const copy = this.button('Copy', async () => {
      try {
        await navigator.clipboard.writeText(lines.join('\n\n'));
        copy.textContent = 'Copied';
      } catch {
        copy.textContent = 'Select the text to copy';
      }
    });
    const total = LESSONS.at(-1).steps.length;
    this.show(
      h('h2', { textContent: score === undefined ? 'Your summary' : `${score} of ${total} right the first time`, tabIndex: -1 }),
      h('p', { textContent: score === undefined || score >= total - 1
        ? 'If you can explain each of these without looking, you understand how this database works.'
        : 'Go back to the lessons behind the ones you missed, then try again. These are the points to know:' }),
      h('ol', { className: 'lines' }, ...lines.map((t) => h('li', { textContent: t }))),
      h('div', { className: 'foot' }, copy, this.button('All lessons', () => this.syllabus(), true)),
    );
  }

  // --- one step -------------------------------------------------------------
  draw() {
    const { run } = this;
    const { lesson, step, index, kind, complete } = run;
    const text = typeof step.text === 'function' ? step.text(this.view) : step.text ?? '';
    const dots = h('div', { className: 'dots' }, ...lesson.steps.map((_, i) => h('i', { className: i < index ? 'past' : i === index ? 'now' : '' })));
    dots.setAttribute('role', 'img');
    dots.setAttribute('aria-label', `Step ${index + 1} of ${lesson.steps.length}`);
    const body = [];
    if (kind === 'quiz') body.push(h('h3', { textContent: step.ask, tabIndex: -1 }), this.quiz(step));
    else if (kind === 'do') {
      const buttons = (step.actions ?? []).map((a) => this.button(a.label, () => run.do(a)));
      body.push(
        h('h3', { textContent: step.task, tabIndex: -1 }), ...paragraphs(text),
        complete ? null : buttons.length ? h('div', { className: 'acts' }, ...buttons) : null,
        h('div', { className: 'result', hidden: !complete }, complete ? h('p', { textContent: run.result }) : null),
      );
    } else body.push(...paragraphs(text));

    const voice = this.button('Read aloud', () => {
      this.voice = !this.voice;
      voice.setAttribute('aria-pressed', this.voice);
      if (this.voice) this.speak();
      else this.hush();
    });
    voice.setAttribute('aria-pressed', this.voice);
    voice.hidden = !('speechSynthesis' in window);
    const help = kind === 'do' && !complete && step.assist && this.button(run.assisting ? 'Showing you…' : 'Show me', () => {
      run.assisting = true;
      help.textContent = 'Showing you…';
      help.disabled = true;
    });
    if (help) help.disabled = run.assisting;
    const last = index === lesson.steps.length - 1;
    const next = this.button(last ? 'Finish' : 'Next', () => this.go(index + 1), true);
    next.disabled = !complete;
    this.show(
      h('div', { className: 'top' }, h('h2', { textContent: lesson.title, tabIndex: -1 }), dots),
      h('div', { className: 'body' }, ...body),
      h('div', { className: 'tools' }, voice, this.button('Restart lesson', () => this.begin(this.number)), this.button('All lessons', () => this.syllabus())),
      h('div', { className: 'foot' }, help, next),
    );
  }

  quiz(step) {
    const { run } = this;
    return h('div', { className: 'quiz' }, ...step.options.map(([label, why], i) => {
      const picked = run.picks.includes(i);
      const b = h('button', { type: 'button', className: picked ? (i === step.answer ? 'right' : 'wrong') : '' },
        h('strong', { textContent: label }), picked ? h('span', { textContent: why }) : null);
      b.disabled = run.complete || picked;
      b.addEventListener('click', () => {
        run.pick(i);
        this.draw();
        this.speak(why);
      });
      return b;
    }));
  }

  button(label, onclick, primary = false) {
    const b = h('button', { type: 'button', textContent: label, className: primary ? 'primary' : '' });
    b.addEventListener('click', onclick);
    return b;
  }

  show(...kids) {
    const fresh = this.run !== this.shownRun || this.run?.index !== this.shownStep;
    const back = this.shownRun === this.run ? this.run?.index < this.shownStep : !this.run && Boolean(this.shownRun);
    const content = kids.filter(Boolean);
    if (fresh && this.shownRun !== undefined) {
      // A new lesson turns like a cube, a new step like a page.
      turn(this.panel, content, { style: this.shownRun === this.run ? 'page' : 'cube', back, pieces: content.filter((e) => !e.classList.contains('foot')) });
      this.panel.scrollTop = 0;
      this.hooks.moved?.();
    } else this.panel.replaceChildren(...content);
    this.shownRun = this.run;
    this.shownStep = this.run?.index;
    // Keyboard and screen reader users land on what just changed.
    const find = (q) => [...this.panel.querySelectorAll(q)].find((e) => !e.closest('.leaving'));
    (fresh ? find('h3') ?? find('h2') : find('.primary:not(:disabled)'))?.focus({ preventScroll: true });
  }

  /** Called every frame with the practice cluster's state. */
  tick(view) {
    this.view = view;
    if (!this.run || this.run.finished || this.run.complete) return;
    this.run.tick(view);
    if (!this.run.complete) return;
    this.draw();
    this.speak(this.run.result);
  }

  // --- voice ----------------------------------------------------------------
  hush() {
    window.speechSynthesis?.cancel();
  }
  speak(text) {
    if (!this.voice || !this.run || this.run.finished) return;
    this.hush();
    const s = this.run.step;
    const body = typeof s.text === 'function' ? s.text(this.view) : s.text ?? '';
    speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(text ?? [s.ask ?? s.task, body].filter(Boolean).join(' ')), { lang: 'en' }));
  }
}
