// Short-time spectra and mel filters, as in librosa and Whisper.

/** Complex FFT of any length made of small factors (400 = 2^4 5^2, 1024, 2048). */
export class FFT {
  constructor(n) {
    this.n = n; this.cos = new Float64Array(n); this.sin = new Float64Array(n); this.factors = [];
    for (let i = 0; i < n; i++) { this.cos[i] = Math.cos(2 * Math.PI * i / n); this.sin[i] = -Math.sin(2 * Math.PI * i / n); }
    for (let m = n, f = 4; m > 1;) { while (m % f) f = f === 4 ? 2 : f === 2 ? 3 : f + 2; this.factors.push(f); m /= f; }
    this.tr = new Float64Array(8 * Math.max(...this.factors)); this.ti = new Float64Array(this.tr.length);
  }

  run(re, im, outRe, outIm) { this.step(re, im, 0, 1, outRe, outIm, 0, this.n, 0); }

  step(re, im, at, stride, R, I, o, n, level) {
    if (n === 1) { R[o] = re[at]; I[o] = im[at]; return; }
    const f = this.factors[level], m = n / f, N = this.n, { cos, sin, tr, ti } = this, unit = N / n, turn = N / f;
    for (let k = 0; k < f; k++) this.step(re, im, at + k * stride, stride * f, R, I, o + k * m, m, level + 1);
    for (let j = 0; j < m; j++) {
      for (let k = 0; k < f; k++) {
        const w = j * k * unit, a = R[o + k * m + j], b = I[o + k * m + j];
        tr[k] = a * cos[w] - b * sin[w]; ti[k] = a * sin[w] + b * cos[w];
      }
      if (f === 2) {
        R[o + j] = tr[0] + tr[1]; I[o + j] = ti[0] + ti[1]; R[o + m + j] = tr[0] - tr[1]; I[o + m + j] = ti[0] - ti[1];
      } else if (f === 4) {
        const ar = tr[0] + tr[2], ai = ti[0] + ti[2], br = tr[0] - tr[2], bi = ti[0] - ti[2], cr = tr[1] + tr[3], ci = ti[1] + ti[3], dr = tr[1] - tr[3], di = ti[1] - ti[3];
        R[o + j] = ar + cr; I[o + j] = ai + ci; R[o + m + j] = br + di; I[o + m + j] = bi - dr;
        R[o + 2 * m + j] = ar - cr; I[o + 2 * m + j] = ai - ci; R[o + 3 * m + j] = br - di; I[o + 3 * m + j] = bi + dr;
      } else {
        for (let q = 0; q < f; q++) {
          let a = 0, b = 0;
          for (let k = 0; k < f; k++) { const w = (q * k % f) * turn; a += tr[k] * cos[w] - ti[k] * sin[w]; b += tr[k] * sin[w] + ti[k] * cos[w]; }
          R[o + q * m + j] = a; I[o + q * m + j] = b;
        }
      }
    }
  }
}

const toMel = (f) => (f >= 1000 ? 15 + Math.log(f / 1000) / (Math.log(6.4) / 27) : f / (200 / 3));
const toHz = (m) => (m >= 15 ? 1000 * Math.exp(Math.log(6.4) / 27 * (m - 15)) : 200 / 3 * m);

/** Slaney mel filters with area normalisation (librosa.filters.mel), as [first bin, weights] per band. */
export function melFilters(rate, nfft, bands, top = rate / 2) {
  const edges = Array.from({ length: bands + 2 }, (_, i) => toHz(toMel(top) * i / (bands + 1)));
  return Array.from({ length: bands }, (_, b) => {
    const [lo, mid, hi] = edges.slice(b, b + 3), w = [];
    let first = -1;
    for (let k = 0; k <= nfft / 2; k++) {
      const f = k * rate / nfft, v = Math.max(0, Math.min((f - lo) / (mid - lo), (hi - f) / (hi - mid))) * 2 / (hi - lo);
      if (v > 0) { if (first < 0) first = k; w[k - first] = v; }
    }
    return [Math.max(first, 0), Float64Array.from(w)];
  });
}

/** Mel power of centred frames, Float64Array[frames][bands]. reflect: mirror the ends (Whisper), else zeros (librosa). */
export function melPower(y, nfft, hop, filters, frames, reflect) {
  const L = y.length, half = nfft / 2, F = filters.length, fft = new FFT(nfft), out = new Float64Array(frames * F), power = [0, 1].map(() => new Float64Array(half + 1));
  const [re, im, R, I] = Array.from({ length: 4 }, () => new Float64Array(nfft)), hann = Float64Array.from({ length: nfft }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / nfft));
  const sample = (i) => (i >= 0 && i < L ? y[i] : reflect ? y[i < 0 ? -i : 2 * (L - 1) - i] : 0);
  for (let t = 0; t < frames; t += 2) {                                  // two real frames in one complex transform
    for (let i = 0; i < nfft; i++) { const a = t * hop - half + i; re[i] = sample(a) * hann[i]; im[i] = t + 1 < frames ? sample(a + hop) * hann[i] : 0; }
    fft.run(re, im, R, I);
    for (let k = 0; k <= half; k++) {
      const q = (nfft - k) % nfft, a = (R[k] + R[q]) / 2, b = (I[k] - I[q]) / 2, c = (I[k] + I[q]) / 2, d = (R[q] - R[k]) / 2;
      power[0][k] = a * a + b * b; power[1][k] = c * c + d * d;
    }
    for (let s = 0; s < 2 && t + s < frames; s++) for (let b = 0; b < F; b++) {
      const [first, w] = filters[b];
      let e = 0;
      for (let k = 0; k < w.length; k++) e += w[k] * power[s][first + k];
      out[(t + s) * F + b] = e;
    }
  }
  return out;
}
