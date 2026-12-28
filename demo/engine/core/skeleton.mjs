// Forward kinematics of the 55-joint skeleton. A clip is rot Float64Array(T * 55 * 4) (local, wxyz) and
// root Float64Array(T * 3) (pelvis, metres, Y up).
import { qmat, mmul } from './rotation.mjs';

export const J = 55;

export class Skeleton {
  constructor(c) {
    this.names = c.names; this.parents = c.parents; this.offsets = c.offsets;
    this.lower = c.lower_joints; this.body = c.upper_body; this.fingers = c.fingers;
    this.upper = [...this.body, ...this.fingers];
    this.ix = Object.fromEntries(c.names.map((n, i) => [n, i]));
    this.legs = ['left', 'right'].map((s) => ['hip', 'knee', 'ankle', 'foot'].map((n) => this.ix[`${s}_${n}`]));
    this.feet = [this.legs[0][2], this.legs[1][2], this.legs[0][3], this.legs[1][3]];
    this.legJoints = this.closure(this.legs.flat());
  }

  /** The joints and all their ancestors, in tree order. */
  closure(joints) {
    const on = new Set();
    for (let j of joints) for (; j >= 0; j = this.parents[j]) on.add(j);
    return [...on].sort((a, b) => a - b);
  }

  /** Positions (T,55,3) and global matrices (T,55,9) of the given joints (all by default). */
  fk(rot, root, joints = null) {
    const T = root.length / 3, pos = new Float64Array(T * J * 3), mat = new Float64Array(T * J * 9), list = joints ?? [...Array(J).keys()];
    for (let t = 0; t < T; t++) {
      for (const j of list) {
        const a = (t * J + j) * 4, m = qmat([rot[a], rot[a + 1], rot[a + 2], rot[a + 3]]), p = this.parents[j], o = t * J + j;
        if (p < 0) { mat.set(m, o * 9); pos.set(root.subarray(t * 3, t * 3 + 3), o * 3); continue; }
        const g = mat.subarray((t * J + p) * 9, (t * J + p) * 9 + 9), d = this.offsets[j], b = (t * J + p) * 3;
        mat.set(mmul(g, m), o * 9);
        for (let c = 0; c < 3; c++) pos[o * 3 + c] = pos[b + c] + g[c * 3] * d[0] + g[c * 3 + 1] * d[1] + g[c * 3 + 2] * d[2];
      }
    }
    return { pos, mat };
  }

  /** Unit facing [x, z] per frame, from the hips. */
  hipForward(pos) {
    const T = pos.length / (J * 3), out = new Float64Array(T * 2), [L, R] = [this.legs[0][0], this.legs[1][0]];
    for (let t = 0; t < T; t++) {
      const a = (t * J + L) * 3, b = (t * J + R) * 3, dx = pos[a] - pos[b], dz = pos[a + 2] - pos[b + 2], n = Math.hypot(dx, dz) + 1e-9;
      out[t * 2] = -dz / n; out[t * 2 + 1] = dx / n;
    }
    return out;
  }
}

export const vec = (a, t, j) => { const i = (t * J + j) * 3; return [a[i], a[i + 1], a[i + 2]]; };
export const matrix = (a, t, j) => { const i = (t * J + j) * 9; return Array.from(a.subarray(i, i + 9)); };
