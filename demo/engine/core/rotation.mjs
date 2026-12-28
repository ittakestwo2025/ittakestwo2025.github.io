// Rotations: quaternions [w, x, y, z], 3x3 matrices as row-major arrays of 9, vectors as arrays of 3.
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const norm = (a) => Math.sqrt(dot(a, a));
export const unit = (a) => scale(a, 1 / Math.max(norm(a), 1e-12));
export const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

export const qmul = (a, b) => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
];
export const qinv = (q) => [q[0], -q[1], -q[2], -q[3]];
export const qpos = (q) => (q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q);

export function qrotate(q, v) {
  const t = scale(cross([q[1], q[2], q[3]], v), 2);
  return add(add(v, scale(t, q[0])), cross([q[1], q[2], q[3]], t));
}

/** Axis-angle of a quaternion with non-negative real part. */
export function qlog(q) {
  q = qpos(q);
  const n = Math.hypot(q[1], q[2], q[3]), a = 2 * Math.atan2(n, q[0]), s = a < 1e-6 ? 0.5 - (a * a) / 48 : Math.sin(a / 2) / a;
  return [q[1] / s, q[2] / s, q[3] / s];
}

export function qexp(v) {
  const a = norm(v), s = a < 1e-6 ? 0.5 - (a * a) / 48 : Math.sin(a / 2) / a;
  return [Math.cos(a / 2), v[0] * s, v[1] * s, v[2] * s];
}

export function qmat(q) {
  const [w, x, y, z] = q, s = 2 / (w * w + x * x + y * y + z * z);
  return [
    1 - s * (y * y + z * z), s * (x * y - z * w), s * (x * z + y * w),
    s * (x * y + z * w), 1 - s * (x * x + z * z), s * (y * z - x * w),
    s * (x * z - y * w), s * (y * z + x * w), 1 - s * (x * x + y * y),
  ];
}

export function matq(m) {
  const t = m[0] + m[4] + m[8];
  let q;
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    q = [s / 4, (m[7] - m[5]) / s, (m[2] - m[6]) / s, (m[3] - m[1]) / s];
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2;
    q = [(m[7] - m[5]) / s, s / 4, (m[1] + m[3]) / s, (m[2] + m[6]) / s];
  } else if (m[4] > m[8]) {
    const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2;
    q = [(m[2] - m[6]) / s, (m[1] + m[3]) / s, s / 4, (m[5] + m[7]) / s];
  } else {
    const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2;
    q = [(m[3] - m[1]) / s, (m[2] + m[6]) / s, (m[5] + m[7]) / s, s / 4];
  }
  const n = Math.hypot(...q);
  return qpos([q[0] / n, q[1] / n, q[2] / n, q[3] / n]);
}

export function mmul(a, b) {
  const o = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return o;
}
export const mT = (a) => [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
export const mvec = (a, v) => [a[0] * v[0] + a[1] * v[1] + a[2] * v[2], a[3] * v[0] + a[4] * v[1] + a[5] * v[2], a[6] * v[0] + a[7] * v[1] + a[8] * v[2]];

/** Rotation about a unit axis. */
export function axisAngle(u, ang) {
  const [x, y, z] = u, c = Math.cos(ang), s = Math.sin(ang), C = 1 - c;
  return [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C];
}

/** Shortest rotation that takes direction p to direction q. */
export function between(p, q) {
  p = unit(p); q = unit(q);
  const c = cross(p, q), s = norm(c);
  if (s > 1e-9) return axisAngle(scale(c, 1 / s), Math.atan2(s, dot(p, q)));
  if (dot(p, q) > 0) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  let a = cross(p, [1, 0, 0]);
  if (norm(a) < 1e-6) a = cross(p, [0, 1, 0]);
  return axisAngle(unit(a), Math.PI);
}

/** Six numbers (first two rows of the matrix) of the quaternion at q[i..i+3], written to out[o..o+5]. */
export function writeSix(q, i, out, o) {
  const m = qmat([q[i], q[i + 1], q[i + 2], q[i + 3]]);
  for (let c = 0; c < 6; c++) out[o + c] = m[c];
}

/** Quaternion of six numbers. */
export function sixq(s) {
  const x = scale([s[0], s[1], s[2]], 1 / Math.hypot(s[0], s[1], s[2])), z0 = cross(x, [s[3], s[4], s[5]]), z = scale(z0, 1 / norm(z0)), y = cross(z, x);
  return matq([...x, ...y, ...z]);
}
