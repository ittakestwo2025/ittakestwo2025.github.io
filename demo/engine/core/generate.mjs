// The whole generator: plan + speech -> motion of two people. Runs in the worker of the page and in Node (test/).
import { Skeleton, J } from './skeleton.mjs';
import { LegGenerator } from './legs.mjs';
import { lockFeet } from './footlock.mjs';
import { planStill, Upright } from './upright.mjs';
import { activity, legFeatures, speaking } from './conditions.mjs';
import { UpperGenerator } from './upper.mjs';

const HIDDEN = ['jaw', 'left_eye_smplhf', 'right_eye_smplhf'];      // not in the motion files of the page

export class Generator {
  /** nets: {lower, upper}, each with run(inputs) -> Promise<Float32Array>. */
  constructor(constants, nets) {
    this.c = constants; this.sk = new Skeleton(constants);
    this.legs = new LegGenerator(constants, this.sk, nets.lower);
    this.upright = new Upright(constants, this.sk);
    this.upper = new UpperGenerator(constants, this.sk, nets.upper);
    this.shown = constants.names.map((_, j) => j).filter((j) => !HIDDEN.includes(constants.names[j]));
  }

  /** plan: see README.md. speech: {audio: Float32Array(T*2*61), words: [[person, t0, t1], ...]}.
   *  onStage({stage: 'legs' | 'feet' | 'upper', done, total, people, from, to}); trace(name, people) is for tests. */
  async run(plan, speech, { seed = 0, options = {} } = {}, { onStage, check, trace } = {}) {
    const T = plan.T, people = await this.legs.run(plan, seed, { check, onBlock: (done, total) => onStage?.({ stage: 'legs', done, total }) });
    trace?.('net', people);
    const touching = new Uint8Array(T);
    for (let t = 0; t < T; t++) for (let i = 0; i < 8; i++) if (plan.contact[t * 8 + i]) touching[t] = 1;
    for (const p of [0, 1]) {
      await check?.();
      lockFeet(this.sk, people[p], this.c.lower.past);
      trace?.(`lock${p}`, people);
      this.upright.run(people[p], { posture: Uint8Array.from({ length: T }, (_, t) => plan.posture_hard[t * 2 + p]), still: planStill(plan, p), touching, key: `${seed}/sway/${p}` });
      onStage?.({ stage: 'feet', done: p + 1, total: 2 });
    }
    people.forEach((q, p) => {
      Object.assign(q, legFeatures(this.sk, q));
      q.speak = speaking(speech.words, p, T); q.act = activity(q.speak);
    });
    trace?.('legs', people);
    await this.upper.run(people, plan, speech.audio, { seed, ...options }, { check, onBlock: (b) => onStage?.({ stage: 'upper', done: b.block, total: b.blocks, people, ...b }) });
    return people;
  }

  /** Frames [from, to) in the layout of the page's motion.js: root [P][N][3], quat [P][N][K][4] xyzw x 32767. */
  motion(people, from = 0, to = people[0].root.length / 3) {
    const N = to - from, K = this.shown.length, root = new Float32Array(people.length * N * 3), quat = new Int16Array(people.length * N * K * 4), at = new Map(this.shown.map((j, k) => [j, k]));
    people.forEach((q, p) => {
      root.set(q.root.subarray(from * 3, to * 3), p * N * 3);
      for (let k = 0; k < K; k++) {
        let last = null, sign = 1;
        for (let t = 0; t < N; t++) {
          const a = ((from + t) * J + this.shown[k]) * 4, r = q.rot.subarray(a, a + 4), o = ((p * N + t) * K + k) * 4, n = 32767 / Math.hypot(...r);
          if (last && last[0] * r[0] + last[1] * r[1] + last[2] * r[2] + last[3] * r[3] < 0) sign = -sign;
          last = r;
          for (let c = 0; c < 4; c++) quat[o + c] = Math.round(sign * n * r[(c + 1) % 4]);
        }
      }
    });
    return {
      fps: this.c.fps, frames: N, persons: people.length, joints: K, names: this.shown.map((j) => this.c.names[j]),
      parents: this.shown.map((j) => at.get(this.c.parents[j]) ?? -1), offsets: this.shown.map((j) => this.c.offsets[j]), seconds: N / this.c.fps, root, quat,
    };
  }
}
