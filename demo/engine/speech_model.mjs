// Speech features of a visitor's own dialogue, in the browser. See README.md.
//
//   const s = await createSpeechModel({ onProgress, signal });        // fetches the files, only on this call
//   const x = await s.features(pcm, frames);                          // Float32Array frames * 61, for one person
//
// pcm: Float32Array, mono, 16 kHz, the whole dialogue with silence where this person does not speak.

/** backend: 'webgpu', 'wasm' or nothing (WebGPU when there is one). signal: stops the download. */
export async function createSpeechModel({ onProgress, signal, backend } = {}) {
  signal?.throwIfAborted();
  const worker = new Worker(new URL('./speech_worker.mjs', import.meta.url), { type: 'module' }), jobs = new Map();
  let next = 1, closed = false;
  const info = await new Promise((resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });   // then the worker is terminated below
    worker.onerror = (e) => reject(new Error(e.message || 'the worker could not start'));
    worker.onmessage = ({ data: m }) => {
      if (m.type === 'progress') onProgress?.(m);
      else if (m.type === 'ready') resolve(m.info);
      else if (m.type === 'error' && m.id === undefined) reject(new Error(m.message));
      else jobs.get(m.id)?.(m);
    };
    worker.postMessage({ type: 'load', backend });
  }).catch((e) => { worker.terminate(); throw e; });
  const fail = (name, message) => { for (const [id, f] of jobs) f({ type: 'error', id, name, message }); };
  worker.onerror = (e) => fail('Error', e.message || 'the worker stopped');

  return {
    info,

    features(pcm, frames, { signal } = {}) {
      return new Promise((resolve, reject) => {
        if (!(pcm instanceof Float32Array) || !pcm.length) throw new TypeError('pcm: a Float32Array of samples at 16 kHz');
        if (!Number.isInteger(frames) || frames < 1) throw new TypeError('frames: a whole number');
        if (!pcm.every(Number.isFinite)) throw new TypeError('pcm has numbers that are not finite');
        if (closed) throw new DOMException('the speech model was closed', 'AbortError');
        signal?.throwIfAborted();
        const id = next++, cancel = () => worker.postMessage({ type: 'cancel', id });
        jobs.set(id, (m) => {
          jobs.delete(id);
          signal?.removeEventListener('abort', cancel);
          if (m.type === 'done') resolve(m.features);
          else reject(m.name === 'AbortError' ? signal?.reason ?? new DOMException(m.message, 'AbortError') : new Error(m.message));
        });
        signal?.addEventListener('abort', cancel, { once: true });
        worker.postMessage({ type: 'features', id, pcm, frames });
      });
    },

    dispose() { closed = true; worker.terminate(); fail('AbortError', 'the speech model was closed'); },
  };
}
