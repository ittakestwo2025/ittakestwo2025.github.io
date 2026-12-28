// Stage 1: legs, pelvis and foot contacts of both people along the plan, in blocks of 45 frames (1.5 s).
// Every block is steered back to the plan: its path is given relative to the pelvis generated so far.
import { add, qexp, qinv, qlog, qmul, qpos, scale, sixq, sub, writeSix } from './rotation.mjs';
import { J } from './skeleton.mjs';
import { Schedule } from './schedule.mjs';
import { normal } from './rng.mjs';

const ROWS = 11, D = ROWS * 6;                                      // 9 joints, pelvis position, foot contacts

/** The still start pose of one person: turned to the plan's facing, placed on the plan's first point. */
export function startPose(pose, plan, p) {
  const h = Array.from(plan.heading.subarray(p * 4, p * 4 + 4));
  const rot = pose.rot.map((q) => [...q]);
  rot[0] = qmul(qmul(h, qinv(pose.heading)), rot[0]);
  return { rot, root: [plan.root_xz[p * 2], pose.height, plan.root_xz[p * 2 + 1]], contact: pose.contact };
}

/** Cubic Hermite weights over n frames: an offset fades out, a rate fades out. */
export function hermite(i, n) {
  const s = i / n;
  return [2 * s ** 3 - 3 * s ** 2 + 1, (s ** 3 - 2 * s ** 2 + s) * n];
}

export class LegGenerator {
  constructor(constants, skeleton, net) {
    this.c = constants.lower; this.poses = constants.start_poses; this.sk = skeleton; this.net = net;
    this.schedule = new Schedule(this.c);
  }

  /** -> per person {rot (T*55*4), root (T*3)}; onBlock(done, total). */
  async run(plan, seed, { onBlock, check }) {
    const { past: P, future: F, root_mean: mean, root_std: std } = this.c, T = plan.T, W = P + F, lower = this.sk.lower, L = lower.length;
    const people = [0, 1].map((p) => {
      const s = startPose(this.poses[plan.seed_posture ? plan.seed_posture[p] : plan.posture_hard[p]], plan, p);
      const rot = new Float64Array(T * J * 4), root = new Float64Array(T * 3), contact = new Uint8Array(T * 2);
      const flat = s.rot.flat();
      for (let t = 0; t < T; t++) { rot.set(flat, t * J * 4); root.set(s.root, t * 3); contact[t * 2] = s.contact[0] > 0.5; contact[t * 2 + 1] = s.contact[1] > 0.5; }
      return { rot, root, contact };
    });
    const n = 2 * W * D, x = new Float32Array(n), given = new Float32Array(2 * P * D), past = new Float32Array(2 * P * D);
    const pose = new Float32Array(2 * F * 6), path = new Float32Array(2 * F * 2), posture = new Float32Array(2 * F * 3);
    const blocks = Math.ceil((T - P) / F), draws = this.schedule.t.length;
    for (let b = 0, s = P; s < T; b++, s += F) {
      const frame = (i) => Math.min(Math.max(s - P + i, 0), T - 1), origin = [];
      pose.fill(0); posture.fill(0); given.fill(0);
      people.forEach((q, p) => {
        const o = [q.root[(s - 1) * 3], q.root[(s - 1) * 3 + 2]];
        origin.push(o);
        for (let i = 0; i < P; i++) {
          const t = frame(i), a = (p * P + i) * D;
          lower.forEach((j, k) => writeSix(q.rot, (t * J + j) * 4, given, a + k * 6));
          for (let c = 0; c < 3; c++) given[a + L * 6 + c] = (q.root[t * 3 + c] - (c === 0 ? o[0] : c === 2 ? o[1] : 0) - mean[c]) / std[c];
          given[a + (L + 1) * 6] = q.contact[t * 2]; given[a + (L + 1) * 6 + 1] = q.contact[t * 2 + 1];
        }
        for (let i = 0; i < F; i++) {
          const t = frame(P + i), a = p * F + i, u = t * 2 + p;
          writeSix(plan.heading, u * 4, pose, a * 6);
          path[a * 2] = plan.root_xz[u * 2] - o[0]; path[a * 2 + 1] = plan.root_xz[u * 2 + 1] - o[1];
          posture[a * 3 + plan.posture_hard[u]] = 1;
        }
      });
      past.set(given);
      for (let i = 0; i < 2 * P; i++) past.fill(0, i * D + (L + 1) * 6, (i + 1) * D);
      const noise = (i) => {
        const z = new Float32Array(n);
        for (const p of [0, 1]) z.set(normal(`${seed}/lower/${p}/${b * draws + i}`, W * D), p * W * D);
        return z;
      };
      const pin = () => { for (const p of [0, 1]) x.set(given.subarray(p * P * D, (p + 1) * P * D), p * W * D); };
      x.set(noise(0)); pin();
      for (let i = 0; i < draws; i++) {
        await check?.();
        const x0 = await this.net.run({
          x: ['float32', x, [2, W, ROWS, 6]], t: ['int32', Int32Array.of(this.schedule.t[i]), [1]], past: ['float32', past, [2, P, ROWS, 6]],
          traj_pose: ['float32', pose, [2, F, 6]], traj_trans: ['float32', path, [2, F, 2]], posture: ['float32', posture, [2, F, 3]],
        });
        this.schedule.ddpm(i, x0, x, i + 1 < draws ? noise(i + 1) : null);
        pin();
      }
      people.forEach((q, p) => this.write(q, x.subarray(p * W * D, (p + 1) * W * D), origin[p], s, T));
      onBlock?.(b + 1, blocks);
    }
    return people;
  }

  /** Decode one person's block, remove the step at the seam, and keep the new frames. */
  write(q, x, origin, s, T) {
    const { past: P, future: F, root_mean: mean, root_std: std, seam_blend: n } = this.c, lower = this.sk.lower, L = lower.length;
    const six = (i, k) => sixq(x.subarray(i * D + k * 6, i * D + k * 6 + 6)), root = (i) => [0, 1, 2].map((c) => x[i * D + L * 6 + c] * std[c] + mean[c]);
    const step = (a, b) => qlog(qpos(qmul(a, qinv(b))));
    const count = Math.min(F, T - s);
    const fix = lower.map((_, k) => {
      const q1 = six(P - 1, k), v = step(q1, six(P - 2, k)), q0 = six(P, k);
      return { off: step(qmul(qexp(v), q1), q0), rate: sub(v, step(six(P + 1, k), q0)) };
    });
    const r1 = root(P - 1), rv = sub(r1, root(P - 2)), r0 = root(P), offR = sub(add(r1, rv), r0), rateR = sub(rv, sub(root(P + 1), r0));
    for (let i = 0; i < count; i++) {
      const [h0, h1] = i < n ? hermite(i, n) : [0, 0], t = s + i;
      lower.forEach((j, k) => {
        let r = six(P + i, k);
        if (i < n) r = qmul(qexp(add(scale(fix[k].off, h0), scale(fix[k].rate, h1))), r);
        q.rot.set(r, (t * J + j) * 4);
      });
      const r = add(root(P + i), add(scale(offR, h0), scale(rateR, h1)));
      q.root.set([r[0] + origin[0], r[1], r[2] + origin[1]], t * 3);
      const c = (P + i) * D + (L + 1) * 6;
      q.contact[t * 2] = x[c] > 0.5; q.contact[t * 2 + 1] = x[c + 1] > 0.5;
    }
  }
}
