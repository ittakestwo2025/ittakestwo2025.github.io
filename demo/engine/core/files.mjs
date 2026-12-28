// Files kept in the browser's Cache Storage, under their absolute URL. Used by both workers.

/** The bytes of a file: from the cache `store`, or fetched and put there. onBytes(n) after every piece. Two workers that want
 *  the same file at once take turns, so that it is fetched once. */
export function fetchFile(url, store, onBytes) {
  const run = async () => {
    const cache = await globalThis.caches?.open(store).catch(() => null), hit = await cache?.match(url), res = hit ?? (await fetch(url));
    if (!res.ok) throw new Error(`${new URL(url).pathname.split('/').pop()}: HTTP ${res.status}`);
    const parts = [], reader = res.body.getReader();
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); n += value.length; onBytes(value.length);
    }
    const out = new Uint8Array(n);
    n = 0;
    for (const p of parts) { out.set(p, n); n += p.length; }
    if (!hit) await cache?.put(url, new Response(out)).catch(() => {});
    return out;
  };
  return globalThis.navigator?.locks ? navigator.locks.request(url, run) : run();
}
