// Foot locking over a whole clip: toes in contact stay where they are, the pelvis gives way a little, and the legs
// are solved again with two-bone inverse kinematics. Works in centimetres inside.
// Method: Daniel Holden, "Inverse Kinematics and Foot Locking", https://theorangeduck.com/page/inverse-kinematics-foot-locking
import { add, axisAngle, between, clamp, cross, dot, matq, mmul, mT, mvec, norm, scale, sub, unit } from './rotation.mjs';
import { J, matrix, vec } from './skeleton.mjs';
import { runs } from './filters.mjs';

const CFG = { speed: 2, height: 5, gap: 2, shortest: 3, soft: 0.05, hard: 0.9, iterations: 5000, reach: 0.98, softening: 0.5 };

/** Contact flags of one toe path (T*3, cm): slow and low, 3-frame majority, short gaps filled, short runs dropped. */
export function toeContacts(toe, ground) {
  const T = toe.length / 3, at = (t) => [toe[t * 3], toe[t * 3 + 1], toe[t * 3 + 2]], raw = new Uint8Array(T);
  for (let t = 0; t < T; t++) {
    const v = T < 2 ? 0 : t === 0 ? norm(sub(at(1), at(0))) : t === T - 1 ? norm(sub(at(T - 1), at(T - 2))) : norm(sub(at(t + 1), at(t - 1))) / 2;
    raw[t] = v < CFG.speed && toe[t * 3 + 1] - ground < CFG.height;
  }
  const c = raw.map((_, t) => (raw[Math.max(t - 1, 0)] + raw[t] + raw[Math.min(t + 1, T - 1)] >= 2 ? 1 : 0));
  for (const [a, b] of runs(c.map((v) => 1 - v))) if (a > 0 && b < T && b - a <= CFG.gap) c.fill(1, a, b);
  for (const [a, b] of runs(c)) if (b - a < CFG.shortest) c.fill(0, a, b);
  return c;
}

/** Toe targets and pelvis path of the constraint solve; the first `pin` frames do not move. */
function solve(toesIn, pelvisIn, contacts, pin) {
  const T = pelvisIn.length / 3, X = toesIn.map((x) => x.slice()), P = pelvisIn.slice(), { soft, hard } = CFG;
  const rest = toesIn.map((x) => Float64Array.from({ length: T }, (_, t) => Math.hypot(P[t * 3] - x[t * 3], P[t * 3 + 1] - x[t * 3 + 1], P[t * 3 + 2] - x[t * 3 + 2])));
  const both = contacts.map((c) => Uint8Array.from(c, (v, t) => (t > 0 && v && c[t - 1] ? 1 : 0)));
  const pull = (A, src, hold, first) => {
    for (let t = first; t < T; t += 2) {
      const i = t * 3;
      for (let c = i; c < i + 3; c++) {
        const a = A[c - 3], b = A[c];
        if (hold && hold[t]) { const m = 0.5 * (a + b); A[c - 3] = a + (m - a) * hard; A[c] = b + (m - b) * hard; }
        else { const d = src[c] - src[c - 3]; A[c - 3] = a + (b - d - a) * soft; A[c] = b + (a + d - b) * soft; }
      }
    }
  };
  for (let it = 0; it < CFG.iterations; it++) {
    for (const first of [2, 1]) {
      for (let k = 0; k < 2; k++) pull(X[k], toesIn[k], both[k], first);
      pull(P, pelvisIn, null, first);
    }
    for (let k = 0; k < 2; k++) {
      const x = X[k], r = rest[k];
      for (let t = 0; t < T; t++) {
        const i = t * 3, px = P[i], py = P[i + 1], pz = P[i + 2], dx = px - x[i], dy = py - x[i + 1], dz = pz - x[i + 2];
        const l = r[t] / Math.max(Math.sqrt(dx * dx + dy * dy + dz * dz), 1e-8);
        P[i] = px + (x[i] + dx * l - px) * soft; P[i + 1] = py + (x[i + 1] + dy * l - py) * soft; P[i + 2] = pz + (x[i + 2] + dz * l - pz) * soft;
        x[i] += (px - dx * l - x[i]) * soft; x[i + 1] += (py - dy * l - x[i + 1]) * soft; x[i + 2] += (pz - dz * l - x[i + 2]) * soft;
      }
    }
    P.set(pelvisIn.subarray(0, pin * 3));
    for (let k = 0; k < 2; k++) X[k].set(toesIn[k].subarray(0, pin * 3));
  }
  return { toes: X, pelvis: P };
}

/** clip {rot, root} is changed in place. */
export function lockFeet(sk, clip, pin) {
  const { rot } = clip, T = clip.root.length / 3, off = sk.offsets.map((o) => scale(o, 100)), cm = { ...sk, offsets: off };
  const fk = (root) => sk.fk.call(cm, rot, root, sk.legJoints);
  const root = clip.root.map((v) => v * 100);
  let { pos } = fk(root);
  const toes = sk.legs.map(([, , , toe]) => { const x = new Float64Array(T * 3); for (let t = 0; t < T; t++) x.set(vec(pos, t, toe), t * 3); return x; });
  let ground = Infinity;
  for (const x of toes) for (let t = 0; t < T; t++) ground = Math.min(ground, x[t * 3 + 1]);
  const goal = solve(toes, root, toes.map((x) => toeContacts(x, ground)), pin);
  const kin = fk(goal.pelvis);
  pos = kin.pos;
  sk.legs.forEach(([hip, knee, ankle, toe], k) => {
    const reach = norm(off[knee]) + norm(off[ankle]);
    for (let t = 0; t < T; t++) {
      const target = [goal.toes[k][t * 3], goal.toes[k][t * 3 + 1], goal.toes[k][t * 3 + 2]], toe0 = vec(pos, t, toe);
      if (norm(sub(target, toe0)) < 1e-4) continue;
      const a = vec(pos, t, hip), b = vec(pos, t, knee), c = vec(pos, t, ankle), Rp = matrix(kin.mat, t, 0), Rh = matrix(kin.mat, t, hip), Rk = matrix(kin.mat, t, knee), Ra = matrix(kin.mat, t, ankle);
      const longest = Math.max(CFG.reach * reach, norm(sub(c, a)));
      let heel = add(target, sub(c, toe0)), d = sub(heel, a), l = norm(d);
      if (l > longest - CFG.softening) {
        const sat = 1 - Math.exp(-Math.max(l - longest + CFG.softening, 0) / CFG.softening);
        heel = add(a, scale(d, (longest - CFG.softening + CFG.softening * sat) / l));
        l = norm(sub(heel, a));
      }
      const { r0, r1 } = bend(a, b, c, l, [Rp[0], Rp[3], Rp[6]]);
      const Rh2 = mmul(between(sub(c, a), sub(heel, a)), mmul(r0, Rh)), kneeLocal = mmul(mT(Rh), mmul(r1, Rk)), Rk2 = mmul(Rh2, kneeLocal);
      const c2 = add(add(a, mvec(Rh2, off[knee])), mvec(Rk2, off[ankle])), Ra2 = mmul(Rk2, mmul(mT(Rk), Ra));
      const Ra3 = mmul(between(mvec(Ra2, off[toe]), sub(target, c2)), Ra2), o = t * J * 4;
      rot.set(matq(mmul(mT(Rp), Rh2)), o + hip * 4);
      rot.set(matq(kneeLocal), o + knee * 4);
      rot.set(matq(mmul(mT(Rk2), Ra3)), o + ankle * 4);
    }
  });
  for (let i = 0; i < clip.root.length; i++) clip.root[i] = goal.pelvis[i] / 100;
}

/** World rotations of thigh (r0) and shank (r1) about the knee's hinge that make |hip - ankle| = l. side: the person's left. */
export function bend(a, b, c, l, side) {
  const ab = norm(sub(b, a)), cb = norm(sub(c, b)), hinge = cross(sub(c, b), sub(b, a)), acos = (x) => Math.acos(clamp(x, -1, 1));
  let axis;
  if (norm(hinge) > 1e-3 * ab * cb) axis = unit(hinge);
  else { const down = unit(sub(c, a)); axis = unit(cross(down, unit(cross(down, side)))); }
  const hip0 = acos(dot(unit(sub(c, a)), unit(sub(b, a)))), knee0 = acos(dot(unit(sub(a, b)), unit(sub(c, b))));
  const hip1 = acos((ab * ab + l * l - cb * cb) / (2 * ab * l)), knee1 = acos((ab * ab + cb * cb - l * l) / (2 * ab * cb));
  return { r0: axisAngle(axis, hip1 - hip0), r1: axisAngle(axis, knee1 - knee0) };
}
