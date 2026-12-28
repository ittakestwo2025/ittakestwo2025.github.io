// The 61 speech features of one person at 30 fps, the same numbers as data/audio_features.py: 32 components of Whisper's
// encoder, 27 mel bands in dB below the loudest of the clip, onset strength, onset; normalised with the training statistics.
import { melFilters, melPower } from './spectrum.mjs';

const RATE = 16000, FPS = 30, HOP = 160, WINDOW = 30 * RATE, PCS = 32, BANDS = 27;
export const DIM = 61;
const AMIN = 1e-10, dB = (x) => 10 * Math.log10(Math.max(AMIN, x));
const max = (a) => { let m = -Infinity; for (const v of a) if (v > m) m = v; return m; };
/** Loudest mel band of an ordinary speech track, voiced at -22 dBFS: the reference for a track in which nobody speaks. */
const SPEECH_PEAK = 58, SILENT = 10 ** (-45 / 20);

/** Rounds halves to even, as numpy does. */
function rint(x) { const f = Math.floor(x), d = x - f; return d > 0.5 || (d === 0.5 && f % 2) ? f + 1 : f; }

/** Rows of width d at `rate` per second -> n rows at 30 per second, linear between rows; the last row is held. */
function resample(x, d, rate, n) {
  const N = x.length / d, out = new Float64Array(n * d);
  for (let k = 0; k < n; k++) {
    const p = Math.min(k / FPS * rate, N - 1), i = Math.min(Math.floor(p), Math.max(N - 2, 0)), j = Math.min(i + 1, N - 1), w = p - i;
    for (let c = 0; c < d; c++) out[k * d + c] = x[i * d + c] * (1 - w) + x[j * d + c] * w;
  }
  return out;
}

let whisperFilters = null;
/** Whisper's input for one window of up to 30 s: Float32Array [80][3000]. */
export function whisperMel(y) {
  whisperFilters ??= melFilters(RATE, 400, 80);
  const pad = new Float32Array(WINDOW);
  pad.set(y.subarray(0, WINDOW));
  const p = melPower(pad, 400, HOP, whisperFilters, 3000, true), out = new Float32Array(80 * 3000);
  for (let i = 0; i < p.length; i++) p[i] = Math.log10(Math.max(AMIN, p[i]));
  const low = max(p) - 8;
  for (let t = 0; t < 3000; t++) for (let b = 0; b < 80; b++) out[b * 3000 + t] = (Math.max(p[t * 80 + b], low) + 4) / 4;
  return out;
}

/** 27 bands at 100 fps in dB below the loudest value of the clip, at most 80 dB down. */
function bands(y, silent) {
  const p = melPower(y, 1024, HOP, melFilters(RATE, 1024, BANDS), 1 + Math.floor(y.length / HOP), false);
  const ref = dB(silent ? SPEECH_PEAK : max(p)), out = p.map((v) => dB(v) - ref), low = silent ? -80 : max(out) - 80;
  return out.map((v) => Math.max(v, low));
}

/** librosa.onset.onset_strength at 100 fps. */
function onsetStrength(y) {
  const T = 1 + Math.floor(y.length / HOP), B = 128, S = melPower(y, 2048, HOP, melFilters(RATE, 2048, B), T, false).map(dB), low = max(S) - 80, out = new Float64Array(T);
  for (let i = 0; i < S.length; i++) S[i] = Math.max(S[i], low);
  for (let t = 1; t + 6 < T; t++) {                                       // 6 frames: half a window
    let e = 0;
    for (let b = 0; b < B; b++) e += Math.max(0, S[t * B + b] - S[(t - 1) * B + b]);
    out[t + 6] = e / B;
  }
  return out;
}

/** librosa.onset.onset_detect with its default settings at 100 fps: frames of the picked peaks. */
function onsets(strength) {
  const low = -max(strength.map((v) => -v)), top = max(strength) - low, x = strength.map((v) => (v - low) / (top || 1)), N = x.length, hits = [];
  if (!(top > 0)) return hits;
  const over = (f, a, b) => { let v = f === 'max' ? -Infinity : 0, n = 0; for (let i = Math.max(0, a); i < Math.min(b, N); i++, n++) v = f === 'max' ? Math.max(v, x[i]) : v + x[i]; return f === 'max' ? v : v / n; };
  for (let n = 0; n < N;) {
    if (x[n] === over('max', n - 3, n + 1) && x[n] >= over('mean', n - 10, n + 11) + 0.07) { hits.push(n); n += 4; } else n++;
  }
  return hits;
}

/** pcm: mono at 16 kHz. encode(mel) -> Float32Array [1500][32], the components of one 30 s window at 50 fps.
 *  frames: length of the result; the last frame is repeated or the rest cut. stats: {mean, std}. */
export async function speechFeatures(pcm, frames, encode, stats, check = async () => {}) {
  const n = Math.ceil(pcm.length / RATE * FPS), windows = [];
  for (let s = 0; s < pcm.length; s += WINDOW) {
    const y = pcm.subarray(s, s + WINDOW);
    await check();
    windows.push((await encode(whisperMel(y))).slice(0, Math.ceil(y.length / RATE * 50) * PCS));
  }
  const all = new Float32Array(windows.reduce((a, w) => a + w.length, 0));
  windows.reduce((o, w) => { all.set(w, o); return o + w.length; }, 0);
  await check();
  const silent = pcm.every((v) => Math.abs(v) < SILENT), strength = onsetStrength(pcm);
  const pcs = resample(all, PCS, 50, n), mel = resample(bands(pcm, silent), BANDS, 100, n), env = resample(strength, 1, 100, n), hit = new Uint8Array(n);
  if (!silent) for (const f of onsets(strength)) hit[Math.min(Math.max(rint(f * HOP / RATE * FPS), 0), n - 1)] = 1;
  const out = new Float32Array(frames * DIM);
  for (let t = 0; t < frames; t++) {
    const k = Math.min(t, n - 1), row = [...pcs.subarray(k * PCS, (k + 1) * PCS), ...mel.subarray(k * BANDS, (k + 1) * BANDS), env[k], hit[k]];
    for (let c = 0; c < DIM; c++) out[t * DIM + c] = (row[c] - stats.mean[c]) / stats.std[c];
  }
  return out;
}
