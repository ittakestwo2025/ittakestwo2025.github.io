// Holds the networks and runs the generator. Messages: load -> progress*, ready; generate -> stage*, done; cancel.
import { fetchFile as cachedFile } from './core/files.mjs';
import { Generator } from './core/generate.mjs';
import { Net } from './core/nets.mjs';
import { fitSpeech } from './core/speech.mjs';

const at = (p) => new URL(p, import.meta.url).href;
const cancelled = new Set();
let engine = null, busy = Promise.resolve();

/** A turn of the event loop, so that a cancel message is seen even when the networks run on the CPU. */
const turn = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });

async function pickBackend(wanted, precision) {
  if (wanted !== 'wasm' && navigator.gpu) {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
    if (adapter && !adapter.info?.isFallbackAdapter) return { backend: 'webgpu', precision: precision === 'fp16' && adapter.features.has('shader-f16') ? 'fp16' : 'fp32' };
  }
  if (wanted === 'webgpu') throw new Error('WebGPU is not available in this browser');
  return { backend: 'wasm', precision: 'fp32' };
}

async function load({ backend: wanted, precision }) {
  const t0 = performance.now(), manifest = await (await fetch(at('assets/files.json'), { cache: 'no-cache' })).json();
  for (const k of (await globalThis.caches?.keys().catch(() => [])) ?? []) if (k.startsWith('engine-') && k !== `engine-${manifest.version}`) caches.delete(k);
  const open = async ({ backend, precision }) => {
    const RUNTIME = 'vendor/onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm';
    const files = ['assets/constants.json', RUNTIME, ...['lower', 'upper'].flatMap((n) => [`models/${n}.${precision}.onnx`, `models/${n}.bin`])];
    const total = files.reduce((s, f) => s + manifest.files[f], 0);
    let loaded = 0;
    const got = await Promise.all(files.map((f) => cachedFile(at(f), `engine-${manifest.version}`, (n) => { loaded += n; postMessage({ type: 'progress', phase: 'download', loaded, total }); })));
    postMessage({ type: 'progress', phase: 'prepare', loaded: total, total });
    const t1 = performance.now(), ort = await import('./vendor/onnxruntime-web/ort.webgpu.min.mjs');
    ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    ort.env.wasm.wasmPaths = at('vendor/onnxruntime-web/');
    ort.env.wasm.wasmBinary = got[1].buffer;
    const nets = {};
    for (const [i, n] of ['lower', 'upper'].entries()) nets[n] = await Net.create(ort, got[2 + 2 * i], got[3 + 2 * i], `${n}.bin`, backend);
    const generator = new Generator(JSON.parse(new TextDecoder().decode(got[0])), nets);
    return { generator, nets, info: { backend, precision, threads: backend === 'wasm' ? ort.env.wasm.numThreads : undefined, bytes: total, files: Object.fromEntries(files.map((f) => [f, manifest.files[f]])), downloadSeconds: (t1 - t0) / 1000, prepareSeconds: (performance.now() - t1) / 1000 } };
  };
  const choice = await pickBackend(wanted, precision);
  try { engine = await open(choice); } catch (e) {
    if (choice.backend !== 'webgpu' || wanted === 'webgpu') throw e;
    engine = await open({ backend: 'wasm', precision: 'fp32' });     // a GPU that cannot run the networks
    engine.info.fallback = String(e.message ?? e);
  }
  postMessage({ type: 'ready', info: engine.info });
}

async function generate({ id, plan, speech, seed, options }) {
  const { generator, nets } = engine, t0 = performance.now(), before = { lower: nets.lower.ms, upper: nets.upper.ms };
  const check = async () => { await turn(); if (cancelled.has(id)) throw new DOMException('cancelled', 'AbortError'); };
  const people = await generator.run(plan, { audio: fitSpeech(speech, plan.T), words: speech.words }, { seed, options }, {
    check,
    onStage: ({ stage, done, total, people: q, from, to }) => {
      if (stage !== 'upper') return postMessage({ type: 'stage', id, stage, done, total });
      const m = generator.motion(q, from, to);
      postMessage({ type: 'stage', id, stage, done, total, from, to, part: m }, [m.root.buffer, m.quat.buffer]);
    },
  });
  const m = generator.motion(people), seconds = (performance.now() - t0) / 1000;
  postMessage({ type: 'done', id, motion: m, stats: { seconds, legsNetworkSeconds: (nets.lower.ms - before.lower) / 1000, upperNetworkSeconds: (nets.upper.ms - before.upper) / 1000 } }, [m.root.buffer, m.quat.buffer]);
}

addEventListener('message', ({ data }) => {
  if (data.type === 'cancel') { cancelled.add(data.id); return; }
  const job = data.type === 'load' ? () => load(data) : () => generate(data);
  busy = busy.then(job).catch((e) => postMessage({ type: 'error', id: data.id, name: e?.name ?? 'Error', message: String(e?.message ?? e) }));
});
