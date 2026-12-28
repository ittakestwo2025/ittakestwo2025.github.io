// Scene helpers: start layouts, audio cues, and the map <-> world frames.
import { clip, mod, round } from './num.mjs';
import { Rng } from './rng.mjs';

export const FPS = 30;
const POSTURE_ID = { stand: 0, sit: 1, low: 2 };
const postureId = (p) => (typeof p === 'string' ? POSTURE_ID[p] ?? 0 : Number(p));

// map frame: positions of A and B at unit distance, headings of A and B
const LAYOUTS = {
  face_to_face: [[0, -0.5], [0, 0.5], 0, 180],
  side_by_side: [[-0.5, 0], [0.5, 0], 0, 0],
  a_behind_b: [[0, -0.5], [0, 0.5], 0, 0],
  b_behind_a: [[0, 0.5], [0, -0.5], 0, 0],
  apart_unaware: [[-0.5, 0], [0.5, 0], -60, 120],
};

let pool = null;
/** Loads data/start_pool.json (recorded opening layouts); needed only for scenes whose start is a `layout`. */
export async function loadStartPool(url = new URL('../data/start_pool.json', import.meta.url)) {
  if (!pool) {
    if (url instanceof URL && url.protocol === 'file:') {
      pool = JSON.parse(await (await import('node:fs/promises')).readFile(url, 'utf8'));
    } else {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`start pool: HTTP ${r.status}`);
      pool = await r.json();
    }
  }
  return pool;
}

/** A start from the recorded layouts that match relation, postures and distance (m, 'close' / 'talk' / 'far', or none). */
export function sampleLayout({ relation, posture = ['stand', 'stand'], distance = null, seed = 0 }) {
  if (!pool) throw new Error('call `await loadStartPool()` before using a layout start');
  const rel = pool.relations.indexOf(relation), [a, b] = posture.map(postureId);
  const inRel = pool.rows.filter((r) => r[0] === rel);
  let m = inRel.filter((r) => r[1] === a && r[2] === b);
  if (!m.length) m = inRel.filter((r) => Math.min(r[1], r[2]) === Math.min(a, b) && Math.max(r[1], r[2]) === Math.max(a, b));
  if (!m.length) m = inRel.length ? inRel : pool.rows;
  if (typeof distance === 'string') {
    const near = m.filter((r) => pool.classes[r[3]] === distance);
    if (near.length) m = near;
  } else if (distance !== null) {
    m = [...m].sort((p, q) => Math.abs(p[4] - distance) - Math.abs(q[4] - distance))
      .slice(0, Math.max(3, Math.floor(m.length / 10)));
  }
  const e = m[new Rng(seed).integers(m.length)];
  return { pos: [[0, 0], [e[5], e[6]]], heading: [0, e[7]], posture: [e[1], e[2]] };
}

/** The start state in the map frame: {pos: [[X, Y], [X, Y]], heading: [deg, deg], posture: [0 | 1 | 2, ...]}. */
export function startState(scene) {
  const st = scene.start;
  if (!st) throw new Error('scene.start is missing');
  if (st.pos && st.heading) {
    return { pos: st.pos.map((p) => p.map(Number)), heading: st.heading.map(Number), posture: st.posture.map(postureId) };
  }
  if (st.layout) return sampleLayout(st.layout);
  if (st.root_xz) {
    return { pos: st.root_xz.map(([x, z]) => [x, -z]), heading: st.heading_deg.map((y) => mod(180 - y + 180, 360) - 180),
      posture: st.posture.map(postureId) };
  }
  const [pa, pb, ha, hb] = LAYOUTS[st.relation ?? 'face_to_face'] ?? LAYOUTS.face_to_face;
  const d = clip(Number(st.distance_m ?? 1.5), 0.5, 6);
  return { pos: [pa.map((v) => v * d), pb.map((v) => v * d)], heading: [ha, hb],
    posture: (st.posture ?? ['stand', 'stand']).map(postureId) };
}

/** Lines with their timing cues filled in: speaking rate (words / s) and the silence before each line (s). */
export function timedLines(scene) {
  let end = 0;
  return (scene.dialogue ?? []).map((u) => {
    const words = u.text.split(/\s+/).filter(Boolean).length;
    const line = { ...u, loudness: u.loudness ?? '', rate: u.rate ?? round(words / Math.max(u.t1 - u.t0, 0.3), 1),
      pause_before_s: u.pause_before_s ?? round(Math.max(0, u.t0 - end), 1) };
    end = Math.max(end, u.t1);
    return line;
  });
}

/** 'loud' / 'soft' / '' per line, against the same speaker's median line.  tracks: one Float32Array per person. */
export function audioLoudness(scene, tracks, sampleRate) {
  const db = scene.dialogue.map((u) => {
    const y = tracks[u.who].subarray(Math.floor(u.t0 * sampleRate), Math.floor(u.t1 * sampleRate));
    if (!y.length) return NaN;
    let e = 0;
    for (const v of y) e += v * v;
    return 10 * Math.log10(e / y.length + 1e-10);
  });
  const med = [0, 1].map((p) => {
    const s = db.filter((d, i) => scene.dialogue[i].who === p && !Number.isNaN(d)).sort((a, b) => a - b);
    return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN;
  });
  return scene.dialogue.map((u, i) => (db[i] - med[u.who] > 4 ? 'loud' : db[i] - med[u.who] < -4 ? 'soft' : ''));
}
