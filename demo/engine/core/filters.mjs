// One-dimensional filters with the conventions of scipy.ndimage, and helpers for runs of frames.
const clampIndex = (i, n) => (i < 0 ? 0 : i >= n ? n - 1 : i);

/** Gaussian filter, edges repeated, kernel cut at 4 sigma. x: array-like of n numbers. */
export function gaussian(x, sigma) {
  const n = x.length, r = Math.floor(4 * sigma + 0.5), w = new Float64Array(r + 1), out = new Float64Array(n);
  let s = 0;
  for (let i = 0; i <= r; i++) { w[i] = Math.exp((-0.5 * i * i) / (sigma * sigma)); s += i ? 2 * w[i] : w[i]; }
  for (let i = 0; i <= r; i++) w[i] /= s;
  for (let t = 0; t < n; t++) {
    let v = w[0] * x[t];
    for (let i = 1; i <= r; i++) v += w[i] * (x[clampIndex(t - i, n)] + x[clampIndex(t + i, n)]);
    out[t] = v;
  }
  return out;
}

/** Gaussian filter of each of the d columns of a row-major (n, d) array. */
export function gaussianColumns(x, d, sigma) {
  const n = x.length / d, out = new Float64Array(x.length), col = new Float64Array(n);
  for (let c = 0; c < d; c++) {
    for (let t = 0; t < n; t++) col[t] = x[t * d + c];
    const y = gaussian(col, sigma);
    for (let t = 0; t < n; t++) out[t * d + c] = y[t];
  }
  return out;
}

/** Running maximum over an odd window; outside: 'nearest' or a constant 0. */
export function maximum(x, size, outside = 'nearest') {
  const n = x.length, r = size >> 1, out = new Float64Array(n);
  for (let t = 0; t < n; t++) {
    let v = -Infinity;
    for (let i = Math.max(0, t - r); i <= Math.min(n - 1, t + r); i++) if (x[i] > v) v = x[i];
    if (outside !== 'nearest' && (t - r < 0 || t + r >= n) && v < 0) v = 0;
    out[t] = v;
  }
  return out;
}

export const minimum = (x, size) => maximum(Array.from(x, (v) => -v), size).map((v) => -v);

/** Running mean over an odd window; edges 'nearest' or 'reflect' (d c b a | a b c d | d c b a). */
export function uniformMean(x, size, mode = 'reflect') {
  const n = x.length, r = size >> 1, out = new Float64Array(n);
  const at = (i) => {
    if (mode === 'nearest') return x[clampIndex(i, n)];
    const m = 2 * n;
    i = ((i % m) + m) % m;
    return x[i < n ? i : m - 1 - i];
  };
  for (let t = 0; t < n; t++) {
    let s = 0;
    for (let i = t - r; i <= t + r; i++) s += at(i);
    out[t] = s / size;
  }
  return out;
}

/** [[start, end), ...] of the runs of true values. */
export function runs(mask) {
  const out = [];
  let s = -1;
  for (let i = 0; i <= mask.length; i++) {
    const on = i < mask.length && !!mask[i];
    if (on && s < 0) s = i;
    else if (!on && s >= 0) { out.push([s, i]); s = -1; }
  }
  return out;
}

/** 1 inside the runs, smoothstep to 0 over `ramp` frames at each edge of a run. */
export function rampWeight(mask, ramp) {
  const w = new Float64Array(mask.length);
  for (const [s, e] of runs(mask)) {
    for (let t = s; t < e; t++) {
      const d = Math.min(1, Math.min(t - s + 1, e - t) / Math.max(ramp, 1));
      w[t] = d * d * (3 - 2 * d);
    }
  }
  return w;
}

export function interp(x, xs, ys) {
  const n = xs.length;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  let i = 1;
  while (xs[i] < x) i++;
  return ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - xs[i - 1])) / (xs[i] - xs[i - 1]);
}
