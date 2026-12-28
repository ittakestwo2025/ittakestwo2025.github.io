// Plain blocks under the sits of a motion, from the joints alone (the same rule as seat_blocks in tools/export_scenes.py).
import { samplePose, fkJoints } from './motion.js';

const PELVIS = 0.951, BUTTOCK = 0.108;               // standing pelvis height; mannequin: pelvis above the seat
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

/** low(p, frame): true where the plan asks for a crouch. Returns [[x, z, yaw, width, depth, height, t0, t1], ...]. */
export function seatBlocks(m, low = () => false) {
  const id = (n) => m.names.indexOf(n), [lh, rh, lk, rk] = ['left_hip', 'right_hip', 'left_knee', 'right_knee'].map(id), out = [];
  for (let p = 0; p < m.persons; p++) {
    const F = [];
    let pose = null;
    for (let f = 0; f < m.frames; f++) {
      pose = samplePose(m, p, f / m.fps, pose);
      const J = fkJoints(m, pose), y = J[1], k = (J[lk * 3 + 1] + J[rk * 3 + 1]) / 2 - y;
      F.push({ x: J[0], z: J[2], y, dx: J[lh * 3] - J[rh * 3], dz: J[lh * 3 + 2] - J[rh * 3 + 2], on: y < 0.8 * PELVIS && k > -0.32 && k < 0.05 });
    }
    const spots = [];
    for (let a = 0; a < F.length; a++) {
      if (!F[a].on) continue;
      let b = a, crouch = 0;
      while (b < F.length && F[b].on) crouch += low(p, b++) ? 1 : 0;
      if (b - a >= m.fps / 2 && crouch <= (b - a) / 2) {
        const q = (b - a) >> 2, core = F.slice(a + q, b - q), x = median(core.map((f) => f.x)), z = median(core.map((f) => f.z));
        const yaw = Math.atan2(-core.reduce((s, f) => s + f.dz, 0), core.reduce((s, f) => s + f.dx, 0)), last = spots.at(-1);
        if (last && Math.hypot(x - last.x, z - last.z) < 0.25) { last.core.push(...core); last.b = b; } else spots.push({ x, z, yaw, core, a, b });
      }
      a = b;
    }
    for (const s of spots) out.push([s.x - 0.055 * Math.sin(s.yaw), s.z - 0.055 * Math.cos(s.yaw), s.yaw, 0.5, 0.44, median(s.core.map((f) => f.y)) - BUTTOCK, s.a / m.fps - 1, s.b / m.fps + 1]);
  }
  return out;
}
