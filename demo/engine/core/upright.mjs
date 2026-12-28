// Standing posture, after the foot lock and with the feet kept where they are: roll back a tipped pelvis, undo squats the
// plan does not ask for, straighten the knees where the plan stands still, and add the slow sway of a standing person.
import { add, axisAngle, between, clamp, cross, dot, matq, mmul, mT, mvec, norm, qmat, scale, sub, unit } from './rotation.mjs';
import { J, matrix, vec } from './skeleton.mjs';
import { bend } from './footlock.mjs';
import { gaussian, gaussianColumns, interp, maximum, rampWeight, runs, uniformMean } from './filters.mjs';
import { uniform } from './rng.mjs';

const CFG = {
  tiltForward: 8, tiltBack: 15, standHeight: 0.924, heightTolerance: 0.015, knee: 6, ahead: 0.025, margin: 60, ramp: 30, sigma: 6, shortest: 60,
  reach: 0.995, liftSpan: 0.03, shiftRamp: 45, shiftSigma: 8, stillSpeed: 0.05,
  sway: { lateral: 0.55, fore_aft: 0.71, yaw: 1, pitch: 0, roll: 0.5 }, band: [0.1, 2], envelope: 0.6, envelopeBand: [0.02, 0.15],
};
const RAD = Math.PI / 180, UP = [0, 1, 0];
const smooth = (x) => gaussian(maximum(x, 2 * CFG.sigma + 1), CFG.sigma);
const some = (x, f) => { for (const v of x) if (f(v)) return true; return false; };

/** Per frame: the plan's pelvis is standing still. */
export function planStill(plan, p) {
  const T = plan.T, xz = new Float64Array(T * 2);
  for (let t = 0; t < T; t++) { xz[t * 2] = plan.root_xz[(t * 2 + p) * 2]; xz[t * 2 + 1] = plan.root_xz[(t * 2 + p) * 2 + 1]; }
  const y = gaussianColumns(xz, 2, 2), v = new Float64Array(T);
  for (let t = 0; t + 1 < T; t++) v[t] = Math.hypot(y[t * 2 + 2] - y[t * 2], y[t * 2 + 3] - y[t * 2 + 1]) * 30;
  if (T > 1) v[T - 1] = v[T - 2];
  return uniformMean(v, 15).map((s) => (s < CFG.stillSpeed ? 1 : 0));
}

/** Random phases on a spectrum: the real signal of length T with amplitude amp(f) at frequency f (Hz). */
function fromSpectrum(T, amp, phases) {
  const x = new Float64Array(T);
  for (let k = 1; k < phases.length; k++) {
    const a = amp((k * 30) / T);
    if (!a) continue;
    const w = (2 * Math.PI * k) / T, ph = 2 * Math.PI * phases[k], m = 2 * k === T ? 1 : 2;
    for (let t = 0; t < T; t++) x[t] += m * a * Math.cos(w * t + ph);
  }
  let mean = 0, sd = 0;
  for (const v of x) mean += v / T;
  for (const v of x) sd += (v - mean) ** 2 / T;
  sd = Math.sqrt(sd);
  return sd > 0 ? x.map((v) => v / sd) : null;
}

/** Five sway curves: lateral, fore-aft (cm), yaw, pitch, roll (degrees), with one slow common gain. */
export function swayCurves(T, spectrum, key) {
  const n = (T >> 1) + 1, inside = (f, [a, b]) => f >= a && f <= b;
  const out = ['lateral', 'fore_aft', 'yaw', 'pitch', 'roll'].map((ch, i) => {
    const row = spectrum.psd[spectrum.channels.indexOf(ch)], rms = CFG.sway[ch];
    const x = rms > 0 ? fromSpectrum(T, (f) => (inside(f, CFG.band) ? Math.sqrt(interp(f, spectrum.freqs, row)) : 0), uniform(`${key}/${i}`, n)) : null;
    return x ? x.map((v) => v * rms) : new Float64Array(T);
  });
  const e = fromSpectrum(T, (f) => (f > CFG.envelopeBand[0] && f < CFG.envelopeBand[1] ? 1 : 0), uniform(`${key}/5`, n));
  if (e) {
    const g = e.map((v) => Math.exp(CFG.envelope * v));
    let s = 0;
    for (const v of g) s += (v * v) / T;
    s = Math.sqrt(s);
    for (const x of out) for (let t = 0; t < T; t++) x[t] *= g[t] / s;
  }
  return out;
}

export class Upright {
  constructor(constants, skeleton) {
    this.sk = skeleton; this.spectrum = constants.sway; this.kneeRest = constants.knee_rest * RAD;
    const o = skeleton.offsets;
    this.leg = skeleton.legs.map(([hip, knee, ankle]) => ({ hip, knee, ankle, thigh: norm(o[knee]), shank: norm(o[ankle]) }));
  }

  fk(clip) { return this.sk.fk(clip.rot, clip.root, this.sk.legJoints); }

  heightOverFeet(pos, t) { return pos[t * J * 3 + 1] - Math.min(...this.sk.feet.map((j) => pos[(t * J + j) * 3 + 1])); }

  /** Highest vertical pelvis move that keeps both ankles within reach. */
  cap(hips, ankles, mayLower) {
    let c = Infinity;
    this.leg.forEach((l, k) => {
      const d = sub(hips[k], ankles[k]), r = (CFG.reach * (l.thigh + l.shank)) ** 2 - d[0] ** 2 - d[2] ** 2;
      c = Math.min(c, r > 0 ? Math.sqrt(r) - d[1] : -d[1]);
    });
    return mayLower ? c : Math.max(c, 0);
  }

  /** Upward pelvis move that brings the mean knee bend down to CFG.knee degrees above rest. */
  kneeLift(hips, ankles) {
    const flex = (dy) => this.leg.reduce((s, l, k) => {
      const d = sub(add(hips[k], [0, dy, 0]), ankles[k]);
      return s + Math.acos(clamp((dot(d, d) - l.thigh ** 2 - l.shank ** 2) / (2 * l.thigh * l.shank), -1, 1)) / 2;
    }, 0) - this.kneeRest, goal = CFG.knee * RAD;
    if (flex(0) <= goal) return 0;
    let lo = 0, hi = this.cap(hips, ankles, false);
    for (let i = 0; i < 25; i++) { const m = 0.5 * (lo + hi); if (flex(m) > goal) lo = m; else hi = m; }
    return 0.5 * (lo + hi);
  }

  kneeLifts(pos, weight, ankles) {
    const T = weight.length, y = new Float64Array(T);
    for (let t = 0; t < T; t++) if (weight[t] > 0) y[t] = this.kneeLift(this.leg.map((l) => vec(pos, t, l.hip)), ankles[t]);
    return smooth(y);
  }

  /** clip {rot, root} is changed in place. posture, still: per frame; touching: frames with a planned contact of the pair. */
  run(clip, { posture, still, touching, key }) {
    const { rot, root } = clip, T = root.length / 3, frames = [...Array(T).keys()];
    let { pos, mat } = this.fk(clip);
    const ok = Uint8Array.from(posture, (p) => (p === 0 ? 1 : 0));
    for (let t = 1; t < T; t++) if (posture[t] !== posture[t - 1]) ok.fill(0, Math.max(t - CFG.margin, 0), Math.min(t + CFG.margin, T));
    if (!some(ok, (v) => v)) return;
    const w = rampWeight(ok, CFG.ramp), setPelvis = (t, m) => rot.set(matq(m), t * J * 4);

    // 1. pelvis tilt: turn about the line through the hips, thighs keep their direction
    const fwd0 = this.sk.hipForward(pos);
    const tilt = frames.map((t) => { const m = matrix(mat, t, 0); return Math.atan2(m[1] * fwd0[t * 2] + m[7] * fwd0[t * 2 + 1], m[4]) / RAD; });
    const ef = smooth(tilt.map((v, t) => (ok[t] ? Math.max(v - CFG.tiltForward, 0) : 0))), eb = smooth(tilt.map((v, t) => (ok[t] ? Math.max(-CFG.tiltBack - v, 0) : 0)));
    const ang = frames.map((t) => (ef[t] - eb[t]) * w[t] * RAD);
    if (some(ang, (v) => Math.abs(v) > 1e-6)) {
      for (const t of frames) {
        const [l, r] = this.leg.map((g) => vec(pos, t, g.hip)), C = axisAngle(unit(sub(r, l)), ang[t]), G = matrix(mat, t, 0), Gn = mmul(C, G), M = mmul(mT(Gn), G), c = scale(add(l, r), 0.5);
        root.set(add(c, mvec(C, sub(vec(pos, t, 0), c))), t * 3);
        for (const g of this.leg) { const a = (t * J + g.hip) * 4; rot.set(matq(mmul(M, qmat(rot.subarray(a, a + 4)))), a); }
        setPelvis(t, Gn);
      }
      ({ pos, mat } = this.fk(clip));
    }

    // 2. how far the pelvis should rise
    const low = smooth(frames.map((t) => (ok[t] ? Math.max(CFG.standHeight - CFG.heightTolerance - this.heightOverFeet(pos, t), 0) : 0)));
    let lift = low.map((v, t) => v * w[t]);
    const long = new Uint8Array(T);
    for (const [a, b] of runs(ok.map((v, t) => v && still[t]))) if (b - a >= CFG.shortest) long.fill(1, a, b);
    const ws = rampWeight(long, CFG.ramp), standing = some(ws, (v) => v > 0);
    const ankles = frames.map((t) => this.leg.map((g) => vec(pos, t, g.ankle))), ankleR = frames.map((t) => this.leg.map((g) => matrix(mat, t, g.ankle)));
    if (standing) { const y = this.kneeLifts(pos, ws, ankles); lift = lift.map((v, t) => Math.max(v, y[t] * ws[t])); }
    if (!standing && !some(lift, (v) => v !== 0)) return;

    // 3. sway about the middle of the hips
    const fwd = this.sk.hipForward(pos), f3 = (t) => [fwd[t * 2], 0, fwd[t * 2 + 1]];
    const curves = standing ? swayCurves(T, this.spectrum, key).map((x) => x.map((v, t) => v * ws[t])) : null;
    const aheadBy = frames.map((t) => { const m = sub(scale(add(...ankles[t]), 0.5), vec(pos, t, 0)); return m[0] * fwd[t * 2] + m[2] * fwd[t * 2 + 1]; });
    if (curves) {
      for (const t of frames) {
        const f = f3(t), side = cross(UP, f), [lat, fore, yaw, pitch, roll] = curves.map((x) => x[t]);
        const R = mmul(mmul(axisAngle(UP, yaw * RAD), axisAngle(side, pitch * RAD)), axisAngle(f, roll * RAD)), c = scale(add(...this.leg.map((g) => vec(pos, t, g.hip))), 0.5);
        root.set(add(add(c, mvec(R, sub(vec(pos, t, 0), c))), scale(add(scale(side, lat), scale(f, fore)), 0.01)), t * 3);
        setPelvis(t, mmul(R, matrix(mat, t, 0)));
      }
    }
    let now = curves ? this.fk(clip).pos : pos;

    // 4. where a squat is undone, bring the pelvis over the feet (not while the two people touch)
    let shift = new Float64Array(T);
    if (some(lift, (v) => v > CFG.liftSpan)) {
      const keep = new Uint8Array(T);
      for (const [a, b] of runs(maximum(lift.map((v) => (v > CFG.liftSpan ? 1 : 0)), 2 * CFG.shiftRamp + 1, 'zero'))) if (!some(touching.subarray(a, b), (v) => v)) keep.fill(1, a, b);
      const wk = rampWeight(keep, CFG.shiftRamp);
      shift = gaussian(aheadBy.map((v) => Math.max(v - CFG.ahead, 0)), CFG.shiftSigma).map((v, t) => v * wk[t]);
      if (some(shift, (v) => v > 1e-4)) {
        for (const t of frames) { root[t * 3] += shift[t] * fwd[t * 2]; root[t * 3 + 2] += shift[t] * fwd[t * 2 + 1]; }
        now = this.fk(clip).pos;
        const both = ws.map((v, t) => Math.max(v, wk[t])), y = this.kneeLifts(now, both, ankles);
        lift = lift.map((v, t) => Math.max(v, y[t] * both[t]));
      }
    }

    // 5. lift within reach and put the feet back
    const mayLower = !!curves || some(shift, (v) => v > 1e-6);
    const moved = [];
    for (const t of frames) {
      const v = Math.min(lift[t], this.cap(this.leg.map((g) => vec(now, t, g.hip)), ankles[t], mayLower));
      if (Math.abs(v) > 1e-4 || shift[t] > 1e-6 || (curves && some(curves, (x) => Math.abs(x[t]) > 1e-6))) { root[t * 3 + 1] += v; moved.push(t); }
    }
    ({ pos, mat } = this.fk(clip));
    for (const t of moved) this.leg.forEach((g, k) => this.solveLeg(rot, pos, mat, t, g, ankles[t][k], ankleR[t][k]));
  }

  solveLeg(rot, pos, mat, t, g, target, ankleR) {
    const a = vec(pos, t, g.hip), b = vec(pos, t, g.knee), c = vec(pos, t, g.ankle), Rp = matrix(mat, t, 0), Rh = matrix(mat, t, g.hip), Rk = matrix(mat, t, g.knee);
    const l = clamp(norm(sub(target, a)), Math.abs(g.thigh - g.shank) + 1e-6, g.thigh + g.shank - 1e-6), { r0, r1 } = bend(a, b, c, l, [Rp[0], Rp[3], Rp[6]]);
    const Rh2 = mmul(between(sub(c, a), sub(target, a)), mmul(r0, Rh)), knee = mmul(mT(Rh), mmul(r1, Rk)), o = t * J * 4;
    rot.set(matq(mmul(mT(Rp), Rh2)), o + g.hip * 4);
    rot.set(matq(knee), o + g.knee * 4);
    rot.set(matq(mmul(mT(mmul(Rh2, knee)), ankleR)), o + g.ankle * 4);
  }
}
