// The 3D scene, in plain WebGL2. It only ever reads the cluster's view:
//   leader        = a sun, which is what lights every other machine
//   ring of cubes = that machine's log; solid once committed, outline before
//   black hole    = the committed history: what falls in can never come back
//   torn sky      = machines that cannot reach each other live in separate realities
import { SHADERS } from './shaders.js';

const MAIN = [0.16, 0.62, 1];
const OTHER = [[1, 0.16, 0.5], [0.42, 1, 0.22], [0.55, 0.25, 1], [0.1, 1, 0.7], [1, 0.85, 0.2]];
const HOT = [1, 0.31, 0.02];
const WORLDS = [ // low, high, detail, how banded
  [[0.02, 0.1, 0.24], [0.1, 0.36, 0.28], [0.75, 0.85, 0.9], 0],
  [[0.42, 0.2, 0.1], [0.75, 0.52, 0.32], [0.85, 0.75, 0.6], 1],
  [[0.16, 0.07, 0.26], [0.4, 0.2, 0.55], [0.8, 0.6, 0.95], 0],
  [[0.3, 0.5, 0.62], [0.7, 0.82, 0.9], [0.95, 0.98, 1], 0.15],
  [[0.05, 0.2, 0.2], [0.22, 0.5, 0.42], [0.6, 0.85, 0.62], 1],
];

const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const mix = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const spread = () => unit([Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5]);
const TILT = unit([0.24, 1, 0.16]);

/** Which machines can still reach each other. The biggest group is reality 0. */
export function realities(view) {
  const up = view.nodes.filter((n) => n.alive).map((n) => n.id);
  const cut = new Set(view.blocked);
  const groups = [];
  const seen = new Set();
  for (const id of up) {
    if (seen.has(id)) continue;
    const group = [id];
    seen.add(id);
    for (const a of group) {
      for (const b of up) {
        if (seen.has(b) || cut.has(`${a}|${b}`) || cut.has(`${b}|${a}`)) continue;
        seen.add(b);
        group.push(b);
      }
    }
    groups.push(group);
  }
  return groups.sort((a, b) => b.length - a.length);
}

export class Multiverse {
  static create(canvas) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    if (!gl) return null;
    try {
      return new Multiverse(canvas, gl);
    } catch (err) {
      console.warn('3D view unavailable, using the flat one.', err);
      return null;
    }
  }

  constructor(canvas, gl) {
    this.canvas = canvas;
    this.gl = gl;
    this.hdr = Boolean(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    this.programs = Object.fromEntries(Object.entries(SHADERS).map(([k, [v, f]]) => [k, this.program(v, f)]));
    this.meshes();
    this.nodes = new Map();
    this.links = new Map();
    this.sparks = [];
    this.waves = [];
    this.wreck = [];
    this.falling = [];
    this.time = 0;
    this.scale = 0.8; // sharpness; lowered when the machine cannot keep up
    this.cost = 12;
    this.rift = 0;
    this.power = 1;
    this.anger = 0;
    this.shock = 0;
    this.mode = 'orbit';
    this.yaw = 0.35;
    this.pitch = 0;
    this.pad = { left: 0, right: 0, bottom: 0, top: 0 };
    this.eye = [0, 16, 40];
    this.look = [0, 0, 0];
    this.hover = null;
    this.focus = []; // machine ids, or 'hole': the camera leans towards it
    this.solo = null; // build only this machine, leave the others as wireframes
    this.shot = null; // a fixed camera position, used by the slide deck
    this.journey = null;
    this.warp = 0;
    this.marks = []; // machines the lesson wants clicked
    this.calm = false;
    this.lost = false;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
  }

  // --- GL plumbing ----------------------------------------------------------
  program(vs, fs) {
    const { gl } = this;
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const set = {};
    const kinds = { [gl.FLOAT]: '1f', [gl.FLOAT_VEC2]: '2f', [gl.FLOAT_VEC3]: '3f', [gl.FLOAT_VEC4]: '4f' };
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
      const { name, type } = gl.getActiveUniform(p, i);
      const at = gl.getUniformLocation(p, name);
      const fn = kinds[type] && `uniform${kinds[type]}v`;
      set[name.replace('[0]', '')] = fn ? (v) => gl[fn](at, typeof v === 'number' ? [v] : v) : (v) => gl.uniform1i(at, v);
    }
    return { p, set };
  }

  use(name, values = {}) {
    const { p, set } = this.programs[name];
    this.gl.useProgram(p);
    for (const group of [this.shared, values]) for (const k in group) set[k]?.(group[k]);
    return set;
  }

  buffer(data) {
    const { gl } = this;
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, typeof data === 'number' ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    return b;
  }

  attributes(sizes, divisor = 0, from = 0) {
    const { gl } = this;
    const stride = sizes.reduce((a, b) => a + b) * 4;
    let offset = 0;
    sizes.forEach((n, i) => {
      gl.enableVertexAttribArray(from + i);
      gl.vertexAttribPointer(from + i, n, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(from + i, divisor);
      offset += n * 4;
    });
  }

  meshes() {
    const { gl } = this;
    const vao = (fill) => {
      const v = gl.createVertexArray();
      gl.bindVertexArray(v);
      const extra = fill();
      gl.bindVertexArray(null);
      return { v, ...extra };
    };
    this.blank = vao(() => ({}));
    this.ball = vao(() => {
      const pos = [];
      const W = 56;
      const H = 36;
      const at = (i, j) => {
        const a = (i / W) * Math.PI * 2;
        const b = (j / H) * Math.PI;
        return [Math.sin(b) * Math.cos(a), Math.cos(b), Math.sin(b) * Math.sin(a)];
      };
      for (let j = 0; j < H; j++) {
        for (let i = 0; i < W; i++) {
          pos.push(...at(i, j), ...at(i + 1, j), ...at(i, j + 1), ...at(i + 1, j), ...at(i + 1, j + 1), ...at(i, j + 1));
        }
      }
      this.buffer(new Float32Array(pos));
      this.attributes([3]);
      return { count: pos.length / 3 };
    });
    this.ribbon = vao(() => {
      const pos = [];
      for (let i = 0; i <= 64; i++) pos.push(i / 64, -1, i / 64, 1);
      this.buffer(new Float32Array(pos));
      this.attributes([2]);
      return { count: pos.length / 2 };
    });
    this.starfield = vao(() => {
      const pos = [];
      for (let i = 0; i < 2600; i++) pos.push(...spread(), Math.random() ** 3);
      this.buffer(new Float32Array(pos));
      this.attributes([4]);
      return { count: 2600 };
    });
    this.box = vao(() => {
      const pos = [];
      for (let axis = 0; axis < 3; axis++) {
        for (const s of [-0.5, 0.5]) {
          for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) {
            const p = [0, 0, 0];
            const n = [0, 0, 0];
            p[axis] = s;
            p[(axis + 1) % 3] = u / 2;
            p[(axis + 2) % 3] = v / 2;
            n[axis] = Math.sign(s);
            pos.push(...p, ...n);
          }
        }
      }
      this.buffer(new Float32Array(pos));
      this.attributes([3, 3]);
      const data = new Float32Array(500 * 10);
      const live = this.buffer(data.byteLength);
      this.attributes([4, 4, 2], 1, 2);
      return { count: 36, data, live, n: 0, stride: 10 };
    });
    this.quad = vao(() => {
      this.buffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
      this.attributes([2]);
      const data = new Float32Array(2400 * 8);
      const live = this.buffer(data.byteLength);
      this.attributes([4, 4], 1, 1);
      return { count: 4, data, live, n: 0, stride: 8 };
    });
  }

  put(mesh, ...values) {
    if ((mesh.n + 1) * mesh.stride > mesh.data.length) return;
    mesh.data.set(values, mesh.n++ * mesh.stride);
  }

  flush(mesh, mode) {
    const { gl } = this;
    gl.bindVertexArray(mesh.v);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.live);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, mesh.data, 0, mesh.n * mesh.stride);
    gl.drawArraysInstanced(mode, 0, mesh.count, mesh.n);
    mesh.n = 0;
  }

  target(w, h) {
    const { gl, hdr } = this;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, hdr ? gl.RGBA16F : gl.RGBA8, w, h);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h };
  }

  resize() {
    const { gl, canvas } = this;
    const box = canvas.getBoundingClientRect();
    this.w = box.width;
    this.h = box.height;
    const d = Math.min(devicePixelRatio || 1, 1.75) * this.scale;
    const w = Math.max(16, Math.round(box.width * d));
    const h = Math.max(16, Math.round(box.height * d));
    if (this.scene?.w === w && this.scene.h === h) return;
    if (this.scene) {
      for (const t of [this.scene, this.back, ...this.chain]) {
        gl.deleteTexture(t.tex);
        gl.deleteFramebuffer(t.fb);
      }
      gl.deleteFramebuffer(this.ms.fb);
      this.ms.buffers.forEach((b) => gl.deleteRenderbuffer(b));
    }
    canvas.width = w;
    canvas.height = h;
    this.scene = this.target(w, h);
    this.back = this.target(Math.ceil(w * 0.5), Math.ceil(h * 0.5));
    this.chain = [];
    for (let i = 1; i <= 6 && Math.min(w, h) >> i > 4; i++) this.chain.push(this.target(w >> i, h >> i));
    // Everything solid is drawn multisampled, then resolved into `scene`.
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    const buffers = [[this.hdr ? gl.RGBA16F : gl.RGBA8, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]].map(([format, slot]) => {
      const b = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, b);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, slot, gl.RENDERBUFFER, b);
      return b;
    });
    this.ms = { fb, buffers };
  }

  // --- what the cluster is doing -> what the scene looks like ----------------
  read(view, dt) {
    const s = dt / 1000;
    const ease = (rate) => 1 - Math.exp(-s * rate);
    const groups = realities(view);
    this.groups = groups.length;
    const ids = view.nodes.map((n) => n.id);
    const home = new Map();
    groups.forEach((g, k) => g.forEach((id) => home.set(id, { comp: k ? ids.indexOf(g[0]) + 1 : 0, group: g })));

    ids.forEach((id, i) => {
      if (this.nodes.has(id)) return;
      const a = -Math.PI / 2 + (i / ids.length) * Math.PI * 2;
      const base = [Math.cos(a) * 6.2, [0.5, -0.35, 0.25, -0.25, 0.4][i % 5], Math.sin(a) * 6.2];
      this.nodes.set(id, { id, i, base, pos: base, tint: MAIN, sun: 0, dead: 0, call: 0, size: 1, spin: i * 2, ring: null, live: 1, comp: 0, hover: 0, build: 0, wait: 0.25 + i * 0.22 });
    });

    this.rift += ((groups.length > 1 ? 1 : 0) - this.rift) * ease(4);
    const answering = view.now - view.stats.lastDone < 1500;
    this.power += ((answering ? 1 : 0.1) - this.power) * ease(1.5);
    this.anger += ((view.violation ? 1 : 0) - this.anger) * ease(3);
    if (view.violation && !this.wasBad) this.shock = 1;
    this.wasBad = Boolean(view.violation);
    this.shock *= Math.exp(-s * 1.6);

    for (const n of view.nodes) {
      const m = this.nodes.get(n.id);
      const at = home.get(n.id);
      if (m.role && m.role !== n.role) this.changed(m, n);
      m.role = n.role;
      m.live = n.alive ? 1 : 0;
      m.comp = at?.comp ?? 0;
      m.tint = mix(m.tint, at?.comp ? OTHER[(at.comp - 1) % 5] : MAIN, ease(5));
      // Worlds are modelled from the bottom up, and taken apart the same way.
      m.wait -= s;
      const whole = !this.solo || this.solo === n.id;
      if (this.calm) m.build = whole ? 1 : 0;
      else if (m.wait <= 0) m.build = Math.max(0, Math.min(1, m.build + (whole ? s : -s) / 1.5));
      m.sun += ((n.role === 'leader' ? 1 : 0) - m.sun) * ease(4);
      m.dead += ((n.alive ? 0 : 1) - m.dead) * ease(5);
      m.call += ((/candidate/.test(n.role) ? 1 : 0) - m.call) * ease(9);
      m.hover += ((this.hover === n.id ? 1 : 0) - m.hover) * ease(12);
      m.size += ((n.role === 'leader' ? 1.5 : n.alive ? 1.25 : 0.85) - m.size) * ease(6);
      m.spin += s * (n.alive ? 0.22 : 0.02);
      // Separate realities physically drift apart.
      let goal = m.base;
      if (groups.length > 1 && at) {
        const centre = at.group.reduce((c, id) => add(c, this.nodes.get(id).base, 1 / at.group.length), [0, 0, 0]);
        const away = unit([centre[0], 0, centre[2]]);
        const lone = at.comp ? 1 : 0.5;
        goal = add(add(m.base, away, 1.5 * lone), [0, 1, 0], at.comp ? 1.1 * (at.comp % 2 ? 1 : -1) : 0);
      }
      m.pos = mix(m.pos, goal, ease(2.4));
      m.tail = n.tail ?? [];
      m.commit = n.commit ?? 0;
      const last = n.last ?? 0;
      if (m.ring === null || Math.abs(last - m.ring) > 14) m.ring = last;
      m.ring += (last - m.ring) * ease(5);
    }

    // Every entry the cluster commits crosses the event horizon.
    const commit = Math.max(...view.nodes.map((n) => n.commit ?? 0));
    const leader = [...this.nodes.values()].find((m) => m.role === 'leader');
    if (this.commit !== undefined && commit > this.commit && leader && !this.calm) {
      for (let k = 0; k < Math.min(3, commit - this.commit) && this.falling.length < 40; k++) {
        this.falling.push({ from: leader.pos, age: -k * 0.12, turn: Math.random() * 6 });
      }
    }
    this.commit = commit;

    const cut = new Set(view.blocked);
    ids.forEach((a, i) => ids.slice(i + 1).forEach((b, j) => {
      const key = `${a}|${b}`;
      const l = this.links.get(key) ?? { a, b, cut: 0, flash: 0, step: j };
      this.links.set(key, l);
      const now = cut.has(key);
      if (l.was !== undefined && l.was !== now) {
        l.flash = 1;
        if (now) this.burst(this.curve(a, b, 0.5), [1, 0.75, 0.5], 14, 2.2);
      }
      l.was = now;
      l.cut += ((now ? 1 : 0) - l.cut) * ease(10);
      l.flash *= Math.exp(-s * 6);
    }));
  }

  changed(m, n) {
    if (n.role === 'dead') {
      this.burst(m.pos, HOT, 60, 5);
      if (!this.calm) {
        for (let i = 0; i < 26; i++) this.wreck.push({ p: add(m.pos, spread(), 0.7), v: add([0, 0.4, 0], spread(), 0.8 + Math.random() * 2.4), age: 0, size: 0.08 + Math.random() * 0.24, turn: Math.random() * 6 });
      }
      this.wave(m.pos, HOT, 5);
      this.shock = Math.max(this.shock, 0.3);
    } else if (n.role === 'leader') this.wave(m.pos, HOT, 13);
    else if (m.role === 'dead') {
      this.wave(m.pos, m.tint, 4);
      m.build = 0;
    }
  }

  /** Model every world again from its wireframe. */
  rebuild() {
    for (const m of this.nodes.values()) Object.assign(m, { build: 0, wait: 0.1 + m.i * 0.16 });
  }

  /** Fly to a new camera position. `style`: glide, arc or dive. */
  fly(shot, style = 'glide') {
    this.journey = this.calm || !this.shared ? null : { t: 0, style, eye: this.eye, look: this.look };
    this.shot = shot;
  }

  /** A short rush of speed, for smaller changes of scene. */
  nudge(amount = 0.35) {
    if (!this.calm) this.warp = amount;
  }

  burst(at, tint, count, speed) {
    if (this.calm) return;
    for (let i = 0; i < count; i++) this.sparks.push({ p: at, v: spread().map((x) => x * speed * (0.3 + Math.random())), tint, age: 0, life: 0.5 + Math.random() * 0.9 });
    if (this.sparks.length > 400) this.sparks.splice(0, this.sparks.length - 400);
  }

  wave(at, tint, size) {
    if (!this.calm) this.waves.push({ at, tint, size, age: 0 });
  }

  bend(a, b) {
    const p = this.nodes.get(a);
    const q = this.nodes.get(b);
    const mid = mix(p.pos, q.pos, 0.5);
    const near = Math.hypot(mid[0], mid[2]) < 3.6; // passes the hole: go over or under it
    return [p.pos, near ? [mid[0] * 1.7, mid[1] + ((p.i + q.i) % 2 ? 3.4 : -3), mid[2] * 1.7] : [mid[0] * 1.25, mid[1], mid[2] * 1.25], q.pos];
  }

  curve(a, b, t) {
    const [p, c, q] = this.bend(a, b);
    const k = 1 - t;
    return [0, 1, 2].map((i) => p[i] * k * k + c[i] * 2 * k * t + q[i] * t * t);
  }

  // --- camera ---------------------------------------------------------------
  orbit(dx, dy) {
    this.yaw -= dx * 0.006;
    this.pitch = Math.max(-0.75, Math.min(0.9, this.pitch + dy * 0.004));
  }

  aim(dt) {
    const s = dt / 1000;
    this.warp *= Math.exp(-s * 5);
    const { w, h, pad } = this;
    const free = { w: Math.max(80, w - pad.right - pad.left), h: Math.max(80, h - pad.bottom - pad.top) };
    const tan = Math.tan(0.36);
    const aspect = w / h;
    const shape = free.w / free.h;
    let eye;
    let look = [0, 0, 0];
    let quick = 4;
    if (this.shot) {
      [eye, look] = this.stage(free, tan, aspect, s);
      quick = Infinity;
    } else if (this.mode === 'ride') {
      const f = (this.flight ??= { t: 0 });
      const open = (a, b) => {
        const l = this.links.get(`${a}|${b}`) ?? this.links.get(`${b}|${a}`);
        return l && !l.was;
      };
      if (!f.a || f.t >= 1) {
        const a = f.b ?? this.nodes.keys().next().value;
        const to = [...this.nodes.keys()].filter((b) => b !== a && b !== f.a);
        const good = to.filter((b) => open(a, b));
        const pick = good.length ? good : to;
        Object.assign(f, { a, b: pick[Math.floor(Math.random() * pick.length)], t: 0 });
      }
      f.t += s / 3.4;
      const over = (t) => add(this.curve(f.a, f.b, Math.min(1, t)), [0, 0.45 + 1.9 * Math.abs(2 * Math.min(1, t) - 1) ** 5, 0]);
      eye = over(f.t);
      look = over(f.t + 0.22);
      if (f.t > 0.7) look = mix(look, this.nodes.get(f.b).pos, (f.t - 0.7) / 0.3);
      quick = 5;
    } else {
      const high = this.mode === 'top' ? 1.45 : Math.max(0.08, Math.min(1.5, (shape < 1 ? 0.98 : 0.62) + this.pitch));
      const drift = this.calm ? 0 : Math.sin(this.time * 0.11) * 0.22;
      const yaw = this.mode === 'top' ? Math.PI / 2 : Math.PI / 2 + this.yaw + drift;
      // Far enough back that the ring fits the part of the window left free.
      const wide = 8.9 / (tan * aspect * (free.w / w));
      const tall = (7.4 * Math.sin(high) + 3.7) / (tan * (free.h / h));
      const back = Math.max(wide, tall) * (1 + this.rift * 0.14);
      eye = [Math.cos(yaw) * Math.cos(high) * back, Math.sin(high) * back, Math.sin(yaw) * Math.cos(high) * back];
      this.flight = null;
      // A lesson can ask for a closer look at something.
      const near = this.focus === 'hole' ? [[0, 0, 0]] : this.focus.map((id) => this.nodes.get(id).pos);
      if (near.length && this.mode === 'orbit') {
        const centre = near.reduce((c, p) => add(c, p, 1 / near.length), [0, 0, 0]);
        look = mix([0, 0, 0], centre, 0.5);
        eye = add(look, eye, 0.78);
      }
      quick = 2.5;
    }
    const k = quick === Infinity || (this.calm && this.mode !== 'ride') ? 1 : 1 - Math.exp(-s * quick);
    this.eye = mix(this.eye, eye, k);
    this.look = mix(this.look, look, k);
    const F = unit(add(this.look, this.eye, -1));
    const R = unit(cross(F, [0, 1, 0]));
    const U = cross(R, F);
    const jolt = this.calm ? 0 : this.shock * 0.14;
    this.shared = {
      uCam: add(add(this.eye, R, (Math.random() - 0.5) * jolt), U, (Math.random() - 0.5) * jolt),
      uR: R, uU: U, uF: F, uT: this.time,
      uP: [1 / (tan * aspect), 1 / tan, (pad.left - pad.right) / w, (pad.bottom - pad.top) / h],
    };
  }

  stage(free, tan, aspect, s) {
    const { at, high, turn = 0, reach, spin = 0.03 } = this.shot;
    const m = at === 'leader' ? [...this.nodes.values()].find((n) => n.role === 'leader') : this.nodes.get(at);
    const goal = m?.pos ?? [0, 0, 0];
    this.anchor = this.journey || !this.anchor ? goal : mix(this.anchor, goal, 1 - Math.exp(-s * 2.5));
    const facing = at === 'leader' ? Math.atan2(this.anchor[2], this.anchor[0]) : Math.PI / 2;
    const yaw = facing + turn + (this.calm ? 0 : Math.sin(this.time * 0.13) * spin * 4);
    const back = reach / (tan * Math.min(free.h / this.h, aspect * (free.w / this.w)));
    let eye = add(this.anchor, [Math.cos(yaw) * Math.cos(high) * back, Math.sin(high) * back, Math.sin(yaw) * Math.cos(high) * back]);
    let look = this.anchor;
    const f = this.journey;
    if (f) {
      f.t = Math.min(1, f.t + s / (f.style === 'dive' ? 1.9 : 1.6));
      const k = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (2 - 2 * f.t) ** 3 / 2;
      const swell = Math.sin(Math.PI * k);
      eye = mix(f.eye, eye, k);
      look = mix(f.look, look, k);
      if (f.style === 'arc') eye = add(eye, [0, 5 * swell, 0]);
      if (f.style === 'dive') eye = mix(eye, [0.6, 2.6, 0.6], 0.72 * swell); // skim over the black hole
      this.warp = Math.max(this.warp, swell * { glide: 0.22, arc: 0.4, dive: 1 }[f.style]);
      if (f.t >= 1) this.journey = null;
    }
    const far = Math.hypot(...eye);
    if (far < 2.4) eye = eye.map((x) => (x / far) * 2.4); // never inside the horizon
    return [eye, look];
  }

  /** World position to CSS pixels inside the canvas. */
  project(p) {
    const { uCam, uR, uU, uF, uP } = this.shared;
    const d = add(p, uCam, -1);
    const z = dot(d, uF);
    const y = dot(d, uU) * uP[1] / z + uP[3];
    const x = dot(d, uR) * uP[0] / z + uP[2];
    return { x: (x * 0.5 + 0.5) * this.w, y: (0.5 - y * 0.5) * this.h, z, px: (uP[1] / Math.max(z, 0.1)) * this.h * 0.5 };
  }

  spot(id) {
    const m = this.nodes.get(id);
    const at = this.project(m.pos);
    return { ...at, r: at.px * m.size * 1.15 };
  }

  path(a, b) {
    return Array.from({ length: 13 }, (_, i) => this.project(this.curve(a, b, i / 12)));
  }

  // --- drawing --------------------------------------------------------------
  frame(view, packets, dt) {
    if (this.lost) return;
    const { gl } = this;
    // Trade sharpness for smoothness on slow graphics hardware.
    // A camera flight is brief, so it does not count.
    if (dt < 90 && !this.journey && this.warp < 0.05) this.cost += (dt - this.cost) * 0.04;
    if (this.cost > 20.5 && this.scale > 0.5) {
      this.scale = Math.max(0.5, this.scale - 0.12);
      this.cost = 14;
    }
    this.time += dt / 1000;
    this.read(view, dt);
    this.resize();
    this.aim(dt);
    const nodes = [...this.nodes.values()];
    this.collect(nodes, packets, dt / 1000);

    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(this.blank.v);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.back.fb);
    gl.viewport(0, 0, this.back.w, this.back.h);
    this.use('sky', {
      uNode: nodes.flatMap((m) => m.pos), uTint: nodes.flatMap((m) => m.tint),
      uComp: nodes.map((m) => m.comp), uLive: nodes.map((m) => m.live),
      uMain: MAIN, uN: TILT, uRift: this.rift, uPower: this.power, uAnger: this.anger,
    });
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.ms.fb);
    gl.viewport(0, 0, this.scene.w, this.scene.h);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    this.show('copy', this.back.tex);

    gl.enable(gl.DEPTH_TEST);
    const suns = nodes.flatMap((m) => [...m.pos, m.sun * m.build]);
    // The hole itself only blocks what is behind it; the sky already drew it.
    gl.colorMask(false, false, false, false);
    gl.bindVertexArray(this.ball.v);
    this.use('bubble', { uAt: [0, 0, 0], uScale: 1.2, uSpin: 0 });
    gl.drawArrays(gl.TRIANGLES, 0, this.ball.count);
    gl.colorMask(true, true, true, true);
    for (const m of nodes) {
      const [uA, uB, uC, uBand] = WORLDS[m.i % WORLDS.length];
      this.use('planet', {
        uA, uB, uC, uBand, uAt: m.pos, uScale: m.size, uSpin: m.spin, uSeed: m.i, uTint: m.tint, uMain: MAIN,
        uSun: suns, uGlow: m.sun, uDead: m.dead, uCall: m.call, uPower: this.power, uHover: m.hover, uBuild: m.build,
      });
      gl.drawArrays(gl.TRIANGLES, 0, this.ball.count);
    }
    this.use('cube');
    this.flush(this.box, gl.TRIANGLES);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.depthMask(false);
    gl.bindVertexArray(this.starfield.v);
    this.use('stars', { uSize: this.scene.h / this.h * 1.6, uDim: nodes.some((m) => m.live) ? 1 : 0.35 });
    gl.drawArrays(gl.POINTS, 0, this.starfield.count);
    gl.bindVertexArray(this.ribbon.v);
    for (const l of this.links.values()) {
      const [uA, uC, uB] = this.bend(l.a, l.b);
      const p = this.nodes.get(l.a);
      const q = this.nodes.get(l.b);
      this.use('cable', { uA, uC, uB, uWidth: 0.13 + l.flash * 0.15, uTa: p.tint, uTb: q.tint, uCut: l.cut, uFlash: l.flash, uOn: 0.12 + 0.75 * (1 - p.dead) * (1 - q.dead) * Math.min(p.build, q.build) });
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, this.ribbon.count);
    }
    gl.bindVertexArray(this.ball.v);
    for (const m of nodes) {
      this.use('bubble', { uAt: m.pos, uScale: m.size * 1.36, uSpin: m.spin * 0.6, uTint: m.tint, uAlpha: 0.75 * (1 - m.dead) * m.build, uHover: m.hover });
      gl.drawArrays(gl.TRIANGLES, 0, this.ball.count);
    }
    this.use('sprite');
    this.flush(this.quad, gl.TRIANGLE_STRIP);
    gl.depthMask(true);
    gl.disable(gl.DEPTH_TEST);

    const { w, h } = this.scene;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.ms.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.scene.fb);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);

    gl.disable(gl.BLEND);
    let from = this.scene;
    this.chain.forEach((t, i) => {
      this.to(t);
      this.show('down', from.tex, { uPx: [1 / from.w, 1 / from.h], uCutoff: i ? 0 : 0.8 });
      from = t;
    });
    gl.enable(gl.BLEND);
    for (let i = this.chain.length - 1; i > 0; i--) {
      this.to(this.chain[i - 1]);
      this.show('up', this.chain[i].tex, { uPx: [1 / this.chain[i].w, 1 / this.chain[i].h] });
    }
    gl.disable(gl.BLEND);
    this.to({ fb: null, w, h });
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.chain[0].tex);
    gl.activeTexture(gl.TEXTURE0);
    this.show('finish', this.scene.tex, { uBloom: 1, uShock: this.calm ? 0 : this.shock, uWarp: this.calm ? 0 : this.warp, uMid: [0.5 + this.shared.uP[2] / 2, 0.5 + this.shared.uP[3] / 2] });
  }

  to(t) {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, t.fb);
    this.gl.viewport(0, 0, t.w, t.h);
  }

  show(name, tex, values = {}) {
    const { gl } = this;
    gl.bindVertexArray(this.blank.v);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    this.use(name, { uTex: 0, ...values });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  collect(nodes, packets, s) {
    const { box, quad } = this;
    const glow = (p, size, c, b, shape = 0) => this.put(quad, ...p, size, c[0] * b, c[1] * b, c[2] * b, shape);
    const white = [1, 1, 1];

    for (const m of nodes) {
      if (m.sun > 0.02) glow(m.pos, m.size * 4.2, HOT, m.sun * m.build * 0.9, 4);
      if (m.dead > 0.9 || m.build < 0.5) continue;
      const lean = 0.35 + m.i * 0.13;
      const r = m.size * 1.8;
      for (const e of m.tail) {
        const back = m.ring - e.i;
        if (back > 13 || back < -1.5) continue;
        const a = back * 0.44 + m.i;
        const x = Math.cos(a) * r;
        const z = Math.sin(a) * r;
        const p = add(m.pos, [x, z * Math.sin(lean), z * Math.cos(lean)]);
        const solid = e.i <= m.commit;
        const fade = Math.min(1, (13 - back) / 4) * (1 - m.dead);
        const c = solid ? mix(m.tint, white, 0.3).map((x) => x * 0.6) : white;
        this.put(box, ...p, 0.25 * fade, ...c, solid ? 1 : 0, -a, lean);
      }
    }

    for (const id of this.marks) {
      const m = this.nodes.get(id);
      glow(m.pos, m.size * (3 + 0.35 * Math.sin(this.time * 4)), white, 1.3, -1);
    }

    this.falling = this.falling.filter((f) => (f.age += s) < 1.5);
    for (const f of this.falling) {
      if (f.age < 0) continue;
      const k = f.age / 1.5;
      const a = Math.atan2(f.from[2], f.from[0]) + k * k * 5;
      const r = Math.hypot(f.from[0], f.from[2]) * (1 - k ** 1.6) + 0.5;
      const p = [Math.cos(a) * r, f.from[1] * (1 - k) - (Math.cos(a) * TILT[0] + Math.sin(a) * TILT[2]) * r * k, Math.sin(a) * r];
      this.put(box, ...p, 0.2 * (1 - k * 0.75), 1, 0.9, 0.8, 1, f.turn + k * 9, k * 7);
      glow(p, 0.5 * (1 - k * 0.6), MAIN, 0.8);
    }
    this.wreck = this.wreck.filter((d) => (d.age += s) < 3);
    for (const d of this.wreck) {
      d.p = add(d.p, d.v, s);
      d.v = d.v.map((x) => x * Math.exp(-s * 0.7));
      const hot = Math.max(0, 1 - d.age);
      this.put(box, ...d.p, d.size * Math.min(1, 3 - d.age), 0.2 + hot * 1.6, 0.2 + hot * 0.4, 0.22, 1, d.turn + d.age * 2, d.age * 3);
    }
    this.sparks = this.sparks.filter((d) => (d.age += s) < d.life);
    for (const d of this.sparks) {
      d.p = add(d.p, d.v, s);
      const k = 1 - d.age / d.life;
      glow(d.p, 0.16 * k + 0.04, d.tint, k * 2);
    }
    this.waves = this.waves.filter((d) => (d.age += s) < 1.4);
    for (const d of this.waves) {
      const k = d.age / 1.4;
      glow(d.at, d.size * (1 - (1 - k) ** 3) + 0.1, d.tint, (1 - k) * 1.6, 5);
    }

    if (this.calm) return;
    for (const m of packets) {
      const gone = m.lost ? 0.36 : 1;
      if (m.k > gone || m.k < 0 || !this.nodes.has(m.from) || !this.nodes.has(m.to)) continue;
      if (Math.min(this.nodes.get(m.from).build, this.nodes.get(m.to).build) < 0.9) continue;
      const tint = this.nodes.get(m.from).tint;
      const vote = m.type === 'vote' || m.type === 'voted';
      const data = m.type === 'snapshot' || m.n;
      const shape = vote ? 2 : data ? 3 : m.type === 'append' ? 0 : 1;
      const size = m.type === 'snapshot' ? 0.55 : vote ? 0.38 : data ? 0.3 : 0.17;
      const c = vote ? HOT : data ? white : mix(tint, white, 0.3);
      const fade = m.lost ? 1 - m.k / gone : 1;
      const [a, b] = m.from < m.to ? [m.from, m.to] : [m.to, m.from];
      const side = m.from < m.to ? 0.14 : -0.14; // each direction keeps its own lane
      const at = (k) => add(this.curve(a, b, m.from < m.to ? k : 1 - k), [0, side, 0]);
      glow(at(m.k), size, c, fade * 1.3, shape);
      if (vote || data) for (let i = 1; i < 7; i++) if (m.k - i * 0.016 > 0) glow(at(m.k - i * 0.016), size * (1 - i * 0.11), c, fade * 0.4 * (1 - i / 7));
    }
  }
}
