// Seeded noise. Every draw is a function of a text such as "7/upper/12", so blocks can be computed in any order.
// tools/rng.py gives the same numbers in Python.
const mix = (h) => {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
};

function key(text) {
  let h = 2166136261;
  for (const c of new TextEncoder().encode(text)) h = Math.imul(h ^ c, 16777619);
  return mix(h >>> 0);
}

/** n numbers in (0, 1). */
export function uniform(text, n) {
  const k = key(text), k2 = Math.imul(k, 0x2545f491), out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let h = mix((Math.imul(i + 1, 0x9e3779b1) ^ k) >>> 0);
    h = mix((h + k2 + i) >>> 0);
    out[i] = (h + 0.5) / 4294967296;
  }
  return out;
}

/** n standard normal numbers. */
export function normal(text, n) {
  const u = uniform(text, 2 * ((n + 1) >> 1)), out = new Float32Array(n);
  for (let i = 0; i < n; i += 2) {
    const r = Math.sqrt(-2 * Math.log(u[i])), a = 2 * Math.PI * u[i + 1];
    out[i] = r * Math.cos(a);
    if (i + 1 < n) out[i + 1] = r * Math.sin(a);
  }
  return out;
}
