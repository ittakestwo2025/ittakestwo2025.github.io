// The visitor's own dialogue: names, situation, start, and lines with a recorded or uploaded voice. Nothing leaves the
// page. build() lays the lines out in time and returns what a live scene has: texts, times, words, one track per person.
const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
export const RATE = 16000;                            // of the tracks the networks hear; HEAR is what the visitor hears
const HEAR = 48000, LEAD = 1, GAP = 0.4, TAIL = 1.2, MAX_LINE = 20, MAX_ALL = 60, LEVEL = -22;   // s, s, s, s, s, dBFS of the voiced part

const STARTS = [
  ['Facing each other, 2.5 m apart', 'face_to_face', 2.5, ['stand', 'stand']],
  ['Facing each other, 1.2 m apart', 'face_to_face', 1.2, ['stand', 'stand']],
  ['Side by side', 'side_by_side', 1.2, ['stand', 'stand']],
  ['Both sitting, facing', 'face_to_face', 1.5, ['sit', 'sit']],
  ['A stands, B sits', 'face_to_face', 2, ['stand', 'sit']],
];
const EXAMPLE = {
  names: ['Alex', 'Sam'], about: 'Two old friends run into each other in a hallway after years apart.',
  lines: [[0, 'Sam? Is that really you?'], [1, 'Alex! I can’t believe it. How long has it been?'], [0, 'Far too long. Come on, let’s get a coffee.'], [1, 'I would love that.']],
};

const context = (n, rate) => new OfflineAudioContext(1, Math.max(1, Math.ceil(n)), rate);
/** Any audio file or recording -> mono samples at 48 kHz, without the silence around the voice. */
async function decode(blob) {
  const b = await context(1, HEAR).decodeAudioData(await blob.arrayBuffer()), y = new Float32Array(b.length);
  for (let c = 0; c < b.numberOfChannels; c++) { const x = b.getChannelData(c); for (let i = 0; i < y.length; i++) y[i] += x[i] / b.numberOfChannels; }
  const w = HEAR / 50, level = Array.from({ length: Math.floor(y.length / w) }, (_, k) => { let e = 0; for (let i = k * w; i < (k + 1) * w; i++) e += y[i] * y[i]; return Math.sqrt(e / w); });
  const top = level.reduce((a, v) => Math.max(a, v), 0), on = (v) => v > top * 0.06;
  if (top < 1e-3) throw new Error('No voice was heard. Check the microphone or the file.');
  const a = Math.max(0, level.findIndex(on) - 3) * w, z = Math.min(y.length, (level.findLastIndex(on) + 5) * w);
  if (z - a > MAX_LINE * HEAR) throw new Error(`A line can be ${MAX_LINE} s long at most.`);
  const voiced = level.filter(on);
  return { y: y.slice(a, z), power: voiced.reduce((s, v) => s + v * v, 0) / voiced.length };
}
async function resample(y, from, to) {
  const c = context(y.length * to / from, to), b = c.createBuffer(1, y.length, from), s = c.createBufferSource();
  b.copyToChannel(y, 0); s.buffer = b; s.connect(c.destination); s.start();
  return (await c.startRendering()).getChannelData(0);
}
function wav(y, rate) {
  const b = new DataView(new ArrayBuffer(44 + y.length * 2)), str = (o, s) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); b.setUint32(4, 36 + y.length * 2, true); str(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); str(36, 'data'); b.setUint32(40, y.length * 2, true);
  for (let i = 0; i < y.length; i++) b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, y[i])) * 32767, true);
  return new Blob([b.buffer], { type: 'audio/wav' });
}
/** A quiet hiss (white, -60 dBFS) over the whole track: exact silence between the lines is unlike any recording the networks know. */
function hiss(y) {
  let s = 1;
  for (let i = 0; i < y.length; i++) { s = (Math.imul(s, 1664525) + 1013904223) | 0; y[i] += (s / 2147483648) * 0.001 * Math.sqrt(3); }
  return y;
}
/** Word times inside a line, by word length; the recording is trimmed, so the line is all speech. */
function wordTimes(text, t0, t1) {
  const w = text.split(/\s+/).filter(Boolean).map((x) => x.length + 2), sum = w.reduce((a, b) => a + b, 0);
  let t = t0;
  return w.map((n) => { const a = t; t += n / sum * (t1 - t0); return [+a.toFixed(3), +(t - 0.02).toFixed(3)]; });
}

export class OwnDialogue {
  /** root: the form's place. onUse(): the visitor wants to go on with this dialogue. */
  constructor(root, onUse) {
    this.lines = []; this.rec = null; this.player = new Audio();
    this.names = EXAMPLE.names.map((value, k) => make('input', { type: 'text', value, maxLength: 24, className: `p${k}b`, ariaLabel: `Name of person ${'AB'[k]}`, oninput: () => this.refresh() }));
    this.about = make('textarea', { rows: 3, maxLength: 600, value: EXAMPLE.about, ariaLabel: 'Who they are, where they are and what happens' });
    this.start = make('select', { ariaLabel: 'How they start' }, ...STARTS.map(([t], i) => make('option', { value: i, textContent: t })));
    this.list = make('div', { className: 'list grow own-lines' });
    this.status = make('p', { className: 'small own-status', role: 'status' });
    this.use = make('button', { type: 'button', className: 'pill dark', textContent: 'Use this dialogue', onclick: onUse });
    this.add = make('button', { type: 'button', className: 'pill', textContent: 'Add a line', onclick: () => { this.addLine(this.lines.length ? 1 - this.lines.at(-1).who : 0, '').text.focus(); this.list.scrollTop = 1e6; } });
    root.replaceChildren(make('div', { className: 'own-names' }, ...this.names), this.about, make('label', { className: 'small own-start' }, 'Start ', this.start), this.list,
      make('div', { className: 'row' }, this.add, this.use), this.status);
    for (const [who, text] of EXAMPLE.lines) this.addLine(who, text);
  }

  addLine(who, text) {
    const l = { who, audio: null }, btn = (textContent, onclick, title) => make('button', { type: 'button', textContent, onclick, title });
    l.text = make('textarea', { rows: 2, maxLength: 300, value: text, placeholder: 'What do they say?', ariaLabel: 'Line', oninput: () => this.refresh() });
    l.name = btn('', () => { l.who = 1 - l.who; this.refresh(); }, 'Switch the speaker');
    l.record = btn('Record', () => this.record(l), 'Record this line with your microphone');
    l.file = make('input', { type: 'file', accept: 'audio/*', hidden: true, onchange: () => { if (l.file.files[0]) this.setAudio(l, l.file.files[0]); l.file.value = ''; } });
    l.upload = btn('Upload', () => l.file.click(), 'Use an audio file for this line');
    l.play = btn('Play', () => this.play(l), 'Play this line');
    l.remove = btn('Remove', () => { if (this.rec?.line === l) this.rec.stop(true); l.box.remove(); this.lines.splice(this.lines.indexOf(l), 1); this.refresh(); }, 'Remove this line');
    l.box = make('div', { className: 'own-line' }, make('div', { className: 'own-tools' }, l.name, l.record, l.upload, l.play, l.remove, l.file), l.text);
    this.lines.push(l); this.list.append(l.box);
    this.refresh();
    return l;
  }

  person(k) { return this.names[k].value.trim() || `Person ${'AB'[k]}`; }

  refresh(error) {
    for (const l of this.lines) {
      const live = this.rec?.line === l;
      l.box.className = `own-line p${l.who}${l.audio ? ' voiced' : ''}`;
      l.name.textContent = this.person(l.who); l.name.className = `own-who p${l.who}b`;
      l.record.textContent = live ? 'Stop' : l.audio ? 'Record again' : 'Record'; l.record.classList.toggle('live', live);
      l.play.hidden = !l.audio; l.upload.hidden = !!l.audio;
      l.record.disabled = !!this.rec && !live;
    }
    const spoken = this.lines.filter((l) => l.text.value.trim()), voiced = spoken.filter((l) => l.audio);
    this.ready = spoken.length > 0 && voiced.length === spoken.length && !this.rec;
    this.use.disabled = !this.ready;
    this.status.classList.toggle('bad', !!error);
    this.status.textContent = error ?? (this.rec ? 'Recording. Press Stop when the line is over.' : !spoken.length ? 'Write at least one line.'
      : voiced.length < spoken.length ? `${voiced.length} of ${spoken.length} lines have a voice. Recordings stay on your device.` : 'Every line has a voice.');
  }

  async setAudio(l, blob) {
    try { l.audio = await decode(blob); this.refresh(); } catch (e) { this.refresh(e.name === 'EncodingError' ? 'This file is not audio that the browser can read.' : e.message); }
  }

  async record(l) {
    if (this.rec) return this.rec.line === l && this.rec.stop();
    const rec = (this.rec = { line: l, stop: () => { rec.over = true; } });              // stop() before the microphone is on
    this.player.pause();
    this.refresh();
    let stream = null;
    const done = (error) => { stream?.getTracks().forEach((t) => t.stop()); clearTimeout(rec.timer); this.rec = null; this.refresh(error); };
    try {
      if (!navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) throw new Error('This browser cannot record here. Upload an audio file instead.');
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, autoGainControl: false } });
      if (rec.over) return done();
      const m = new MediaRecorder(stream), parts = [];
      m.ondataavailable = (e) => parts.push(e.data);
      m.onstop = () => { done(); if (!rec.drop) this.setAudio(l, new Blob(parts, { type: m.mimeType })); };
      rec.stop = (drop) => { rec.drop = drop; if (m.state !== 'inactive') m.stop(); };
      rec.timer = setTimeout(() => rec.stop(), MAX_LINE * 1000);
      m.start();
    } catch (e) { done(e.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it for this page, or upload audio files.' : e.name === 'NotFoundError' ? 'No microphone was found. Upload audio files instead.' : e.message); }
  }

  play(l) {
    if (this.url) URL.revokeObjectURL(this.url);
    this.player.src = this.url = URL.createObjectURL(wav(l.audio.y, HEAR));
    this.player.play().catch(console.error);
  }

  halt() { this.player.pause(); this.rec?.stop(true); }

  /** -> {persons, summary, startText, start, seconds, frames, dialogue, words, tracks, audio}; throws a sentence for the visitor. */
  async build() {
    const use = this.lines.filter((l) => l.text.value.trim() && l.audio), persons = [0, 1].map((k) => this.person(k));
    const gain = [0, 1].map((k) => {                  // one gain per person, so that a loud line stays louder than the others
      const p = use.filter((l) => l.who === k).map((l) => l.audio.power);
      return p.length ? 10 ** (LEVEL / 20) / Math.sqrt(p.reduce((a, b) => a + b, 0) / p.length) : 1;
    });
    let t = LEAD;
    const dialogue = use.map((l) => { const n = l.audio.y.length / HEAR, d = { who: l.who, text: l.text.value.trim().replace(/\s+/g, ' '), t0: +t.toFixed(3), t1: +(t + n).toFixed(3) }; t += n + GAP; return d; });
    const frames = Math.max(150, Math.ceil((t - GAP + TAIL) * 30)), seconds = frames / 30;
    if (seconds > MAX_ALL) throw new Error(`The dialogue is ${Math.round(seconds)} s long. This page takes up to ${MAX_ALL} s.`);
    const mix = new Float32Array(Math.ceil(seconds * HEAR)), own = [0, 1].map(() => new Float32Array(mix.length));
    use.forEach((l, i) => { const o = Math.round(dialogue[i].t0 * HEAR), g = gain[l.who]; l.audio.y.forEach((v, j) => { const x = Math.max(-0.98, Math.min(0.98, v * g)); own[l.who][o + j] = x; mix[o + j] += x; }); });
    const [, relation, distance_m, posture] = STARTS[+this.start.value];
    return {
      persons, seconds, frames, dialogue, summary: this.about.value.trim(), start: { relation, distance_m, posture }, startText: this.start.selectedOptions[0].textContent,
      words: dialogue.flatMap((d) => wordTimes(d.text, d.t0, d.t1).map(([a, b]) => [d.who, a, b])),
      tracks: await Promise.all(own.map(async (y) => hiss(await resample(y, HEAR, RATE)))), audio: wav(mix, HEAR),
    };
  }
}

/** A short script to begin with, the first of these that passes the checks. */
export function starters(scene) {
  const t = scene.dialogue[0].t0, act = (id, who, type, x) => ({ id, who, type, ...x });
  return [
    ...(scene.start.distance_m > 1.6 ? [[act(1, 'A', 'move', { t0: Math.max(0.3, t - 0.5), t1: t + 2, target: { mode: 'partner', dist: 1.2, side: 'front' }, speed: 'normal', facing: 'partner' })]] : []),
    [act(1, 'A', 'turn', { t0: 0.5, facing: 'partner' }), act(2, 'B', 'turn', { t0: 0.8, facing: 'partner' })],
    [act(1, 'A', 'turn', { t0: 0.5, facing: 'partner' })],
  ].map((actions) => ({ reasoning: 'A placeholder: replace it with the answer of a language model to the prompt above.', actions }));
}
