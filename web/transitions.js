// 3D page turns, shared by the slide deck and the lesson panel. The old content
// leaves as a picture of itself while the new content arrives, so the page is
// usable at once: nothing waits for an animation.
const still = matchMedia('(prefers-reduced-motion: reduce)');
const OUT = 'cubic-bezier(.5, 0, .8, .4)';
const IN = 'cubic-bezier(.16, .9, .25, 1)';

// Each style gives the first and last frame of a move; `d` is 1 going forward, -1 back.
const STYLES = {
  cube: (d) => ({
    out: { transform: `translateZ(-420px) rotateY(${-78 * d}deg) translateZ(420px)`, opacity: 0 },
    in: { transform: `translateZ(-420px) rotateY(${78 * d}deg) translateZ(420px)`, opacity: 0 },
  }),
  fly: (d) => ({
    out: { transform: `translateZ(${d > 0 ? 620 : -1100}px)`, opacity: 0, filter: 'blur(8px)' },
    in: { transform: `translateZ(${d > 0 ? -1100 : 620}px)`, opacity: 0, filter: 'blur(8px)' },
  }),
  fold: (d) => ({
    out: { transform: `translateY(${-90 * d}px) rotateX(${62 * d}deg)`, opacity: 0 },
    in: { transform: `translateY(${120 * d}px) rotateX(${-62 * d}deg)`, opacity: 0 },
  }),
  page: (d) => ({
    out: { transform: `translateX(${-70 * d}px) rotateY(${-38 * d}deg) translateZ(-160px)`, opacity: 0 },
    in: { transform: `translateX(${90 * d}px) rotateY(${38 * d}deg) translateZ(-160px)`, opacity: 0 },
  }),
};
const REST = { transform: 'none', opacity: 1, filter: 'none' };

/**
 * Swap what is inside `stage` for `next` (an array of elements).
 * options: style, back, pieces (elements of `next` that arrive one after another)
 */
export function turn(stage, next, { style = 'page', back = false, pieces = next } = {}) {
  stage.querySelectorAll(':scope > .leaving').forEach((e) => e.remove());
  const old = [...stage.childNodes];
  if (still.matches || !old.length || !stage.animate) {
    stage.replaceChildren(...next);
    if (stage.animate) stage.animate([{ opacity: 0 }, { opacity: 1 }], 160);
    return;
  }
  const move = STYLES[style](back ? -1 : 1);
  const ghost = Object.assign(document.createElement('div'), { className: 'leaving', inert: true });
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.height = `${stage.clientHeight}px`;
  const shift = stage.scrollTop;
  ghost.append(...old);
  if (shift) ghost.style.marginTop = `${-shift}px`;
  stage.replaceChildren(...next, ghost);
  ghost.animate([REST, move.out], { duration: 420, easing: OUT, fill: 'forwards' }).finished
    .then(() => ghost.remove(), () => ghost.remove());
  pieces.forEach((e, i) => e.animate([move.in, REST], { duration: 760, delay: 140 + Math.min(i, 8) * 70, easing: IN, fill: 'backwards' }));
}
