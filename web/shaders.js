// GLSL for the multiverse scene. There are no matrices: every vertex shader
// projects through the camera basis (right, up, forward) with proj().
const HEAD = `#version 300 es
precision highp float;
uniform vec3 uCam, uR, uU, uF;
uniform vec4 uP; // focal x, focal y, lens shift x, lens shift y
uniform float uT;
`;
const PROJ = `
vec4 proj(vec3 w) {
  vec3 d = w - uCam;
  float z = dot(d, uF);
  return vec4(dot(d, uR) * uP.x + uP.z * z, dot(d, uU) * uP.y + uP.w * z, z * 1.0005 - 0.1, z);
}
`;
const NOISE = `
float hash(vec3 p) {
  p = fract(p * vec3(.1031, .1030, .0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3. - 2. * f);
  return mix(
    mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) {
  float a = .5, s = 0.;
  for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 7.1; a *= .5; }
  return s;
}
`;

const SCREEN = `#version 300 es
precision highp float;
out vec2 v;
void main() {
  v = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
  gl_Position = vec4(v, 0., 1.);
}`;

// The sky. Each group of machines that can still talk owns a region of it, with
// its own colour and its own nebula; where two groups meet, space is torn.
// The black hole integrates real light paths, so the disk bends over the top.
const sky = [SCREEN, `${HEAD}${NOISE}
in vec2 v;
out vec4 o;
uniform vec3 uNode[5], uTint[5];
uniform float uComp[5], uLive[5];
uniform vec3 uMain, uN;
uniform float uRift, uPower, uAnger;

// Distance to a machine, roughened per reality so that borders are jagged.
float reach(vec3 rd, int i) {
  float d = sqrt(max(0., 1. - dot(rd, normalize(uNode[i] - uCam))));
  return uRift < .01 ? d : d + noise(rd * 6. + uComp[i] * 9.1) * .11 + noise(rd * 21. + uComp[i] * 5.3 + uT * .03) * .035;
}
vec3 heavens(vec3 rd) {
  float d1 = 9., d2 = 9., c1 = -9.;
  vec3 t1 = vec3(.03), t2 = vec3(.03);
  for (int i = 0; i < 5; i++) if (uLive[i] > .5) {
    float d = reach(rd, i), c = uComp[i];
    if (abs(c - c1) < .5) { if (d < d1) { d1 = d; t1 = uTint[i]; } }
    else if (d < d1) { d2 = d1; t2 = t1; d1 = d; c1 = c; t1 = uTint[i]; }
    else if (d < d2) { d2 = d; t2 = uTint[i]; }
  }
  float w = d2 - d1;
  vec3 q = rd * 1.9 + c1 * 13.7;
  float a = fbm(q + uT * .008);
  float f = fbm(q * 1.6 + a * 2.6);
  float cloud = smoothstep(.36, .8, f);
  vec3 col = vec3(.003, .005, .011) + t1 * cloud * cloud * .2;
  col += mix(t1.zxy, vec3(1.), .25) * pow(smoothstep(.45, .85, a), 2.) * .1;
  if (d2 < 8.) {
    float spark = .5 + .9 * noise(rd * 60. + uT * 5.);
    col *= mix(1., smoothstep(.0, .05, w), uRift);
    col += (mix(t1, t2, .5) + .35) * exp(-w * 300.) * spark * 1.5 * uRift;
    col += t1 * exp(-w * 26.) * .13 * uRift;
  }
  return col;
}

void main() {
  vec3 rd = normalize(uF + uR * (v.x - uP.z) / uP.x + uU * (v.y - uP.w) / uP.y);
  vec3 p = uCam, disk = vec3(0.);
  float clear = 1.;
  bool lost = false;
  float b = length(cross(p, rd)), along = -dot(p, rd);
  const float RS = .5;
  if (b < 5. && (along > 0. || dot(p, p) < 49.)) {
    p += rd * max(0., along - sqrt(49. - b * b));
    vec3 h = cross(p, rd);
    float pull = 1.5 * RS * dot(h, h) * smoothstep(5., 3., b);
    vec3 e1 = normalize(cross(uN, vec3(0., 0., 1.))), e2 = cross(uN, e1);
    for (int i = 0; i < 90; i++) {
      float r2 = dot(p, p), r = sqrt(r2);
      if (r < RS) { lost = true; break; }
      if (r > 7.1 && dot(p, rd) > 0.) break;
      float s = clamp(r * .1, .04, .6);
      rd -= p * pull / (r2 * r2 * r) * s;
      vec3 q = p + rd * s;
      float da = dot(p, uN), db = dot(q, uN);
      if (da * db < 0.) {
        vec3 x = mix(p, q, da / (da - db));
        float rr = length(x);
        if (rr > 1.4 && rr < 3.5) {
          float an = atan(dot(x, e2), dot(x, e1)) - uT * .55 + rr * 1.1;
          float n = fbm(vec3(cos(an) * 1.6, sin(an) * 1.6, rr * 5.));
          float d = smoothstep(1.4, 1.65, rr) * (1. - smoothstep(2., 3.5, rr)) * smoothstep(.18, .75, n) * 1.5;
          float toward = 1. - .6 * dot(normalize(cross(uN, x)), normalize(rd));
          vec3 c = mix(uMain, vec3(1.), smoothstep(2.3, 1.4, rr) * .75);
          c = mix(c, vec3(1., .05, .12) * 1.6, uAnger);
          disk += clear * c * d * toward * toward * uPower * .55;
          clear *= 1. - min(.75, d * .7);
        }
      }
      p = q;
    }
    rd = normalize(rd);
  }
  o = vec4(disk + (lost ? vec3(0.) : clear * heavens(rd)), 1.);
}`];

// Stars, pushed outwards around the hole the way a lens would.
const stars = [`${HEAD}${PROJ}
layout(location=0) in vec4 aStar;
uniform float uSize, uDim;
out float vA;
void main() {
  vec3 d = aStar.xyz;
  float far = length(uCam);
  vec3 c = -uCam / far;
  float th = acos(clamp(dot(d, c), -1., 1.));
  float e = 1.9 / max(far, 4.);
  float bent = mix(th, th * .5 + sqrt(th * th * .25 + e * e), smoothstep(1.2, .3, th));
  vec3 side = normalize(d - c * dot(d, c) + 1e-5);
  gl_Position = proj(uCam + (c * cos(bent) + side * sin(bent)) * 90.);
  gl_PointSize = uSize * (.7 + aStar.w * aStar.w * 2.2);
  vA = (.15 + aStar.w * aStar.w * 1.3) * (.75 + .25 * sin(uT * (1. + aStar.w * 3.) + aStar.x * 90.)) * uDim;
}`, `#version 300 es
precision highp float;
in float vA;
out vec4 o;
void main() {
  float d = length(gl_PointCoord - .5) * 2.;
  o = vec4(vec3(.8, .9, 1.) * vA * smoothstep(1., 0., d), 0.);
}`];

const BALL = `${HEAD}${PROJ}
layout(location=0) in vec3 aPos;
uniform vec3 uAt;
uniform float uScale, uSpin;
out vec3 vN, vO, vW;
void main() {
  float c = cos(uSpin), s = sin(uSpin);
  vO = aPos;
  vN = vec3(c * aPos.x + s * aPos.z, aPos.y, c * aPos.z - s * aPos.x);
  vW = uAt + vN * uScale;
  gl_Position = proj(vW);
}`;

const planet = [BALL, `${HEAD}${NOISE}
in vec3 vN, vO, vW;
out vec4 o;
uniform vec3 uA, uB, uC, uTint, uMain;
uniform vec4 uSun[5]; // position, brightness
uniform float uSeed, uBand, uGlow, uDead, uCall, uPower, uHover, uBuild;
void main() {
  // Mesh lines, for a world that is still being modelled.
  vec2 grid = vec2(atan(vO.z, vO.x) * 3.8197, acos(clamp(vO.y, -1., 1.)) * 4.4563);
  vec2 wide = clamp(fwidth(grid), .002, .2);
  float slant = grid.x + grid.y;
  vec3 n = normalize(vN), eye = normalize(uCam - vW);
  float f = fbm(vO * 2.2 + uSeed * 9.);
  float k = mix(f, fbm(vec3(vO.x * .7, vO.y * 5. + f * 1.6, vO.z * .7) + uSeed), uBand);
  float g = fbm(vO * 6. + f * 2. + uSeed);
  vec3 base = mix(uA, uB, smoothstep(.36, .56, k));
  base = mix(base, uC, smoothstep(.52, .66, g) * (1. - uBand * .7));
  base = mix(base, vec3(.05, .055, .065) * (.5 + g), uDead);
  // Relief from the height field, in screen space.
  vec3 px = dFdx(vW), py = dFdy(vW);
  vec3 r1 = cross(py, n), r2 = cross(n, px);
  float det = dot(px, r1);
  float hgt = (g * .6 + k) * .16;
  vec3 m = normalize(abs(det) * n - sign(det) * (dFdx(hgt) * r1 + dFdy(hgt) * r2) + n * 1e-9);
  vec3 col = base * (.05 + .1 * uTint);
  for (int i = 0; i < 5; i++) {
    vec3 l = uSun[i].xyz - vW;
    float d2 = dot(l, l);
    col += base * vec3(1., .74, .52) * max(0., dot(m, l / sqrt(d2 + 1e-4))) * uSun[i].w * 120. / (d2 + 16.) * step(.5, d2 - uSun[i].w);
  }
  col += base * uMain * max(0., dot(m, normalize(-vW))) * .8 * uPower;
  float rim = 1. - max(0., dot(n, eye));
  col += uTint * pow(rim, 3.) * (.9 + uHover * 2.) * (1. - uDead * .8);
  col += vec3(1.) * pow(rim, 3.) * uCall * (.8 + .8 * sin(uT * 14.));
  col += vec3(1., .16, .03) * smoothstep(.02, .0, abs(f - .47)) * uDead * (.5 + .4 * sin(uT * 1.5 + f * 20.));
  float line = mix(-1.1, 1.1, uBuild);
  if (uBuild < .999 && vO.y > line) {
    vec2 to = abs(fract(grid) - .5);
    float mesh = max(smoothstep(1.6, .4, (.5 - to.x) / wide.x), smoothstep(1.6, .4, (.5 - to.y) / wide.y));
    mesh = max(mesh, .6 * smoothstep(1.5, .3, (.5 - abs(fract(slant) - .5)) / (wide.x + wide.y)));
    if (mesh < .12) discard;
    o = vec4(mix(uTint, vec3(1.), .25) * mesh * (gl_FrontFacing ? .9 : .3) * (uBuild < .001 ? .28 : 1.), 1.);
    return;
  }
  vec3 cut = mix(uTint, vec3(1.), .5) * smoothstep(.07, .0, line - vO.y) * 3. * step(uBuild, .999);
  if (uGlow < .01) { o = vec4(col + cut, 1.); return; }
  float boil = fbm(vO * 4.5 + vec3(0., uT * .22, 0.) + fbm(vO * 9. - uT * .15) * 1.2);
  vec3 star = mix(vec3(.8, .07, .0), vec3(1.25, .42, .06), smoothstep(.3, .72, boil)) * (1.5 - rim * .5);
  star += vec3(1., .3, .03) * pow(rim, 2.) * 1.2;
  o = vec4(mix(col, star, uGlow) + cut, 1.);
}`];

// The bubble around each machine: its own small universe.
const bubble = [BALL, `${HEAD}${NOISE}
in vec3 vN, vO, vW;
out vec4 o;
uniform vec3 uTint;
uniform float uAlpha, uHover;
void main() {
  float rim = 1. - abs(dot(normalize(vN), normalize(uCam - vW)));
  float film = noise(vO * 3. + uT * .25);
  float edge = pow(rim, 4.) * (.5 + film * .9) + pow(rim, 14.) * 1.4;
  o = vec4(mix(uTint, uTint.yzx, film * .45) * edge * uAlpha * (1. + uHover), 0.);
}`];

const cable = [`${HEAD}${PROJ}
layout(location=0) in vec2 aAlong; // t, side
uniform vec3 uA, uC, uB;
uniform float uWidth;
out vec2 vT;
void main() {
  float t = aAlong.x, k = 1. - t;
  vec3 p = uA * k * k + uC * 2. * k * t + uB * t * t;
  vec3 dir = (uC - uA) * k + (uB - uC) * t;
  vec3 side = normalize(cross(dir, uCam - p) + 1e-5);
  vT = aAlong;
  gl_Position = proj(p + side * aAlong.y * uWidth);
}`, `${HEAD}${NOISE}
in vec2 vT;
out vec4 o;
uniform vec3 uTa, uTb;
uniform float uCut, uOn, uFlash;
void main() {
  float d = abs(vT.y);
  vec3 tint = mix(uTa, uTb, smoothstep(.3, .7, vT.x));
  float flow = .65 + .35 * sin(vT.x * 70. - uT * 3.);
  float glow = smoothstep(.16, .0, d) * 1. * flow + pow(1. - d, 3.) * .22;
  float gap = .17 * uCut * (1. + .25 * noise(vec3(vT.y * 6., uT * 9., 1.)));
  float off = abs(vT.x - .5);
  float end = smoothstep(.07, 0., off - gap) * step(gap, off) * uCut;
  vec3 c = tint * glow * uOn * mix(.8, .35, uCut) + vec3(1., .8, .7) * end * (1. - d) * .9 * noise(vec3(vT * 20., uT * 12.));
  c += vec3(1.5, .9, .7) * uFlash * smoothstep(.5, 0., d);
  o = vec4(c * step(gap, off), 0.);
}`];

// Instanced cubes: log entries, falling commits and wreckage.
const cube = [`${HEAD}${PROJ}
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec4 iAt;    // position, size
layout(location=3) in vec4 iTint;  // colour, 1 = solid / 0 = outline
layout(location=4) in vec2 iTurn;
out vec3 vN, vP;
out vec4 vC;
vec3 turn(vec3 p) {
  float c = cos(iTurn.x), s = sin(iTurn.x);
  p = vec3(c * p.x + s * p.z, p.y, c * p.z - s * p.x);
  c = cos(iTurn.y); s = sin(iTurn.y);
  return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z);
}
void main() {
  vP = aPos * 2.;
  vN = turn(aNorm);
  vC = iTint;
  gl_Position = proj(iAt.xyz + turn(aPos) * iAt.w);
}`, `#version 300 es
precision highp float;
in vec3 vN, vP;
in vec4 vC;
out vec4 o;
void main() {
  vec3 a = abs(vP);
  float second = a.x + a.y + a.z - max(a.x, max(a.y, a.z)) - min(a.x, min(a.y, a.z));
  float edge = smoothstep(.72, .8, second);
  if (vC.a < .5 && edge < .5) discard;
  float lit = .45 + .55 * max(0., dot(vN, normalize(vec3(.3, 1., .4))));
  o = vec4(vC.rgb * (vC.a < .5 ? 1.4 : lit + edge * .7), 1.);
}`];

// Instanced billboards: messages, sparks, coronas and shockwaves.
const sprite = [`${HEAD}${PROJ}
layout(location=0) in vec2 aQuad;
layout(location=1) in vec4 iAt;
layout(location=2) in vec4 iTint; // premultiplied by brightness; a = shape
out vec2 vQ;
flat out vec4 vC;
void main() {
  vQ = aQuad;
  vC = iTint;
  vec3 w = iAt.xyz + (iTint.a > 4.5 ? vec3(aQuad.x, 0., aQuad.y) : uR * aQuad.x + uU * aQuad.y) * iAt.w;
  gl_Position = proj(w);
}`, `${HEAD}${NOISE}
in vec2 vQ;
flat in vec4 vC;
out vec4 o;
void main() {
  float d = length(vQ), a = 0.;
  int shape = int(vC.a + .5);
  if (vC.a < -.5) a = smoothstep(.014, .0, abs(d - .48)) * 1.6;
  else if (shape == 0) a = pow(max(0., 1. - d), 2.) * 1.3 + smoothstep(.34, .2, d) * 1.5;
  else if (shape == 1) a = smoothstep(.12, .0, abs(d - .45)) * 1.5;
  else if (shape == 2) a = smoothstep(.6, .5, abs(vQ.x) + abs(vQ.y)) * 2. + pow(max(0., 1. - d), 3.);
  else if (shape == 3) a = smoothstep(.45, .38, max(abs(vQ.x), abs(vQ.y))) * 2. + pow(max(0., 1. - d), 3.) * .8;
  else if (shape == 4) {
    vec2 u = vQ / max(d, 1e-4);
    float ray = noise(vec3(u * 3.5, uT * .35)) * .6 + noise(vec3(u * 9., uT * .6)) * .4;
    a = pow(max(0., 1. - d), 2.4) * (.55 + ray * 1.1);
  } else a = pow(smoothstep(.72, .97, d), 3.) * smoothstep(1., .97, d);
  if (a < .003) discard;
  o = vec4(vC.rgb * a, 0.);
}`];

const copy = [SCREEN, `#version 300 es
precision highp float;
in vec2 v; out vec4 o; uniform sampler2D uTex;
void main() { o = vec4(texture(uTex, v * .5 + .5).rgb, 1.); }`];

const down = [SCREEN, `#version 300 es
precision highp float;
in vec2 v; out vec4 o; uniform sampler2D uTex; uniform vec2 uPx; uniform float uCutoff;
void main() {
  vec2 t = v * .5 + .5;
  vec3 c = texture(uTex, t).rgb * 4.;
  c += texture(uTex, t + uPx).rgb + texture(uTex, t - uPx).rgb;
  c += texture(uTex, t + uPx * vec2(1., -1.)).rgb + texture(uTex, t - uPx * vec2(1., -1.)).rgb;
  c = min(c / 8., 12.);
  float l = max(c.r, max(c.g, c.b));
  o = vec4(c * smoothstep(uCutoff * .5, uCutoff * 1.5 + 1e-4, l + 1e-4), 1.);
}`];

const up = [SCREEN, `#version 300 es
precision highp float;
in vec2 v; out vec4 o; uniform sampler2D uTex; uniform vec2 uPx;
void main() {
  vec2 t = v * .5 + .5; vec3 c = texture(uTex, t).rgb * 4.;
  for (int i = 0; i < 4; i++) {
    vec2 s = vec2(i < 2 ? 1. : -1., i % 2 == 0 ? 1. : -1.);
    c += texture(uTex, t + uPx * s).rgb + texture(uTex, t + uPx * 2. * (i < 2 ? vec2(s.y, 0.) : vec2(0., s.y))).rgb * 2.;
  }
  o = vec4(c / 16., 1.);
}`];

const finish = [SCREEN, `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform sampler2D uTex, uBloom;
uniform float uShock, uT, uWarp;
uniform vec2 uMid;
float rnd(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 t = v * .5 + .5;
  float band = floor(t.y * 26.);
  t.x += (rnd(vec2(band, floor(uT * 22.))) - .5) * .06 * uShock * step(.62, rnd(vec2(band, floor(uT * 14.))));
  vec2 ab = v * dot(v, v) * (.0011 + .009 * uShock);
  vec3 c = vec3(texture(uTex, t + ab).r, texture(uTex, t).g, texture(uTex, t - ab).b);
  if (uWarp > .01) { // rushing forward: smear everything away from the middle
    vec2 away = (t - uMid) * uWarp;
    for (int i = 1; i < 8; i++) {
      float k = (float(i) + rnd(gl_FragCoord.xy)) / 8.;
      vec2 at = t - away * k * .34;
      c += texture(uTex, at).rgb;
    }
    c /= 8.;
  }
  c += texture(uBloom, t).rgb * (.55 + uWarp * .5);
  c *= 1. - .16 * dot(v, v);
  c = (c * (2.51 * c + .03)) / (c * (2.43 * c + .59) + .14);
  c = pow(clamp(c, 0., 1.), vec3(1. / 2.2));
  o = vec4(c + (rnd(gl_FragCoord.xy + fract(uT)) - .5) / 128., 1.);
}`];

export const SHADERS = { sky, stars, planet, bubble, cable, cube, sprite, copy, down, up, finish };
