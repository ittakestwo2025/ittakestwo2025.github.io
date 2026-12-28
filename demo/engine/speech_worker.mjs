// Holds the speech model. Messages: load -> progress*, ready; features -> done; cancel.
import { fetchFile } from './core/files.mjs';
import { speechFeatures } from './core/speech_features.mjs';

const at = (p) => new URL(p, import.meta.url).href, RUNTIME = 'vendor/onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm';
const cancelled = new Set();
let model = null, busy = Promise.resolve();
const turn = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });

async function load({ backend: wanted }) {
  const t0 = performance.now(), manifest = await (await fetch(at('assets/files.json'), { cache: 'no-cache' })).json(), { version, files } = manifest.speech;
  for (const k of (await globalThis.caches?.keys().catch(() => [])) ?? []) if (k.startsWith('speech-') && k !== `speech-${version}`) caches.delete(k);
  // the runtime is the one of the motion networks, in their cache; it counts as a download only if it is not there yet
  const shared = `engine-${manifest.version}`, have = !!(await globalThis.caches?.match(at(RUNTIME), { cacheName: shared }).catch(() => null));
  const total = Object.values(files).reduce((a, b) => a + b, 0) + (have ? 0 : manifest.files[RUNTIME]);
  let loaded = 0;
  const count = (n) => { loaded += n; postMessage({ type: 'progress', phase: 'download', loaded, total }); };
  const get = (f) => fetchFile(at(f), `speech-${version}`, count);
  const [stats, graph, weights, runtime] = await Promise.all([get('assets/speech.json'), get('models/speech.onnx'), get('models/speech.bin'), fetchFile(at(RUNTIME), shared, have ? () => {} : count)]);
  postMessage({ type: 'progress', phase: 'prepare', loaded: total, total });
  const t1 = performance.now(), ort = await import('./vendor/onnxruntime-web/ort.webgpu.min.mjs');
  ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  ort.env.wasm.wasmPaths = at('vendor/onnxruntime-web/');
  ort.env.wasm.wasmBinary = runtime.buffer;
  const adapter = wanted !== 'wasm' && navigator.gpu ? await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null) : null;
  const gpu = !!adapter && !adapter.info?.isFallbackAdapter;
  if (wanted === 'webgpu' && !gpu) throw new Error('WebGPU is not available in this browser');
  const open = async (backend) => {
    const session = await ort.InferenceSession.create(graph, { executionProviders: [backend], graphOptimizationLevel: 'all', externalData: [{ path: 'speech.bin', data: weights }], logSeverityLevel: 3 });
    const encode = async (mel) => {
      const { pca } = await session.run({ mel: new ort.Tensor('float32', mel, [1, 80, 3000]) }), y = await pca.getData();
      pca.dispose();
      return y;
    };
    if (backend === 'webgpu') await encode(new Float32Array(80 * 3000));   // compiles the shaders, and shows whether the GPU can run it
    return { backend, encode };
  };
  let fallback;
  try { model = await open(gpu ? 'webgpu' : 'wasm'); } catch (e) {
    if (!gpu || wanted === 'webgpu') throw e;
    fallback = String(e.message ?? e); model = await open('wasm');
  }
  model.stats = JSON.parse(new TextDecoder().decode(stats));
  postMessage({ type: 'ready', info: { backend: model.backend, fallback, bytes: total, files, downloadSeconds: (t1 - t0) / 1000, prepareSeconds: (performance.now() - t1) / 1000 } });
}

async function features({ id, pcm, frames }) {
  const check = async () => { await turn(); if (cancelled.has(id)) throw new DOMException('cancelled', 'AbortError'); };
  const y = await speechFeatures(pcm, frames, model.encode, model.stats, check);
  postMessage({ type: 'done', id, features: y }, [y.buffer]);
}

addEventListener('message', ({ data }) => {
  if (data.type === 'cancel') { cancelled.add(data.id); return; }
  busy = busy.then(() => (data.type === 'load' ? load(data) : features(data))).catch((e) => postMessage({ type: 'error', id: data.id, name: e?.name ?? 'Error', message: String(e?.message ?? e) }));
});
