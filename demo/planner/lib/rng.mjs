// numpy.random.default_rng(seed) in JavaScript: SeedSequence -> PCG64 (XSL-RR 128/64) and the ziggurat samplers, so a
// compiled plan is the same as the one the Python compiler writes for the same seed.
import { NOR_K, NOR_W, NOR_F, EXP_K, EXP_W, EXP_F } from './ziggurat.mjs';

const M32 = 0xffffffffn, M64 = (1n << 64n) - 1n, M128 = (1n << 128n) - 1n;
const MULT = (2549297995355413924n << 64n) | 4865540595714422341n;
const NOR_R = 3.6541528853610087963519472518, NOR_INV_R = 0.27366123732975827203338247596;
const EXP_R = 7.6971174701310497140446280481;

/** SeedSequence(seed).generate_state(n, uint32) */
function seedState(seed, n) {
  let e = BigInt(seed);
  const entropy = [];
  do { entropy.push(Number(e & M32)); e >>= 32n; } while (e > 0n);
  const pool = new Uint32Array(4);
  let hc = 0x43b0d7e5;
  const hash = (v) => {
    v = (v ^ hc) >>> 0;
    hc = Math.imul(hc, 0x931e8875) >>> 0;
    v = Math.imul(v, hc) >>> 0;
    return (v ^ (v >>> 16)) >>> 0;
  };
  const mix = (x, y) => {
    const r = (Math.imul(0xca01f9dd, x) - Math.imul(0x4973f715, y)) >>> 0;
    return (r ^ (r >>> 16)) >>> 0;
  };
  for (let i = 0; i < 4; i++) pool[i] = hash(i < entropy.length ? entropy[i] : 0);
  for (let s = 0; s < 4; s++) for (let d = 0; d < 4; d++) if (s !== d) pool[d] = mix(pool[d], hash(pool[s]));
  for (let s = 4; s < entropy.length; s++) for (let d = 0; d < 4; d++) pool[d] = mix(pool[d], hash(entropy[s]));
  const out = [];
  hc = 0x8b51f9dd;
  for (let i = 0; i < n; i++) {
    let v = (pool[i % 4] ^ hc) >>> 0;
    hc = Math.imul(hc, 0x58f38ded) >>> 0;
    v = Math.imul(v, hc) >>> 0;
    out.push((v ^ (v >>> 16)) >>> 0);
  }
  return out;
}

export class Rng {
  constructor(seed = 0) {
    const w = seedState(seed, 8).map(BigInt);
    const u = [0, 1, 2, 3].map((i) => w[2 * i] | (w[2 * i + 1] << 32n));
    this.inc = ((((u[2] << 64n) | u[3]) << 1n) | 1n) & M128;
    this.state = (this.inc + ((u[0] << 64n) | u[1])) & M128;
    this.state = (this.state * MULT + this.inc) & M128;
    this.half = null;
  }

  u64() {
    this.state = (this.state * MULT + this.inc) & M128;
    const s = this.state, rot = s >> 122n, x = ((s >> 64n) ^ s) & M64;
    return rot ? ((x >> rot) | (x << (64n - rot))) & M64 : x;
  }

  u32() {
    if (this.half !== null) { const h = this.half; this.half = null; return h; }
    const v = this.u64();
    this.half = v >> 32n;
    return v & M32;
  }

  random() { return Number(this.u64() >> 11n) * 2 ** -53; }

  uniform(lo, hi) { return lo + (hi - lo) * this.random(); }

  /** integer in [0, n) */
  integers(n) {
    if (n <= 1) return 0;
    const N = BigInt(n), threshold = (0x100000000n - N) % N;
    let m = this.u32() * N;
    while ((m & M32) < threshold) m = this.u32() * N;
    return Number(m >> 32n);
  }

  normal() {
    for (;;) {
      const r = this.u64(), idx = Number(r & 0xffn), sign = (r >> 8n) & 1n;
      const rabs = Number((r >> 9n) & 0xfffffffffffffn);
      let x = rabs * NOR_W[idx];
      if (sign) x = -x;
      if (rabs < NOR_K[idx]) return x;
      if (idx === 0) {
        for (;;) {
          const xx = -NOR_INV_R * Math.log1p(-this.random()), yy = -Math.log1p(-this.random());
          if (yy + yy > xx * xx) return (r >> 17n) & 1n ? -(NOR_R + xx) : NOR_R + xx;
        }
      } else if ((NOR_F[idx - 1] - NOR_F[idx]) * this.random() + NOR_F[idx] < Math.exp(-0.5 * x * x)) return x;
    }
  }

  lognormal(mean, sigma) { return Math.exp(mean + sigma * this.normal()); }

  exponential(scale) {
    for (;;) {
      let r = this.u64() >> 3n;
      const idx = Number(r & 0xffn);
      const v = Number(r >> 8n), x = v * EXP_W[idx];
      if (v < EXP_K[idx]) return scale * x;
      if (idx === 0) return scale * (EXP_R - Math.log1p(-this.random()));
      if ((EXP_F[idx - 1] - EXP_F[idx]) * this.random() + EXP_F[idx] < Math.exp(-x)) return scale * x;
    }
  }
}
