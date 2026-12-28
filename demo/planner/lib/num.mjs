// The few NumPy / SciPy / Python routines the compiler relies on.  2-D points are stored flat: [x0, y0, x1, y1, ...].

/** Python round(x, n): nearest decimal, exact ties to even. */
export function round(x, n = 0) {
  if (!Number.isFinite(x)) return x;
  const s = Math.abs(x).toFixed(80), dot = s.indexOf('.');
  const tail = s.slice(dot + 1 + n);
  let r = Number(Math.abs(x).toFixed(n));
  if (/^50*$/.test(tail)) {                                       // exact tie: take the even last digit
    const kept = (s.slice(0, dot) + s.slice(dot + 1, dot + 1 + n)).replace(/^0+(?=\d)/, '');
    const down = Number(s.slice(0, dot) + '.' + s.slice(dot + 1, dot + 1 + n));
    r = Number(kept.at(-1)) % 2 === 0 ? down : Number((down + 10 ** -n).toFixed(n));
  }
  return x < 0 || Object.is(x, -0) ? -r : r;
}

/** Python f'{x:.nf}' */
export function fixed(x, n) {
  const r = round(x, n);
  return (Object.is(r, -0) ? '-' : '') + r.toFixed(n);
}

/** Python str(float) for the magnitudes used here: 4 -> '4.0'. */
export const pyFloat = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));

export const mod = (a, m) => { const r = a % m; return r !== 0 && r < 0 !== m < 0 ? r + m : r; };
export const clip = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

/** NumPy's pairwise summation */
export function sum(a, start = 0, n = a.length) {
  if (n < 8) { let s = 0; for (let i = 0; i < n; i++) s += a[start + i]; return s; }
  if (n <= 128) {
    const r = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => a[start + i]);
    let i = 8;
    for (; i < n - (n % 8); i += 8) for (let j = 0; j < 8; j++) r[j] += a[start + i + j];
    let s = r[0] + r[1] + (r[2] + r[3]) + (r[4] + r[5] + (r[6] + r[7]));
    for (; i < n; i++) s += a[start + i];
    return s;
  }
  let h = n >> 1;
  h -= h % 8;
  return sum(a, start, h) + sum(a, start + h, n - h);
}

export function std(a, add = sum) {
  const n = a.length, m = add(a) / n;
  return Math.sqrt(add(Float64Array.from(a, (x) => (x - m) * (x - m))) / n);
}
/** plain running sum: how NumPy reduces along the first axis of a 2-D array */
export const runningSum = (a) => { let s = 0; for (const x of a) s += x; return s; };

export function median(a) {
  const s = Float64Array.from(a).sort(), n = s.length;
  return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

const FOLD = {
  reflect: (i, n) => { const j = mod(i, 2 * n); return j < n ? j : 2 * n - 1 - j; },
  nearest: (i, n) => clip(i, 0, n - 1),
  wrap: (i, n) => mod(i, n),
};

/** scipy.ndimage.gaussian_filter1d (truncate 4) of a 1-D array */
export function gaussian1d(a, sigma, mode = 'reflect') {
  const n = a.length, r = Math.floor(4 * sigma + 0.5), fold = FOLD[mode];
  const w = new Float64Array(2 * r + 1);
  for (let i = -r; i <= r; i++) w[i + r] = Math.exp((-0.5 / (sigma * sigma)) * i * i);
  const total = sum(w);
  for (let i = 0; i < w.length; i++) w[i] /= total;
  const line = new Float64Array(n + 2 * r);
  for (let i = 0; i < line.length; i++) line[i] = i >= r && i < n + r ? a[i - r] : a[fold(i - r, n)];
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = line[i + r] * w[r];
    for (let j = 0; j < r; j++) s += (line[i + j] + line[i + 2 * r - j]) * w[j];
    out[i] = s;
  }
  return out;
}

/** gaussian1d of each coordinate of a flat (n, 2) array */
export function gaussian2(a, sigma, mode) {
  const x = gaussian1d(a.filter((_, i) => i % 2 === 0), sigma, mode);
  const y = gaussian1d(a.filter((_, i) => i % 2 === 1), sigma, mode);
  const out = new Float64Array(a.length);
  for (let i = 0; i < x.length; i++) { out[2 * i] = x[i]; out[2 * i + 1] = y[i]; }
  return out;
}

/** scipy.ndimage.maximum_filter1d (odd size, reflect) */
export function maximum1d(a, size) {
  const n = a.length, h = size >> 1, out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let m = -Infinity;
    for (let j = i - h; j <= i + h; j++) m = Math.max(m, a[FOLD.reflect(j, n)]);
    out[i] = m;
  }
  return out;
}

/** speed-like derivative of a flat (n, 2) array: np.gradient(a, axis=0) * k */
export function gradient2(a, k) {
  const n = a.length / 2, out = new Float64Array(a.length);
  if (n < 2) return out;
  for (let c = 0; c < 2; c++) {
    out[c] = (a[2 + c] - a[c]) * k;
    out[2 * (n - 1) + c] = (a[2 * (n - 1) + c] - a[2 * (n - 2) + c]) * k;
    for (let i = 1; i < n - 1; i++) out[2 * i + c] = ((a[2 * i + 2 + c] - a[2 * i - 2 + c]) / 2) * k;
  }
  return out;
}

export const norm = (x, y) => Math.sqrt(x * x + y * y);
