// Motion in memory, its file format, and forward kinematics. No dependency on three.js, so the same code runs in the
// page, in a worker and in tools/check_fk.mjs.
//
// A motion is a plain object. Files are decoded to it, and engine/ returns the same thing:
//     fps       30
//     frames    N        persons  P = 2        joints  K        seconds  N / fps
//     names     K joint names (SMPL-X naming; jaw and eyes may be missing)
//     parents   K parent indices into names, -1 for the pelvis; parents come before their children
//     offsets   K x [x, y, z] rest offsets from the parent, metres (offsets[0] is not used)
//     root      Float32Array P*N*3    pelvis position in the world, metres, Y up, floor at y = 0;
//               index (p*N + frame)*3 + axis
//     quat      Int16Array P*N*K*4    rotation of each joint relative to its parent (the pelvis: to the world) as a unit
//               quaternion x, y, z, w times 32767; index ((p*N + frame)*K + joint)*4 + component
//
// File ("ITM1"): the four characters, uint32 LE header length, a JSON header {fps, frames, persons, joints, joint_names,
// parents, rest_offsets, ...} padded so that the arrays start at a multiple of 4, then root and quat, little-endian.

export function parseMotion(buffer) {
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
  if (magic !== 'ITM1') throw new Error('not a motion file');
  const hl = new DataView(buffer).getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, hl)));
  const { persons: P, frames: N, joints: K } = head, at = 8 + hl;
  return {
    fps: head.fps, frames: N, persons: P, joints: K, names: head.joint_names, parents: head.parents,
    offsets: head.rest_offsets, seconds: N / head.fps,
    root: new Float32Array(buffer, at, P * N * 3),
    quat: new Int16Array(buffer, at + P * N * 12, P * N * K * 4),
  };
}

/** Pose of person p at time t (s): out.root [3] and out.quat [K * 4] (xyzw, unit), blended between frames. */
export function samplePose(m, p, t, out) {
  out ??= { root: new Float64Array(3), quat: new Float64Array(m.joints * 4) };
  const x = Math.min(Math.max(t * m.fps, 0), m.frames - 1), f0 = Math.floor(x), f1 = Math.min(f0 + 1, m.frames - 1), w = x - f0;
  const r0 = (p * m.frames + f0) * 3, r1 = (p * m.frames + f1) * 3;
  for (let c = 0; c < 3; c++) out.root[c] = m.root[r0 + c] * (1 - w) + m.root[r1 + c] * w;
  const n = m.joints * 4, q0 = (p * m.frames + f0) * n, q1 = (p * m.frames + f1) * n;
  for (let i = 0; i < n; i += 4) {
    const a = m.quat, s = a[q0 + i] * a[q1 + i] + a[q0 + i + 1] * a[q1 + i + 1] + a[q0 + i + 2] * a[q1 + i + 2] + a[q0 + i + 3] * a[q1 + i + 3] < 0 ? -w : w;
    let l = 0;
    for (let c = 0; c < 4; c++) { const v = a[q0 + i + c] * (1 - w) + a[q1 + i + c] * s; out.quat[i + c] = v; l += v * v; }
    l = Math.sqrt(l) || 1;
    for (let c = 0; c < 4; c++) out.quat[i + c] /= l;
  }
  return out;
}

const rotate = (q, i, v) => {                       // v rotated by the quaternion at q[i..i+3]
  const x = q[i], y = q[i + 1], z = q[i + 2], w = q[i + 3];
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
};

/** Joint positions (K * 3, world, metres) of a sampled pose. */
export function fkJoints(m, pose) {
  const K = m.joints, G = new Float64Array(K * 4), out = new Float64Array(K * 3), q = pose.quat;
  for (let j = 0; j < K; j++) {
    const p = m.parents[j], a = j * 4;
    if (p < 0) { G.set(q.subarray(a, a + 4), a); out.set(pose.root, j * 3); continue; }
    const b = p * 4, [x1, y1, z1, w1] = [G[b], G[b + 1], G[b + 2], G[b + 3]], [x2, y2, z2, w2] = [q[a], q[a + 1], q[a + 2], q[a + 3]];
    G[a] = w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2;
    G[a + 1] = w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2;
    G[a + 2] = w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2;
    G[a + 3] = w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2;
    const o = rotate(G, b, m.offsets[j]);
    for (let c = 0; c < 3; c++) out[j * 3 + c] = out[p * 3 + c] + o[c];
  }
  return out;
}

/** Smoothed camera track of a motion: per frame the point between the two people and the half extent to keep in view. */
export function cameraTrack(m, sigma = 24) {
  const N = m.frames, raw = [new Float64Array(N), new Float64Array(N), new Float64Array(N)];
  let c2 = 0, s2 = 0, fx = 0, fz = 0;
  for (let f = 0; f < N; f++) {
    const a = f * 3, b = (N + f) * 3, dx = m.root[b] - m.root[a], dz = m.root[b + 2] - m.root[a + 2], d2 = dx * dx + dz * dz, th = 2 * Math.atan2(dx, dz);
    raw[0][f] = (m.root[a] + m.root[b]) / 2;
    raw[1][f] = (m.root[a + 2] + m.root[b + 2]) / 2;
    raw[2][f] = Math.sqrt(d2) / 2 + 0.55;
    c2 += d2 * Math.cos(th); s2 += d2 * Math.sin(th);
    for (let p = 0; p < 2; p++) { const q = (p * N + f) * m.joints * 4, v = rotate(m.quat, q, [0, 0, 1 / 32767 ** 2]); fx += v[0]; fz += v[2]; }
  }
  const k = Math.min(N - 1, Math.ceil(3 * sigma)), w = Array.from({ length: k + 1 }, (_, i) => Math.exp(-0.5 * (i / sigma) ** 2));
  const smooth = raw.map((x) => {
    const y = new Float32Array(N);
    for (let f = 0; f < N; f++) {
      let s = 0, n = 0;
      for (let i = -k; i <= k; i++) { const g = Math.min(N - 1, Math.max(0, f + i)), u = w[Math.abs(i)]; s += x[g] * u; n += u; }
      y[f] = s / n;
    }
    return y;
  });
  const along = Math.atan2(s2, c2) / 2;             // the line the two people stand on; look at it from the side
  let az = along + Math.PI / 2;
  if (Math.sin(az) * fx + Math.cos(az) * fz < 0) az += Math.PI;
  return { x: smooth[0], z: smooth[1], half: smooth[2], azimuth: az + 0.35 };
}
