// The motion generator in the browser. See README.md.
//
//   const engine = await createEngine({ onProgress: ({ phase, loaded, total }) => ... });
//   const motion = await engine.generate({ plan, scene: { speech: await loadSpeech(url) }, seed: 0, signal }, (e) => ...);
//
// `motion` has the layout of js/motion.js (parseMotion). Everything runs in a worker of the visitor's own machine.
import { parseSpeech } from './core/speech.mjs';

export { parseSpeech };

export async function loadSpeech(url, init) {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return parseSpeech(await r.arrayBuffer());
}

/** One sentence for the page, next to a generated result. */
export const NOTICE = 'Generated in your browser by the two networks of the paper, without the contact optimization: most planned touches do not connect, and hands may pass through a body.';

function checkPlan(p) {
  const T = p?.T, need = { root_xz: T * 4, heading: T * 8, posture_hard: T * 2, contact: T * 8 };
  if (p?.fps !== 30 || !(T >= 60)) throw new TypeError('the plan needs fps 30 and at least 60 frames');
  for (const k in need) if (p[k]?.length !== need[k]) throw new TypeError(`plan.${k}: ${p[k]?.length} numbers, expected ${need[k]}`);
  const out = { fps: 30, T, root_xz: Float32Array.from(p.root_xz), heading: Float32Array.from(p.heading), posture_hard: Int8Array.from(p.posture_hard), contact: Uint8Array.from(p.contact) };
  for (const k of ['root_xz', 'heading']) if (!out[k].every(Number.isFinite)) throw new TypeError(`plan.${k} has numbers that are not finite`);
  if (!out.posture_hard.every((v) => v >= 0 && v <= 2)) throw new TypeError('plan.posture_hard: 0 stand, 1 sit, 2 low');
  out.seed_posture = Array.from(p.seed_posture ?? out.posture_hard.subarray(0, 2), Number);
  return out;
}

/** backend: 'webgpu', 'wasm' or nothing (WebGPU when there is one). precision: 'fp32', or
 *  'fp16' for half-precision arithmetic on WebGPU (less GPU memory, errors of about a centimetre; the download is the same). */
export async function createEngine({ onProgress, backend, precision, signal } = {}) {   // signal: stops the download
  signal?.throwIfAborted();
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' }), jobs = new Map();
  let next = 1;
  const info = await new Promise((resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });   // then the worker is terminated below
    worker.onerror = (e) => reject(new Error(e.message || 'the worker could not start'));
    worker.onmessage = ({ data: m }) => {
      if (m.type === 'progress') onProgress?.(m);
      else if (m.type === 'ready') resolve(m.info);
      else if (m.type === 'error' && m.id === undefined) reject(new Error(m.message));
      else jobs.get(m.id)?.(m);
    };
    worker.postMessage({ type: 'load', backend, precision });
  }).catch((e) => { worker.terminate(); throw e; });
  worker.onerror = (e) => { for (const [id, f] of jobs) f({ type: 'error', id, name: 'Error', message: e.message || 'the worker stopped' }); };

  return {
    info: { ...info, contactOptimization: false, notice: NOTICE },

    /** scene.speech: {features (float16 bits in a Uint16Array, or a Float32Array), frames, words}, see loadSpeech.
     *  onBlock(e): {stage: 'legs' | 'feet' | 'upper', done, total}; in stage 'upper' also `motion`, the whole take, whose
     *  first `e.to` frames are ready to play. options: {speech, body, hands}, see README.md. */
    generate({ plan, scene, seed = 0, options = {}, signal }, onBlock) {
      return new Promise((resolve, reject) => {
        const speech = scene?.speech;
        const good = checkPlan(plan);
        if (!speech?.features || !Array.isArray(speech.words)) throw new TypeError('scene.speech needs features, frames and words');
        signal?.throwIfAborted();
        const id = next++;
        let motion = null;
        const cancel = () => worker.postMessage({ type: 'cancel', id });
        const end = (f, x) => { jobs.delete(id); signal?.removeEventListener('abort', cancel); f(x); };
        jobs.set(id, (m) => {
          if (m.type === 'error') return end(reject, m.name === 'AbortError' ? signal?.reason ?? new DOMException(m.message, 'AbortError') : new Error(m.message));
          if (m.type === 'done') return end(resolve, Object.assign(m.motion, { stats: m.stats }));
          if (m.part) {
            const p = m.part, T = good.T, K = p.joints;
            motion ??= { ...p, frames: T, seconds: T / p.fps, root: new Float32Array(2 * T * 3), quat: new Int16Array(2 * T * K * 4) };
            for (const k of [0, 1]) {
              motion.root.set(p.root.subarray(k * p.frames * 3, (k + 1) * p.frames * 3), (k * T + m.from) * 3);
              motion.quat.set(p.quat.subarray(k * p.frames * K * 4, (k + 1) * p.frames * K * 4), (k * T + m.from) * K * 4);
            }
          }
          onBlock?.({ stage: m.stage, done: m.done, total: m.total, ...(m.part && { from: m.from, to: m.to, motion }) });
        });
        signal?.addEventListener('abort', cancel, { once: true });
        worker.postMessage({ type: 'generate', id, plan: good, speech: { features: speech.features, frames: speech.frames, dim: speech.dim ?? 61, words: speech.words }, seed, options });
      });
    },

    dispose() { worker.terminate(); for (const [id, f] of jobs) f({ type: 'error', id, name: 'AbortError', message: 'the engine was closed' }); },
  };
}
