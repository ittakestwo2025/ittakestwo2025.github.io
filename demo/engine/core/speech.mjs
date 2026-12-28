// Speech of a scene: 61 features per person and frame (float16) and the word times. File: "ITS1", uint32 LE header length,
// JSON header {fps, frames, persons: 2, dim: 61, words: [[person, t0, t1], ...]}, float16 [frames][person][dim].
function fromHalf(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023;
  return s * (e === 0 ? m * 2 ** -24 : e === 31 ? (m ? NaN : Infinity) : (1 + m / 1024) * 2 ** (e - 15));
}

export function parseSpeech(buffer) {
  if (String.fromCharCode(...new Uint8Array(buffer, 0, 4)) !== 'ITS1') throw new Error('not a speech file');
  const n = new DataView(buffer).getUint32(4, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, n)));
  return { ...head, features: new Uint16Array(buffer.slice(8 + n)) };
}

/** Features as float32 for exactly T frames: cut, or the last frame repeated. */
export function fitSpeech({ features, frames, dim = 61 }, T) {
  const row = 2 * dim, out = new Float32Array(T * row), plain = features instanceof Float32Array;
  if (features.length !== frames * row) throw new Error(`speech features: ${features.length} numbers, expected ${frames} x 2 x ${dim}`);
  for (let t = 0; t < T; t++) for (let i = 0, a = Math.min(t, frames - 1) * row; i < row; i++) out[t * row + i] = plain ? features[a + i] : fromHalf(features[a + i]);
  return out;
}
