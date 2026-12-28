// What the upper-body network is told besides the past: foot phase and facing of the generated legs, who speaks when,
// how active each person is, finger energy.
import { J } from './skeleton.mjs';
import { gaussianColumns, minimum, uniformMean } from './filters.mjs';

/** Foot contacts (T*2) of a clip from the toe positions: slow and near the lowest height within four seconds. */
function footContacts(sk, pos) {
  const T = pos.length / (J * 3), out = new Uint8Array(T * 2);
  sk.legs.forEach(([, , , toe], side) => {
    const x = new Float64Array(T * 3);
    for (let t = 0; t < T; t++) for (let c = 0; c < 3; c++) x[t * 3 + c] = pos[(t * J + toe) * 3 + c] * 100;
    const y = gaussianColumns(x, 3, 1.5), v = new Float64Array(T), h = new Float64Array(T);
    for (let t = 0; t < T; t++) { h[t] = y[t * 3 + 1]; if (t + 1 < T) v[t] = Math.hypot(y[t * 3 + 3] - y[t * 3], y[t * 3 + 4] - y[t * 3 + 1], y[t * 3 + 5] - y[t * 3 + 2]); }
    if (T > 1) v[T - 1] = v[T - 2];
    const floor = minimum(h, 121);
    for (const k of [1, 1.5, 2.25]) {
      let n = 0;
      for (let t = 0; t < T; t++) { const on = v[t] <= 0.2 * k && h[t] - floor[t] <= 5; out[t * 2 + side] = on; n += on; }
      if (n / T >= 0.15) break;
    }
  });
  return out;
}

const median = (x) => { const s = [...x].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** (T*4) sin and cos of the phase between two foot contacts, left then right. */
function footPhase(contact) {
  const T = contact.length / 2, out = new Float64Array(T * 4);
  for (let s = 0; s < 2; s++) {
    const on = [];
    for (let t = 0; t < T; t++) if (contact[t * 2 + s] && !(t > 0 && contact[t * 2 - 2 + s])) on.push(t);
    const cycle = on.length >= 2 ? median(on.slice(1).map((v, i) => v - on[i])) : 30;
    const knots = on.length ? [on[0] - cycle, ...on, on[on.length - 1] + cycle] : [0, cycle];
    while (knots[0] > 0) knots.unshift(knots[0] - cycle);
    while (knots[knots.length - 1] < T) knots.push(knots[knots.length - 1] + cycle);
    const sc = new Float64Array(T * 2);
    for (let t = 0, k = 0; t < T; t++) {
      while (k + 2 < knots.length && knots[k + 1] <= t) k++;
      const a = (2 * Math.PI * (t - knots[k])) / (knots[k + 1] - knots[k]);
      sc[t * 2] = Math.sin(a); sc[t * 2 + 1] = Math.cos(a);
    }
    const y = gaussianColumns(sc, 2, 3);
    for (let t = 0; t < T; t++) { const n = Math.hypot(y[t * 2], y[t * 2 + 1]) + 1e-8; out[t * 4 + s * 2] = y[t * 2] / n; out[t * 4 + s * 2 + 1] = y[t * 2 + 1] / n; }
  }
  return out;
}

export function legFeatures(sk, clip) {
  const { pos } = sk.fk(clip.rot, clip.root, sk.legJoints);
  return { phase: footPhase(footContacts(sk, pos)), forward: sk.hipForward(pos) };
}

/** words [[person, t0, t1], ...] in seconds -> (T) 1 while the person speaks; pauses under 0.3 s are closed. */
export function speaking(words, person, T) {
  const on = new Uint8Array(T);
  for (const [p, t0, t1] of words) if (p === person) on.fill(1, Math.max(0, Math.trunc((t0 - 0.1) * 30)), Math.max(0, Math.min(T, Math.ceil((t1 + 0.1) * 30))));
  let last = -1;
  for (let t = 0; t < T; t++) if (on[t]) { if (last >= 0 && t - last > 1 && t - last <= 9) on.fill(1, last, t); last = t; }
  return on;
}

/** 2 (gesturing) where the person speaks for most of a second, else 0 (still). */
export const activity = (speak) => Int32Array.from(uniformMean(speak, 31, 'nearest'), (v) => (v > 0.5 ? 2 : 0));
