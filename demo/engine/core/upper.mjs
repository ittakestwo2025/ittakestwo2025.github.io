// Stage 2: spine, head, arms and fingers of both people together, in blocks of 45 frames, given both legs, both voices,
// the planned contacts and 2 s of the motion generated so far.
import { sixq, writeSix } from './rotation.mjs';
import { J } from './skeleton.mjs';
import { Schedule } from './schedule.mjs';
import { normal } from './rng.mjs';
import { hermite } from './legs.mjs';

const SEAM = 30;                                                    // frames over which a block's seam is corrected
const AUDIO = 61, LOWER = 63;

export class UpperGenerator {
  constructor(constants, skeleton, net) {
    this.c = constants.upper; this.h0 = constants.pelvis_height; this.sk = skeleton; this.net = net;
    this.schedule = new Schedule(this.c); this.D = this.c.d_body + this.c.d_hand;
    const sd = this.c.finger_energy;
    this.energy = [sd.listening, sd.speaking];
  }

  /** Inputs of the block whose first new frame is s. people: {rot, root, phase, forward, speak, act}; the upper joints of
   *  rot are the past. first: no past at all, the block generates its own first frames. */
  inputs(people, plan, audio, s, first) {
    const { frames, past: P, context: C, prefix: K, mean, std, rel_clamp: far } = this.c, S = frames.length, D = this.D, T = plan.T, sk = this.sk;
    const f = (n) => new Float32Array(S * 2 * n), v = { x: f(D), lower: f(LOWER), rel: f(2), audio: f(AUDIO), speak: f(1), contact: f(4), fe: f(1), act: new Int32Array(S * 2), state: new Int32Array(S) };
    const at = (i) => Math.min(Math.max(s - P + i, 0), T - 1), o = at(P - 1) * 3, ox = people[0].root[o], oz = people[0].root[o + 2];
    for (let i = 0; i < S; i++) {
      const t = at(frames[i]);
      v.state[i] = i < C ? (first || s - P + frames[i] < 0 ? 2 : 1) : i < C + K ? (first ? 0 : 1) : 0;
      people.forEach((q, p) => {
        const a = i * 2 + p, r = q.root, l = a * LOWER, m = people[1 - p].root, fx = q.forward[t * 2], fz = q.forward[t * 2 + 1], n = Math.hypot(fx, fz) || 1;
        sk.upper.forEach((j, k) => writeSix(q.rot, (t * J + j) * 4, v.x, a * D + k * 6));
        for (let d = 0; d < D; d++) v.x[a * D + d] = (v.x[a * D + d] - mean[d]) / std[d];
        v.lower.set([r[t * 3] - ox, r[t * 3 + 2] - oz, fx / n, fz / n, r[t * 3 + 1] - this.h0], l);
        for (let c = 0; c < 4; c++) { v.lower[l + 5 + c] = q.phase[t * 4 + c]; v.contact[a * 4 + c] = plan.contact[(t * 2 + p) * 4 + c]; }
        sk.lower.forEach((j, k) => writeSix(q.rot, (t * J + j) * 4, v.lower, l + 9 + k * 6));
        v.rel[a * 2] = Math.min(Math.max(m[t * 3] - r[t * 3], -far), far); v.rel[a * 2 + 1] = Math.min(Math.max(m[t * 3 + 2] - r[t * 3 + 2], -far), far);
        v.audio.set(audio.subarray((t * 2 + p) * AUDIO, (t * 2 + p + 1) * AUDIO), a * AUDIO);
        v.speak[a] = q.speak[t]; v.act[a] = q.act[t]; v.fe[a] = this.energy[q.speak[t]];
      });
    }
    return v;
  }

  /** Changes the upper joints of people[].rot. onBlock({block, blocks, from, to}) after every block. */
  async run(people, plan, audio, { seed, speech = 2, body = 1.25, hands = 1.15 }, { onBlock, check }) {
    const { prefix: K, future: F, context: C, d_body: B } = this.c, S = this.c.frames.length, D = this.D, T = plan.T, n = S * 2 * D, sk = this.sk, steps = this.schedule.t.length;
    const blocks = Math.ceil((T - K) / F), cfg = Float32Array.of(speech), dims = { lower: LOWER, rel: 2, audio: AUDIO, speak: 1, contact: 4, fe: 1 };
    for (let b = 0, s = K; s < T; b++, s += F) {
      const first = b === 0, v = this.inputs(people, plan, audio, s, first), noise = (i) => normal(`${seed}/upper/${b * (steps + 1) + i}`, n);
      const fixed = { act: ['int32', v.act, [1, S, 2]], state: ['int32', v.state, [1, S]], audio_cfg: ['float32', cfg, [1]] };
      for (const k in dims) fixed[k] = ['float32', v[k], [1, S, 2, dims[k]]];
      const start = first ? C : C + K, y = v.x.slice(), z = noise(0), from = start * 2 * D;      // frames from `start` are generated
      for (let i = from; i < n; i++) y[i] = z[i] * (i % D < B ? body : hands);
      const free = y.subarray(from);
      for (let i = 0; i < steps; i++) {
        await check?.();
        const x0 = await this.net.run({ ...fixed, y: ['float32', y, [1, S, 2, D]], t: ['int32', Int32Array.of(this.schedule.t[i]), [1]] });
        this.schedule.ddim(i, x0.subarray(from), free, noise(i + 1).subarray(from));
      }
      if (!first) this.seam(y, (C + K) * 2 * D);
      const begin = first ? s - K : s, end = Math.min(s + F, T), { mean, std } = this.c, six = new Float64Array(6);
      for (let t = begin; t < end; t++) {
        people.forEach((q, p) => {
          const a = ((C + K + t - s) * 2 + p) * D;
          sk.upper.forEach((j, k) => {
            for (let c = 0; c < 6; c++) six[c] = y[a + k * 6 + c] * std[k * 6 + c] + mean[k * 6 + c];
            q.rot.set(sixq(six), (t * J + j) * 4);
          });
        });
      }
      onBlock?.({ block: b + 1, blocks, from: begin, to: end });
    }
  }

  /** Remove the step between the given past and the new frames: the body continues position and speed, the hands position. */
  seam(y, at) {
    const D = this.D, B = this.c.d_body, row = 2 * D, F = this.c.future;
    for (let d = 0; d < row; d++) {
      const p2 = y[at - 2 * row + d], p1 = y[at - row + d], x0 = y[at + d], x1 = y[at + row + d];
      if (d % D < B) {
        const v = p1 - p2, off = p1 + v - x0, rate = v - (x1 - x0);
        for (let i = 0; i < Math.min(SEAM, F); i++) { const [h0, h1] = hermite(i, SEAM); y[at + i * row + d] += off * h0 + rate * h1; }
      } else {
        const off = p1 + (x1 - x0) - x0;
        for (let i = 0; i < Math.min(SEAM, F); i++) { const u = i / SEAM; y[at + i * row + d] += off * (1 - u * u * (3 - 2 * u)); }
      }
    }
  }
}
