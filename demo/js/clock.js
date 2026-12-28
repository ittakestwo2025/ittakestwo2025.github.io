// Playback time. Two modes: "preview" runs silently on the wall clock and loops (nothing makes a sound before the
// visitor asks for it), "sound" follows the audio element. The audio file is fetched whole, so seeking is exact on any
// static host, also one without HTTP range requests.
export class Clock extends EventTarget {
  constructor() {
    super();
    this.audio = new Audio();
    this.audio.preload = 'auto';
    for (const e of ['play', 'pause', 'ended']) this.audio.addEventListener(e, () => this.changed());
    this.t = 0; this.stamp = 0; this.seconds = 0; this.silent = true; this.running = false;
  }
  changed() { this.dispatchEvent(new Event('state')); }
  async load(source, seconds, signal) {               // source: a URL or a Blob
    let blob = source;
    if (!(source instanceof Blob)) {
      const r = await fetch(source, { signal });
      if (!r.ok) throw new Error(`${source}: HTTP ${r.status}`);
      blob = new Blob([await r.arrayBuffer()], { type: 'audio/mp4' });
    }
    if (signal?.aborted) return;
    this.audio.pause();
    if (this.url) URL.revokeObjectURL(this.url);
    this.audio.src = this.url = URL.createObjectURL(blob);
    Object.assign(this, { seconds, t: 0, stamp: performance.now(), running: false });
    this.changed();
  }
  get playing() { return this.silent ? this.running : !this.audio.paused && !this.audio.ended; }
  halt() { this.audio.pause(); this.running = false; this.changed(); }
  preview() { this.audio.pause(); Object.assign(this, { silent: true, running: true, stamp: performance.now() }); this.changed(); }
  /** Play with sound: only call this from a click or a key. */
  async play() {
    if (this.silent) { const t = this.t; Object.assign(this, { silent: false, running: false }); this.audio.currentTime = t; }
    if (this.now() >= this.seconds - 0.05) this.seek(0);
    try { await this.audio.play(); } catch (e) { if (e.name !== 'AbortError') throw e; }
  }
  pause() { if (this.silent) { this.now(); this.running = false; this.changed(); } else this.audio.pause(); }
  toggle() { return this.playing ? this.pause() : this.play(); }
  seek(t) {
    this.t = Math.min(Math.max(t, 0), this.seconds);
    this.stamp = performance.now();
    if (!this.silent) this.audio.currentTime = this.t;
  }
  now() {
    const wall = performance.now(), step = (wall - this.stamp) / 1000;
    this.stamp = wall;
    if (this.silent) {
      if (this.running) this.t += Math.min(step, 0.25);
      if (this.t >= this.seconds) this.t = 0;
      return this.t;
    }
    const a = this.audio;
    if (a.seeking) return this.t;
    if (!this.playing || a.readyState < 3) return (this.t = Math.min(a.currentTime, this.seconds));
    const run = this.t + step * a.playbackRate, off = a.currentTime - run;      // some browsers update currentTime coarsely
    return (this.t = Math.min(this.seconds, Math.abs(off) > 0.12 ? a.currentTime : run + off * 0.1));
  }
}
