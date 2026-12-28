// Action script -> 30 fps plan.  Deterministic for a given seed; the numbers come from recorded conversations.
//
// Positions depend on the partner, so both people are rebuilt three times, each against the other's last pass:
//   1. moves and follows: minimum-jerk moves (a detour when the straight line passes through the partner), pelvis shifts
//      of posture changes, a stand-up before a seated person walks, an approach when a contact is out of reach.
//   2. headings: rate-limited turning toward the travel direction, the partner, or the script's target.
//   3. afterwards: push apart where too close, keep seated knees apart, idle sway, smooth headings, contact labels.
// Arrays are flat: P[k][2 * f + c] is a map-frame position, H[k][f] a heading in degrees (person k, frame f).
import { clip, fixed, gaussian1d, gaussian2, gradient2, maximum1d, median, mod, norm, round, runningSum, std } from './num.mjs';
import { PRIORS } from './priors.mjs';
import { Rng } from './rng.mjs';
import { DEFAULT_HANDS, KINDS, POSTURES } from './schema.mjs';
import { FPS, startState } from './scene.mjs';

const SEED_FRAMES = 10;                                           // the first frames hold the start pose
const SPEED = { slow: 0.3, normal: 0.45, fast: 0.7 };             // mean speed of a move, m/s
const MAX_SPEED = 1.8;
export const AREA = 3.5;                                          // stage half-size, m
const TRANS_S = 1.2;                                              // length of a posture change
const SEAT_TURN = 30;                                             // largest turn off the seat, deg
const TURN_V = { idle: 80, sit: 40, walk: 150 };                  // largest turn rate, deg/s
const TURN_A = 300, TURN_K = 3.5;
const IDLE_RATE = 8, IDLE_SPEED = 0.22;                           // unscripted small steps: per idle minute, m/s
const GAZE_BIAS = 20;                                             // slow drift around looking straight at the partner, deg
const SETTLE_S = 1.5;
const SIT_SHIFT = 0.25;                                           // pelvis moves back when sitting down from a standstill, m
const KNEE_REACH = 0.45, KNEE_CLEAR = 0.2, KNEE_TRIGGER = 0.114;
const FACE_KINDS = ['handshake', 'hug', 'high_five', 'pass_object'];
const POSTURE_ID = { stand: 0, sit: 1, low: 2 };

const frame = (t) => round(t * FPS);
const seconds = (f) => fixed(f / FPS, 1);
const wrap = (a) => mod(a + 180, 360) - 180;
const unit = ([x, y]) => { const n = norm(x, y) + 1e-9; return [x / n, y / n]; };
const left = ([x, y]) => [-y, x];
const neg = ([x, y]) => [-x, -y];
const facing = (deg) => { const r = deg * (Math.PI / 180); return [Math.sin(r), Math.cos(r)]; };
const headingOf = (x, y) => Math.atan2(x, y) * (180 / Math.PI);
const at = (a, f) => [a[2 * f], a[2 * f + 1]];
const minjerk = (n) => Float64Array.from({ length: n }, (_, i) => {
  const s = i === n - 1 ? 1 : i * (1 / (n - 1));
  return 10 * s ** 3 - 15 * s ** 4 + 6 * s ** 5;
});
const byTime = (a, b) => a.t0 - b.t0;

/** 'A:R->hand' -> [person, contact column]; null when it does not parse */
export function parseHand(h) {
  const m = /^\s*([AB])\s*:\s*([LR])\s*->\s*(hand|body)\s*$/.exec(h);
  return m && [m[1] === 'A' ? 0 : 1, (m[2] === 'L' ? 0 : 2) + (m[3] === 'hand' ? 0 : 1)];
}

/** Clamp times into the scene, fill defaults, drop what cannot be used, sort.  Returns [actions, warnings]. */
export function normalise(script, duration) {
  const warn = [], acts = [];
  structuredClone(script.actions ?? []).forEach((a, k) => {
    a.id ??= k;
    if (!['move', 'turn', 'posture', 'contact', 'follow'].includes(a.type) || !['A', 'B'].includes(a.who)) {
      warn.push(`action ${a.id}: invalid type / who, dropped`);
      return;
    }
    const t0 = Math.max(Number(a.t0 ?? 0), 0.35);
    if (t0 > duration - 0.2) { warn.push(`action ${a.id}: starts after the scene ends, dropped`); return; }
    a.t0 = round(t0, 3);
    if (a.t1 != null) a.t1 = round(Math.min(Math.max(Number(a.t1), a.t0 + 0.2), duration), 3);
    if (a.type === 'contact') {
      if (!KINDS.includes(a.kind)) { warn.push(`action ${a.id}: unknown contact kind, dropped`); return; }
      a.t1 ??= round(Math.min(a.t0 + 1.5, duration), 3);
      if (!a.hands?.length) {
        const other = a.who === 'A' ? 'B' : 'A';
        a.hands = DEFAULT_HANDS[a.kind].map((h) => h.replace('I:', `${a.who}:`).replace('P:', `${other}:`));
      }
    }
    if (a.type === 'follow') a.t1 ??= duration;
    if (a.type === 'posture' && !POSTURES.includes(a.posture)) { warn.push(`action ${a.id}: unknown posture, dropped`); return; }
    acts.push(a);
  });
  return [acts.sort((a, b) => a.t0 - b.t0 || a.id - b.id), warn];
}

/** smallest distance between segments a0-a1 and b0-b1 (0 when they cross) */
function segmentDistance(a0, a1, b0, b1) {
  const pt = (p, s0, s1) => {
    const d = [s1[0] - s0[0], s1[1] - s0[1]];
    const t = clip(((p[0] - s0[0]) * d[0] + (p[1] - s0[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1] + 1e-12), 0, 1);
    return norm(p[0] - (s0[0] + t * d[0]), p[1] - (s0[1] + t * d[1]));
  };
  const side = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  if (side(b0, b1, a0) * side(b0, b1, a1) < 0 && side(a0, a1, b0) * side(a0, a1, b1) < 0) return 0;
  return Math.min(pt(a0, b0, b1), pt(a1, b0, b1), pt(b0, a0, a1), pt(b1, a0, a1));
}

/** distance between the thighs (pelvis -> knee) of the two people */
export function thighDistance(pa, ha, pb, hb) {
  const knee = (p, h) => { const f = facing(h); return [p[0] + KNEE_REACH * f[0], p[1] + KNEE_REACH * f[1]]; };
  return segmentDistance(pa, knee(pa, ha), pb, knee(pb, hb));
}
export { KNEE_TRIGGER };

/** [start, end) of every run of true */
function runs(flags) {
  const out = [];
  for (let i = 0, s = -1; i <= flags.length; i++) {
    if (flags[i] && s < 0) s = i;
    if (!flags[i] && s >= 0) { out.push([s, i]); s = -1; }
  }
  return out;
}

class Compilation {
  constructor(T, start, diag) {
    this.T = T;
    this.start = start;
    this.diag = diag;
    this.P = start.pos.map((p) => Float64Array.from({ length: 2 * T }, (_, i) => p[i % 2]));
    this.H = start.heading.map((h) => new Float64Array(T).fill(h));
  }

  postureTrack(acts) {
    const { T } = this;
    this.post = this.start.posture.map((p) => new Int8Array(T).fill(p));
    this.switches = [];
    for (const a of acts) {
      if (a.type !== 'posture') continue;
      const k = 'AB'.indexOf(a.who), f = Math.min(T - 1, frame(a.t0 + TRANS_S / 2));
      const to = POSTURE_ID[a.posture], from = this.post[k][f];
      if (to !== from) {
        this.post[k].fill(to, f);
        this.switches.push({ f, k, from, to });
      }
    }
  }

  // ---------------------------------------------------------------- positions
  buildPerson(k, moves, partner) {
    const { T, H, diag } = this, pos = Float64Array.from({ length: 2 * T }, (_, i) => this.start.pos[k][i % 2]);
    const hold = (f, x, y) => { for (let i = f; i < T; i++) { pos[2 * i] = x; pos[2 * i + 1] = y; } };
    let busy = SEED_FRAMES;
    for (const a of [...moves].sort(byTime)) {
      if (a.type === 'shift') {                                   // pelvis shift of a posture change: added on top
        const f0 = Math.max(SEED_FRAMES, frame(a.t0)), f1 = Math.min(T - 1, frame(a.t1));
        if (f1 > f0 && Math.abs(a.amount) > 1e-3) {
          const ramp = minjerk(f1 - f0 + 1), d = facing(H[k][(f0 + f1) >> 1]);
          for (let f = f0; f < T; f++) {
            const r = f <= f1 ? ramp[f - f0] : 1;
            pos[2 * f] += r * d[0] * a.amount;
            pos[2 * f + 1] += r * d[1] * a.amount;
          }
        }
        continue;
      }
      const f0 = Math.max(frame(a.t0), busy);
      if (f0 >= T - 1) continue;
      const p0 = at(pos, f0), q0 = at(partner, f0);
      if (a.type === 'follow') {
        const f1 = Math.min(T - 1, frame(a.t1));
        if (f1 <= f0) continue;
        this.follow(a, pos, p0, f0, f1, partner, H[1 - k]);
        hold(f1 + 1, ...at(pos, f1));
        busy = f1;
        continue;
      }
      let tgt = this.target(a, p0, f0, partner, H[1 - k]);
      if (!tgt) continue;
      const gapTo = ([x, y]) => norm(x - q0[0], y - q0[1]);
      if (a.idle) {                                               // never step into the partner, nor far away
        const g0 = gapTo(p0), g1 = gapTo(tgt);
        if (g1 < Math.max(0.7, Math.min(g0, 1)) || g1 > Math.max(g0, 1.6)) {
          tgt = [2 * p0[0] - tgt[0], 2 * p0[1] - tgt[1]];         // step the other way
          const g = gapTo(tgt);
          if (g < 0.7 || g > Math.max(g0, 1.6)) continue;
        }
      }
      tgt = tgt.map((v) => clip(v, -AREA, AREA));
      const d = norm(tgt[0] - p0[0], tgt[1] - p0[1]);
      if (d < 0.03) continue;
      let dur;
      if (a.t1 != null) {
        dur = Math.max(a.t1 - a.t0, 0.6);
        if (d / dur > MAX_SPEED / 1.875) {
          dur = d / (MAX_SPEED / 1.875);
          diag.warn.push(`action ${a.id}: ${fixed(d, 2)} m in ${fixed(a.t1 - a.t0, 1)} s is too fast; took ${fixed(dur, 1)} s`);
        }
      } else dur = Math.max(0.8, d / (SPEED[a.speed ?? 'normal'] ?? 0.6));
      const n = Math.max(2, round(dur * FPS) + 1), f1 = Math.min(T - 1, f0 + n - 1);
      this.walk(pos, p0, tgt, at(partner, Math.min(T - 1, (f0 + f1) >> 1)), minjerk(n), f0, f1);
      hold(f1 + 1, ...at(pos, f1));
      busy = f1;
      a.span = [f0, f1];
      a.look = a.facing || (d < 1 ? 'partner' : 'travel');
    }
    return pos;
  }

  /** keep `dist` beside / behind the partner: critically damped tracking, about 0.2 s behind */
  follow(a, pos, p0, f0, f1, partner, partnerHead) {
    const dist = a.dist ?? 0.7, w = 2 * Math.PI * 0.8;
    const cur = [...p0], vel = [0, 0];
    for (let f = f0; f <= f1; f++) {
      const fwd = unit(facing(partnerHead[f]));
      const side = { left: left(fwd), right: neg(left(fwd)), behind: neg(fwd), front: fwd }[a.side ?? 'right'];
      for (let c = 0; c < 2; c++) {
        const goal = partner[2 * f + c] + side[c] * dist;
        vel[c] += (w * w * (goal - cur[c]) - 2 * w * vel[c]) / FPS;
      }
      const sp = norm(...vel);
      if (sp > MAX_SPEED) { vel[0] *= MAX_SPEED / sp; vel[1] *= MAX_SPEED / sp; }
      for (let c = 0; c < 2; c++) { cur[c] += vel[c] / FPS; pos[2 * f + c] = cur[c]; }
    }
  }

  target(a, p0, f0, partner, partnerHead) {
    const t = a.target ?? {}, mode = t.mode ?? a.mode ?? 'offset';
    if (mode === 'point') return t.X == null || t.Y == null ? null : [Number(t.X), Number(t.Y)];
    if (mode === 'offset') return [p0[0] + (t.dX ?? 0), p0[1] + (t.dY ?? 0)];
    const dist = Number(t.dist ?? 1), q0 = at(partner, f0), gap = norm(p0[0] - q0[0], p0[1] - q0[1]);
    if (mode === 'away') {
      const u = unit([p0[0] - q0[0], p0[1] - q0[1]]), r = Math.max(dist, gap);
      return [q0[0] + u[0] * r, q0[1] + u[1] * r];
    }
    // mode partner: where the partner will be on arrival
    const est = Math.min(this.T - 1, f0 + Math.trunc((gap / 0.6) * FPS)), q = at(partner, est);
    const fwd = unit(facing(partnerHead[est])), side = t.side ?? 'front', rel = [p0[0] - q[0], p0[1] - q[1]];
    const d = side === 'front' ? (norm(...rel) > 0.05 ? unit(rel) : fwd)       // front: the partner turns to them anyway
      : { left: left(fwd), right: neg(left(fwd)), behind: neg(fwd) }[side];
    return [q[0] + d[0] * dist, q[1] + d[1] * dist];
  }

  /** straight line, or a quadratic detour when it passes within 0.55 m of the partner */
  walk(pos, p0, p1, obstacle, s, f0, f1, clear = 0.55) {
    const seg = [p1[0] - p0[0], p1[1] - p0[1]], L = norm(...seg);
    const u = clip(((obstacle[0] - p0[0]) * seg[0] + (obstacle[1] - p0[1]) * seg[1]) / (L * L + 1e-9), 0, 1);
    const near = [p0[0] + u * seg[0], p0[1] + u * seg[1]], off = [near[0] - obstacle[0], near[1] - obstacle[1]];
    const dmin = norm(...off), straight = dmin >= clear || u === 0 || u === 1 || L < 0.3;
    const side = dmin > 1e-3 ? unit(off) : left(unit(seg));
    for (let f = f0; f <= f1; f++) {
      const v = s[f - f0];
      for (let c = 0; c < 2; c++) {
        pos[2 * f + c] = straight ? p0[c] + v * seg[c]
          : (1 - v) ** 2 * p0[c] + 2 * (1 - v) * v * (near[c] + side[c] * (clear - dmin) * 2) + v ** 2 * p1[c];
      }
    }
  }

  // ---------------------------------------------------------------- headings
  buildHeading(k, acts, autoMoves) {
    const { T } = this, pos = this.P[k], partner = this.P[1 - k], post = this.post[k], bias = this.bias[k];
    const vel = gaussian2(gradient2(pos, FPS), 2);
    const mode = new Array(T).fill('attend'), fixedTo = new Float64Array(T);
    for (const a of acts) {
      if (a.type !== 'turn') continue;
      const f0 = frame(a.t0), face = a.facing || a.face || 'partner';
      if (['partner', 'away', 'keep'].includes(face)) mode.fill(face, f0);
      else if (face === 'angle' || face === 'point') {
        mode.fill('fixed', f0);
        fixedTo.fill(face === 'angle' ? a.angle_deg ?? 0
          : headingOf((a.X ?? 0) - pos[2 * f0], (a.Y ?? 0) - pos[2 * f0 + 1]), f0);
      }
    }
    const look = new Array(T).fill('travel');
    for (const a of [...acts, ...autoMoves]) if (a.type === 'move' && a.span) look.fill(a.look, a.span[0], a.span[1] + 1);
    const sittingDown = new Uint8Array(T), half = frame(TRANS_S / 2);        // hold the heading while sitting down
    for (let f = 1; f < T; f++) if (post[f] === 1 && post[f - 1] !== 1) sittingDown.fill(1, Math.max(0, f - half), f + half + 1);

    const out = new Float64Array(T), settle = frame(SETTLE_S);
    let cur = this.start.heading[k], rate = 0, turning = false, seat = cur;
    for (let f = 0; f < T; f++) {
      if (f < SEED_FRAMES) { out[f] = cur; continue; }
      const m = mode[f], seated = post[f] === 1;
      const toPartner = headingOf(partner[2 * f] - pos[2 * f], partner[2 * f + 1] - pos[2 * f + 1]);
      const moving = norm(vel[2 * f], vel[2 * f + 1]) > 0.15;
      let vmax = seated ? TURN_V.sit : TURN_V.idle, tgt, strict = true;
      if (seated && post[f - 1] !== 1) seat = cur;
      if (this.contactFace[f]) tgt = toPartner;
      else if (moving && look[f] === 'travel') { tgt = headingOf(vel[2 * f], vel[2 * f + 1]); vmax = TURN_V.walk; }
      else if (moving && look[f] === 'partner') tgt = toPartner;
      else if (m === 'partner') tgt = wrap(toPartner + 0.4 * bias[f]);
      else if (m === 'away') tgt = wrap(toPartner + 180);
      else if (m === 'fixed') tgt = fixedTo[f];
      else if (m === 'keep' || f < settle) tgt = cur;
      else { tgt = wrap(toPartner + bias[f]); strict = false; }   // default: attend to the partner loosely
      if (seated) {                                               // the pelvis stays near the seat's orientation
        if (!strict) tgt = seat;
        tgt = wrap(seat + clip(wrap(tgt - seat), -SEAT_TURN, SEAT_TURN));
      }
      if (sittingDown[f]) { tgt = cur; strict = true; }
      const err = wrap(tgt - cur), active = strict || turning || Math.abs(err) > 40;
      if (!strict) turning = active && Math.abs(err) > 8;
      const want = active ? clip(TURN_K * err, -vmax, vmax) : 0;
      rate += clip(want - rate, -TURN_A / FPS, TURN_A / FPS);
      cur = wrap(cur + rate / FPS);
      out[f] = cur;
    }
    return out;
  }

  /** small unscripted steps while a person stands idle */
  idleSteps(acts, rng) {
    const { T } = this, out = [];
    for (let k = 0; k < 2; k++) {
      const busy = new Uint8Array(T).fill(1, 0, FPS);
      for (const a of acts) {
        if ((['move', 'follow', 'posture'].includes(a.type) && a.who === 'AB'[k]) || a.type === 'contact') {
          const t1 = a.t1 || a.t0 + (a.type === 'posture' ? TRANS_S : 3);
          busy.fill(1, Math.max(0, frame(a.t0 - 1.5)), Math.max(0, frame(t1 + 1.5) + 1));
        }
      }
      let t = rng.exponential(60 / IDLE_RATE);
      while (t < T / FPS - 1.5) {
        const f = frame(t);
        if (!busy.subarray(f, f + FPS).includes(1) && this.post[k][f] === 0) {
          const mag = clip(rng.lognormal(Math.log(0.17), 0.45), 0.08, 0.3), ang = rng.uniform(0, 2 * Math.PI);
          const dur = Math.max(0.8, mag / IDLE_SPEED) * rng.uniform(0.9, 1.15);
          out.push({ id: 4000 + out.length, who: 'AB'[k], type: 'move', t0: round(t, 2), t1: round(t + dur, 2),
            target: { mode: 'offset', dX: mag * Math.cos(ang), dY: mag * Math.sin(ang) }, facing: 'keep', auto: true, idle: true });
        }
        t += rng.exponential(60 / IDLE_RATE);
      }
    }
    return out;
  }

  simulate(acts, extra) {
    const moves = [...acts, ...extra, ...this.shifts, ...this.idle].filter((a) => ['move', 'follow', 'shift'].includes(a.type));
    const of = (list, k) => list.filter((a) => a.who === 'AB'[k]);
    for (let pass = 0; pass < 3; pass++) {
      this.P = [0, 1].map((k) => this.buildPerson(k, of(moves, k), this.P[1 - k]));
      for (let k = 0; k < 2; k++) this.H[k] = this.buildHeading(k, of(acts, k), of(moves, k).filter((a) => a.auto));
    }
  }

  gap(f) { const [a, b] = this.P; return norm(b[2 * f] - a[2 * f], b[2 * f + 1] - a[2 * f + 1]); }

  /** moves that bring the initiator into range of a contact, and a step back after a close one */
  contactMoves(acts) {
    const { T, post, diag } = this, extra = [];
    const contacts = acts.filter((a) => a.type === 'contact');
    for (const a of contacts) {
      const f0 = Math.min(T - 1, frame(a.t0)), [lo, mid, hi] = PRIORS.contact[a.kind], d = this.gap(f0);
      if (lo <= d && d <= hi) continue;
      const i = 'AB'.indexOf(a.who), mover = post[i][f0] !== 1 ? i : 1 - i;
      if (post[mover][f0] === 1) {
        diag.warn.push(`contact ${a.id} (${a.kind}): ${fixed(d, 2)} m apart, outside ${fixed(lo, 2)}-${fixed(hi, 2)} m, `
          + 'and both are seated (no auto move)');
        continue;
      }
      const need = Math.abs(d - mid), arrive = a.t0 - 0.15;
      const go = Math.max(0.35, arrive - Math.max(0.8, need / SPEED.normal));
      extra.push({ id: 3000 + extra.length, who: 'AB'[mover], type: 'move', t0: round(go, 2), t1: round(arrive, 2),
        target: { mode: 'partner', dist: mid, side: 'front' }, speed: 'normal', facing: need < 1 ? 'partner' : 'travel', auto: true });
      diag.auto.push(`${'AB'[mover]} moves ${d > hi ? 'closer' : 'back'} (${fixed(d, 2)} -> ${fixed(mid, 2)} m) at `
        + `${fixed(go, 1)}-${fixed(arrive, 1)}s for contact ${a.id} (${a.kind})`);
    }
    contacts.sort(byTime).forEach((a, i) => {
      const f1 = Math.min(T - 1, frame(a.t1 + 0.5)), next = contacts[i + 1]?.t0 ?? Infinity;
      if (next - a.t1 < 3 || f1 >= T - FPS) return;
      const d = this.gap(f1);
      if (d < 0.7 && post['AB'.indexOf(a.who)][f1] !== 1) {
        const t0 = round(a.t1 + 0.3, 2);
        extra.push({ id: 3500 + i, who: a.who, type: 'move', t0, t1: round(t0 + 1.2, 2), target: { mode: 'away', dist: 0.9 },
          facing: 'partner', auto: true });
        diag.auto.push(`${a.who} steps back after contact ${a.id} (${a.kind}): ${fixed(d, 2)} -> 0.90 m at ${fixed(t0, 1)}s`);
      }
    });
    return extra;
  }

  pushApart(acts) {
    const { T, P, diag } = this, minGap = new Float64Array(T).fill(PRIORS.min_gap);
    for (const a of acts) {
      if (a.type === 'contact' && a.kind === 'hug') minGap.fill(0.18, Math.max(0, frame(a.t0 - 0.8)), frame(a.t1 + 0.8) + 1);
    }
    let pushes = 0;
    for (let pass = 0; pass < 3; pass++) {
      const corr = new Float64Array(2 * T);
      let worst = 0;
      for (let f = 0; f < T; f++) {
        const short = Math.max(minGap[f] - this.gap(f), 0), u = unit([P[1][2 * f] - P[0][2 * f], P[1][2 * f + 1] - P[0][2 * f + 1]]);
        worst = Math.max(worst, short);
        corr[2 * f] = (u[0] * short) / 2;
        corr[2 * f + 1] = (u[1] * short) / 2;
      }
      if (worst < 0.005) break;
      for (let f = 0; f < T; f++) if (minGap[f] - this.gap(f) > 0.005) pushes++;
      const c = gaussian2(corr, 6);
      for (let i = 0; i < 2 * T; i++) { P[0][i] -= c[i] * 1.3; P[1][i] += c[i] * 1.3; }
    }
    if (pushes) diag.warn.push(`pushed apart on ${pushes} frames (too close for the situation)`);
  }

  /** Two seated people whose thighs would touch: turn them back toward their seats, then move the seats apart if needed. */
  clearSeats() {
    const { T, post, diag } = this, both = Uint8Array.from(post[0], (p, f) => (p === 1 && post[1][f] === 1 ? 1 : 0));
    const thighs = (P, H, f) => thighDistance(at(P[0], f), H[0][f], at(P[1], f), H[1][f]);
    const now = Float64Array.from(both, (b, f) => (b ? thighs(this.P, this.H, f) : Infinity));
    const bad = Uint8Array.from(now, (d) => (d < KNEE_CLEAR ? 1 : 0));
    for (const [s0, s1] of runs(bad)) if (Math.min(...now.subarray(s0, s1)) >= KNEE_TRIGGER) bad.fill(0, s0, s1);
    if (!bad.includes(1)) return;
    const seat = this.H.map((h) => h.slice());
    for (let k = 0; k < 2; k++) for (let f = 1; f < T; f++) if (post[k][f] === 1 && post[k][f - 1] === 1) seat[k][f] = seat[k][f - 1];
    const dev = [0, 1].map((k) => this.H[k].map((h, f) => wrap(h - seat[k][f])));
    const need = Float64Array.from(bad, (b, f) => {               // smallest pull-back toward the seats that clears
      if (!b) return 0;
      for (let i = 0; i <= 20; i++) {
        const alpha = i === 20 ? 1 : i * 0.05, h = [0, 1].map((k) => wrap(seat[k][f] + (1 - alpha) * dev[k][f]));
        if (thighDistance(at(this.P[0], f), h[0], at(this.P[1], f), h[1]) >= KNEE_CLEAR) return alpha;
      }
      return 1;
    });
    const alpha = maximum1d(need, 2 * FPS + 1);
    const delta = [0, 1].map((k) => gaussian1d(dev[k].map((d, f) => -(alpha[f] * both[f]) * d), FPS / 2, 'nearest').fill(0, 0, SEED_FRAMES));
    const H = [0, 1].map((k) => this.H[k].map((h, f) => wrap(h + delta[k][f])));
    const still = both.map((b, f) => (b && thighs(this.P, H, f) < KNEE_CLEAR ? 1 : 0)), widened = [];
    if (still.includes(1)) {
      for (const [s0, s1] of runs(both)) {
        if (!still.subarray(s0, s1).includes(1)) continue;
        if (s0 < SEED_FRAMES) {
          diag.warn.push(`seat clearance: thighs too close at ${seconds(s0)}-${seconds(s1)}s from the start (seed frames), not widened`);
          continue;
        }
        const between = [0, 1].map((c) => median(Array.from({ length: s1 - s0 }, (_, i) => this.P[1][2 * (s0 + i) + c] - this.P[0][2 * (s0 + i) + c])));
        const line = unit(between);
        const w = gaussian1d(new Float64Array(T).fill(1, s0, s1), FPS / 2).map((v) => clip(v * 1.6, 0, 1)).fill(0, 0, SEED_FRAMES);
        let best = null;
        for (const [name, u] of [['apart', line], ['sideways', left(line)], ['sideways', neg(left(line))]]) {
          let extra, trial;
          for (let i = 0; i < 50; i++) {                          // smallest offset that clears the whole stretch
            extra = 0.02 + i * 0.02;
            trial = [0, 1].map((k) => this.P[k].map((v, j) => v + (k ? 1 : -1) * ((w[j >> 1] * extra) / 2) * u[j % 2]));
            let clear = true;
            for (let f = s0; f < s1 && clear; f++) clear = thighs(trial, H, f) >= KNEE_CLEAR;
            if (clear) break;
          }
          if (!best || extra < best.extra - 1e-9) best = { extra, name, trial };
        }
        this.P = best.trial;
        widened.push(`${seconds(s0)}-${seconds(s1)}s ${fixed(best.extra, 2)} m ${best.name}`);
      }
    }
    const turn = Math.max(...delta.map((d) => d.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
    diag.auto.push(`seat clearance: thighs closer than ${KNEE_CLEAR} m on ${bad.reduce((n, b) => n + b, 0)} seated frames; `
      + `turned back toward the seats (max ${fixed(turn, 0)} deg)` + (widened.length ? `; seats moved ${widened.join(', ')}` : ''));
    this.H = H;
  }

  swayAndSmooth(seed) {
    const { T, post } = this, rng = new Rng(seed);
    for (let k = 0; k < 2; k++) {
      const p = this.P[k], v = gradient2(p, FPS);
      const idle = gaussian1d(Float64Array.from({ length: T }, (_, f) => (norm(v[2 * f], v[2 * f + 1]) < 0.1 ? 1 : 0)), 6);
      const n = gaussian2(Float64Array.from({ length: 2 * T }, () => rng.normal()), FPS * 0.7);
      const sd = [0, 1].map((c) => std(n.filter((_, i) => i % 2 === c), runningSum) + 1e-9);
      for (let i = 0; i < 2 * T; i++) p[i] += ((n[i] / sd[i % 2]) * (PRIORS.sway[post[k][i >> 1]] * idle[i >> 1])) / Math.SQRT2;
      for (let i = 0; i < 2 * SEED_FRAMES; i++) p[i] = this.start.pos[k][i % 2];
      const h = this.H[k].fill(this.start.heading[k], 0, SEED_FRAMES), dir = new Float64Array(2 * T);
      for (let f = 0; f < T; f++) dir.set(facing(h[f]), 2 * f);
      const s = gaussian2(dir, 3, 'nearest');
      this.H[k] = h.map((_, f) => headingOf(s[2 * f], s[2 * f + 1]));
    }
  }

  contactLabels(acts) {
    const { T, P, H, diag } = this, contact = new Uint8Array(T * 8);
    for (const a of acts) {
      if (a.type !== 'contact') continue;
      const f0 = frame(a.t0), f1 = Math.min(T - 1, frame(a.t1)), fm = Math.min(T - 1, (f0 + f1) >> 1), far = [];
      for (const h of a.hands) {
        const hand = parseHand(h);
        if (!hand) { diag.warn.push(`action ${a.id}: bad hand spec '${h}'`); continue; }
        const [p, c] = hand;
        for (let f = f0; f <= f1; f++) contact[(2 * f + p) * 4 + c] = 1;
        const side = left(facing(H[p][fm])), other = at(P[1 - p], fm), [x, y] = at(P[p], fm);
        const reach = (s) => norm(x + s * side[0] * 0.18 - other[0], y + s * side[1] * 0.18 - other[1]);
        const s = c < 2 ? 1 : -1;
        if (reach(s) - reach(-s) > 0.12) far.push(h);
      }
      const d = this.gap(f0), [lo, , hi] = PRIORS.contact[a.kind];
      const err = [0, 1].map((k) => Math.abs(wrap(H[k][f0] - headingOf(P[1 - k][2 * f0] - P[k][2 * f0], P[1 - k][2 * f0 + 1] - P[k][2 * f0 + 1]))));
      diag.contacts.push({ id: a.id, kind: a.kind, t: [a.t0, a.t1], dist: round(d, 2), range: [round(lo, 2), round(hi, 2)],
        facing_err: err.map((e) => round(e)), ok: lo - 0.05 <= d && d <= hi + 0.05 && !far.length });
      if (far.length) {
        diag.warn.push(`contact ${a.id} (${a.kind}): ${far.join(', ')} is the hand on the far side from the partner `
          + '(the arm would cross the body); use the other hand or turn the person');
      }
    }
    return contact;
  }

  report() {
    const { T, P, diag } = this;
    for (let k = 0; k < 2; k++) {
      const v = gradient2(P[k], FPS);
      let max = 0, len = 0;
      for (let f = 0; f < T; f++) {
        max = Math.max(max, norm(v[2 * f], v[2 * f + 1]));
        if (f) len += norm(P[k][2 * f] - P[k][2 * f - 2], P[k][2 * f + 1] - P[k][2 * f - 1]);
      }
      diag.moves.push({ who: 'AB'[k], max_speed: round(max, 2), path_len: round(len, 2) });
    }
    let best = 0;
    for (let f = 1; f < T; f++) if (this.gap(f) < this.gap(best)) best = f;
    diag.min_gap = [round(this.gap(best), 2), round(best / FPS, 2)];
  }
}

/** seated people stand up before they walk; adds the missing stand-ups and delays moves that start too early */
function standBeforeWalking(acts, c) {
  const auto = [], { diag } = c;
  for (const a of acts) {
    if (a.type !== 'move' && a.type !== 'follow') continue;
    const k = 'AB'.indexOf(a.who);
    const up = acts.filter((b) => b.type === 'posture' && b.who === a.who && b.t0 <= a.t0 + TRANS_S && b.posture !== 'sit').at(-1);
    if (up && up.t0 + TRANS_S > a.t0) {
      a.t0 = round(up.t0 + TRANS_S, 2);
      diag.auto.push(`action ${a.id} (${a.who} move) delayed to ${fixed(a.t0, 1)}s, after standing up`);
    } else if (c.post[k][Math.min(frame(a.t0), c.T - 1)] === 1) {
      const t0 = Math.max(0.35, a.t0 - TRANS_S);
      auto.push({ id: 1000 + auto.length, who: a.who, type: 'posture', t0, posture: 'stand', auto: true });
      a.t0 = Math.max(a.t0, t0 + TRANS_S);
      diag.auto.push(`${a.who} stands up at ${fixed(t0, 1)}s before moving (action ${a.id})`);
    }
  }
  return auto;
}

/** script {actions}, scene (SCENE_FORMAT.md) -> plan */
export function compile(script, scene, { seed = 0 } = {}) {
  const T = round(scene.duration * FPS), start = startState(scene);
  const diag = { warn: [], auto: [], contacts: [], moves: [] };
  let [acts, warn] = normalise(script, scene.duration);
  diag.warn.push(...warn);
  const c = new Compilation(T, start, diag);
  c.postureTrack(acts);
  const auto = standBeforeWalking(acts, c), written = acts;
  if (auto.length) {
    acts = [...acts, ...auto].sort(byTime);
    c.postureTrack(acts);
  }
  c.contactFace = new Uint8Array(T);
  for (const a of acts) {
    if (a.type === 'contact' && FACE_KINDS.includes(a.kind)) c.contactFace.fill(1, Math.max(0, frame(a.t0 - 1.2)), frame(a.t1) + 1);
  }
  c.shifts = c.switches.map(({ f, k, from, to }, i) => ({ id: 2000 + i, who: 'AB'[k], type: 'shift', auto: true,
    t0: Math.max(0.35, f / FPS - TRANS_S / 2), t1: f / FPS + TRANS_S / 2, amount: PRIORS.shift[`${from},${to}`] ?? 0 }));
  c.idle = c.idleSteps(acts, new Rng(seed + 17));
  const gaze = new Rng(seed + 29);
  c.bias = [0, 1].map(() => {
    const noise = Float64Array.from({ length: T + 12 * FPS }, () => gaze.normal());
    const b = gaussian1d(noise, 3 * FPS, 'wrap').slice(6 * FPS, 6 * FPS + T), sd = std(b) + 1e-9;
    return b.map((v) => (v / sd) * GAZE_BIAS);
  });
  c.simulate(acts, []);

  let reseat = false;                                             // sitting down from a standstill: the full backward shift
  c.switches.forEach(({ f, k, from, to }, i) => {
    if (from !== 0 || to !== 1) return;
    const a = Math.max(1, f - Math.trunc(1.5 * FPS)), b = Math.max(2, f - Math.trunc(0.6 * FPS)), p = c.P[k];
    let v = 0;
    for (let g = a; g < b; g++) v = Math.max(v, norm(p[2 * g] - p[2 * g - 2], p[2 * g + 1] - p[2 * g - 1]) * FPS);
    if (b > a && v < 0.15) {
      c.shifts[i].amount = -SIT_SHIFT;
      reseat = true;
      diag.auto.push(`${'AB'[k]} sits down from a standstill at ${seconds(f)}s: pelvis ${SIT_SHIFT} m back`);
    }
  });
  if (reseat) c.simulate(acts, []);
  const extra = c.contactMoves(acts);
  if (extra.length) c.simulate(acts, extra);
  c.pushApart(acts);
  c.clearSeats();
  c.swayAndSmooth(seed);
  const contact = c.contactLabels(acts);
  c.report();
  diag.warn = [...new Set(diag.warn)];                            // every pass reports the same fast move again
  diag.script = { ...script, actions: written.map(({ span, look, ...a }) => a) };
  return toPlan(c, contact, scene, start, diag);
}

function toPlan({ T, P, H, post }, contact, scene, start, diag) {
  const root_xz = new Float32Array(T * 4), heading = new Float32Array(T * 8), posture_hard = new Int8Array(T * 2);
  const map = { pos: new Float64Array(T * 4), heading: new Float64Array(T * 2) };
  for (let k = 0; k < 2; k++) {
    for (let f = 0; f < T; f++) {
      const i = 2 * f + k, x = P[k][2 * f], y = P[k][2 * f + 1], yaw = (180 - H[k][f]) * (Math.PI / 180);
      root_xz.set([x, -y], 2 * i);
      const w = Math.fround(Math.cos(yaw / 2)), s = w < 0 ? -1 : 1;
      heading.set([s * w, s * 0, s * Math.sin(yaw / 2), s * 0], 4 * i);
      posture_hard[i] = post[k][f];
      map.pos.set([x, y], 2 * i);
      map.heading[i] = H[k][f];
    }
  }
  return { fps: FPS, T, seq: scene.seq ?? scene.id ?? '', persons: scene.persons ?? scene.characters.map((ch) => ch.name),
    root_xz, heading, posture_hard, contact, seed_posture: Int8Array.from(start.posture), seed_static: scene.start.root_xz ? 0 : 1,
    diag, map };
}
