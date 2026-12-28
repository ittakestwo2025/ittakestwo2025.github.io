import { loadBody, Stage } from './stage.js';
import { parseMotion } from './motion.js';
import { seatBlocks } from './seats.js';
import { Clock } from './clock.js';
import { OwnDialogue, starters } from './own.js';
import { PlanMap, Timeline, TimedList, ScriptList, readable, planView, scriptView, pathThumb, clockText } from './plan.js';

const $ = (id) => document.getElementById(id), ASSETS = new URL('../assets/', import.meta.url);
const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const get = async (url, as, signal) => { const r = await fetch(url, { signal }); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`); return r[as](); };
const clock = new Clock(), motions = new Map(), seek = (t) => { clock.seek(t); redraw(); };
const map = new PlanMap($('map')), timeline = new Timeline($('timeline'), seek);
const lines = new TimedList($('lines'), seek), words = new ScriptList($('words'), seek, 'No scripted action in this excerpt: both stay where they are.');

let stage = null, load = null;
/** The open scene: data = scene.json, ctx = context.json of a live scene, k = variant, source = 'paper' | 'here' | 'both',
    mine = the visitor's own work on it {script, plan, view, motion, seats, seed}; own = the visitor's own dialogue: its
    tracks (one Float32Array per person, 16 kHz) and, once computed, its speech features. */
let S = null;
const variant = () => S.data.variants[S.k], message = (text) => { $('message').hidden = !text; $('message').textContent = text ?? ''; };

// ------------------------------------------------------------------ the planner and the engine, loaded when needed
let plannerP = null, engineInfo = null;
const planner = () => (plannerP ??= import('../planner/index.mjs').catch((e) => { plannerP = null; throw e; }));
const engineModule = () => (engineInfo ??= import('../engine/index.mjs').catch((e) => { engineInfo = null; throw e; }));

// ------------------------------------------------------------------ opening a scene
function motion(id, v) {                              // keeps the last few files in memory
  const url = new URL(`scenes/${id}/${v.motion}`, ASSETS).href;
  if (!motions.has(url)) {
    motions.set(url, get(url, 'arrayBuffer').then(parseMotion).catch((e) => { motions.delete(url); throw e; }));
    if (motions.size > 10) motions.delete(motions.keys().next().value);
  }
  return motions.get(url);
}

const body = loadBody(ASSETS).then((b) => { try { stage = new Stage($('stage'), b); } catch (e) { console.warn('No WebGL:', e.message); } });

async function open(id, k = 0, source = 'paper', auto = false) {
  load?.abort();
  cancelRun();
  const { signal } = (load = new AbortController());
  column('read');
  message('Loading…');
  $('play').disabled = true;
  for (const c of document.querySelectorAll('.card')) c.setAttribute('aria-pressed', c.dataset.id === id);
  try {
    const dir = new URL(`scenes/${id}/`, ASSETS), data = await get(new URL('scene.json', dir), 'json', signal);
    const [ctx] = await Promise.all([data.live ? get(new URL('context.json', dir), 'json', signal) : null, clock.load(new URL('audio.m4a', dir), data.seconds, signal)]);
    if (signal.aborted) return;
    await enter({ data, ctx, k: Math.min(Math.max(k, 0), data.variants.length - 1), source: data.variants.length > 1 ? source : 'paper' }, signal, auto);
  } catch (e) {
    if (e.name === 'AbortError' || signal.aborted) return;
    console.error(e);
    message('This scene could not be loaded. Check the connection and choose it again.');
  }
}

/** Fills the page with a scene whose sound is already in the clock. */
async function enter(scene, signal, auto) {
    const { data, ctx } = scene;
    S = { mine: null, fresh: true, ...scene };
    $('title').textContent = data.title;
    $('summary').textContent = data.summary;
    const facts = [['A', data.persons[0]], ['B', data.persons[1]], ['Start', data.start], ['Length', `${clockText(data.seconds)}${data.excerpt[1] - data.excerpt[0] < data.excerpt[2] - 1.5 ? `, part of ${clockText(data.excerpt[2])}` : ''}`]];
    $('facts').replaceChildren(...facts.flatMap(([a, b], i) => [make('dt', { textContent: a }), make('dd', { textContent: b, className: i < 2 ? `p${i}b` : '' })]));
    lines.set(data.lines, data.persons, ': ');
    $('run').hidden = !ctx;
    $('own-edit').hidden = !S.own;
    $('edit-title').textContent = S.own ? 'Get a script' : 'Change the script';
    $('live-note').textContent = S.own ? 'Copy our prompt, give it to any chat model and paste its answer below. Until then there is a short placeholder.'
      : 'Change the times or actions below. Or copy our prompt, give it to any chat model and paste its answer here.';
    $('restore').textContent = S.own ? 'Restore the placeholder' : 'Restore ours';
    $('watch-note').hidden = !!ctx;
    mode(S.own ? 'edit' : 'read');
    $('timeline').setAttribute('aria-valuemax', data.seconds);
    await setVariant(S.k);
    if (signal.aborted) return;
    $('play').disabled = false;
    if (auto || clock.silent) clock.preview();
}

// ------------------------------------------------------------------ the visitor's own dialogue
let own = null, ownScene = null;                      // the form, and the scene last made from it
function column(what) {                               // left column: 'read' (a scene) or 'write' (the form)
  $('own').hidden = what !== 'write'; $('read').hidden = what === 'write'; $('own-wait').hidden = what !== 'write';
  if (what !== 'write') own?.halt();
}
function writeOwn() {
  load?.abort();
  cancelRun();
  own ??= new OwnDialogue($('own'), useOwn);
  for (const c of document.querySelectorAll('.card')) c.setAttribute('aria-pressed', c.dataset.id === 'own');
  clock.halt();
  S = null;
  column('write');
  for (const id of ['intro', 'variants', 'edit', 'run', 'words', 'watch-note']) $(id).hidden = true;
  $('play').disabled = true; $('sound').hidden = true;
  $('sources').hidden = true; $('timeline').replaceChildren(); $('subtitle').replaceChildren(); $('source-note').textContent = '';
  $('map').parentElement.hidden = true; $('time').textContent = '';
  stage?.show([]);
  message('Write a dialogue and give every line a voice.\nThe two people appear here.');
  history.replaceState(null, '', '#own');
}
async function openOwn() { return ownScene ? showOwn() : writeOwn(); }
async function useOwn() {
  try {
    const d = await own.build(), P = await planner();
    const scene = { characters: d.persons.map((name) => ({ name })), scenario: d.summary, duration: d.seconds, start: d.start, dialogue: d.dialogue };
    P.audioLoudness(scene, d.tracks, 16000).forEach((v, i) => { d.dialogue[i].loudness = v; });
    scene.dialogue = P.timedLines(scene);
    const script = starters(scene).find((s) => P.validate(JSON.stringify(s), scene).ok);
    if (!script) throw new Error('No starting script fits this scene.');
    const data = { id: 'own', title: 'Your own dialogue', summary: d.summary, persons: d.persons, seconds: d.seconds, excerpt: [0, d.seconds, d.seconds], live: true, start: d.startText, lines: d.dialogue,
      variants: [{ id: 'own', label: 'Yours', note: '', motion: null, seed: 0, seats: [] }] };
    ownScene = { scene: { data, ctx: { ...scene, id: 'own', frames: d.frames, words: d.words, scripts: [{ id: 'own', compiler_seed: 0, direction: '', script }] }, k: 0, source: 'here', own: { tracks: d.tracks, features: null } }, audio: d.audio };
    await showOwn();
  } catch (e) { console.error(e); own.refresh(e.message); }
}
async function showOwn() {
  load?.abort();
  cancelRun();
  const { signal } = (load = new AbortController()), { scene, audio } = ownScene;
  for (const c of document.querySelectorAll('.card')) c.setAttribute('aria-pressed', c.dataset.id === 'own');
  column('read');
  await clock.load(audio, scene.data.seconds, signal);
  if (!signal.aborted) await enter(scene, signal, false);
}

async function setVariant(k) {
  const own = S;
  S.k = k; S.mine = null;
  if (S.source === 'here') S.source = 'paper';
  variantRow();
  if (S.ctx) await fillScript();
  if (S !== own) return;
  if (S.own) await compile(false);                    // there is no paper result to show, so its plan is the start
  if (S !== own) return;
  history.replaceState(null, '', `#${S.data.id}${S.data.variants.length > 1 ? `/${variant().id}` : ''}`);
  await show();
}

function variantRow() {
  const root = $('variants'), { data } = S, v = variant();
  root.hidden = data.variants.length < 2 && !v.note;
  if (root.hidden) return;
  const note = v.note ? [make('p', { className: 'note' }, make('b', { textContent: data.edit ? 'Edit: ' : "Director's note: " }), v.note)] : [];
  if (data.variants.length < 2) return root.replaceChildren(...note);
  const pills = data.variants.map((x, k) => { const b = make('button', { type: 'button', className: 'pill', textContent: x.label, onclick: () => setVariant(k).catch(console.error) }); b.setAttribute('aria-pressed', k === S.k); return b; });
  root.replaceChildren(...(data.edit ? [] : [make('p', { textContent: data.compare })]), make('div', {}, ...pills), ...note);
}

// ------------------------------------------------------------------ what the right column shows
function current() {                                  // the plan, script and seats that map, timeline and list show
  const v = variant(), m = S.source !== 'paper' && S.mine, c = m ? { plan: m.view, script: m.words, seats: m.seats ?? [] } : v;
  return { ...c, script: readable(c.script, c.plan, S.data.persons) };
}

async function show() {
  const own = S, { data, mine } = S, v = variant(), all = data.variants;
  const paper = (x, caption = '') => motion(data.id, x).then((m) => ({ motion: m, seats: x.seats, caption }));
  const here = (caption = '') => ({ motion: mine.motion, seats: mine.seats, caption });
  sourceRow();
  const items = await Promise.all(S.source === 'both' ? (mine?.motion ? [paper(v, 'Paper result'), here('Generated here')] : all.map((x) => paper(x, x.label)))
    : S.source === 'here' && mine?.motion ? [here()] : S.own ? [] : [paper(v)]);
  await body;
  if (S !== own) return;
  layout();
  stage?.show(items.map((i) => ({ ...i, names: data.persons })), { keepCamera: !S.fresh });
  S.fresh = false;
  const c = current(), main = S.source === 'here' && !mine?.motion ? null : S.source === 'both' && !mine?.motion ? items[S.k].motion : items.at(-1)?.motion;
  map.set(c.plan, c.seats, main && ((p, t) => { const i = (p * main.frames + Math.min(main.frames - 1, Math.max(0, Math.round(t * main.fps)))) * 3; return [main.root[i], main.root[i + 2]]; }));
  timeline.set({ seconds: data.seconds, persons: data.persons, lines: data.lines, script: c.script, plan: c.plan });
  words.show(c.script, data.lines, data.persons);
  $('intro').textContent = S.source !== 'paper' && mine && mine.changed ? 'This is your script: who does what, and at which line.' : S.own ? 'This is only a placeholder. Press “Change the script” to get a real one from a language model.' : 'A language model reads the dialogue and decides who does what, and at which line.';
  $('source-note').textContent = S.source === 'both' ? '' : S.source === 'here' ? HERE_NOTE : 'Precomputed for the paper, not generated live';
  message(!stage ? 'The 3D view needs WebGL, which this browser does not provide or has switched off.\nThe dialogue, the plan and the script still play.'
    : S.source === 'here' && !mine?.motion ? `Your plan is ready: see the map and the timeline.\n${missing().length ? 'To act it out, download the networks, then press' : 'Press'} “Generate motion”${missing().length ? '.' : ' to act it out.'}` : null);
  redraw();
}
function layout() {                                   // keep the people clear of the map: beside it, or below it on a phone
  if (!stage) return;
  const wide = $('stage').clientWidth > 420, m = $('map').parentElement;
  m.hidden = !S || (!wide && S.source === 'both');
  stage.reserve = wide ? m.offsetWidth + 14 : 0;
  stage.reserveTop = wide ? 0 : 130;
  $('message').style.setProperty('--keep', `${wide && !m.hidden ? m.offsetWidth : 0}px`);   // the text stays clear of the map
  stage.dirty = true;
}
new ResizeObserver(layout).observe($('stage'));
const HERE_NOTE = 'Generated on your device, without the contact optimization: most planned touches do not connect';

function sourceRow() {
  const m = S.mine, set = (s) => () => { S.source = s; show().catch(console.error); };
  const b = (text, s, on) => { const e = make('button', { type: 'button', textContent: text, disabled: !on, onclick: set(s) }); e.setAttribute('aria-pressed', S.source === s); return e; };
  $('sources').hidden = !!S.own;
  if (S.own) return;
  $('sources').replaceChildren(b('Paper result', 'paper', true), ...(S.ctx ? [b(m && !m.motion ? 'Your plan' : 'Generated here', 'here', !!m)] : []), ...(S.data.variants.length > 1 || S.ctx ? [b(S.data.variants.length > 2 ? 'All together' : 'Side by side', 'both', S.data.variants.length > 1 || !!m?.motion)] : []));
}

// ------------------------------------------------------------------ step 2: prompt, script, checks, compile, generate
const ours = () => S.ctx.scripts[S.k], sceneFor = () => ({ ...S.ctx, title: S.data.title, direction: ours().direction || undefined });
let checked = null, promptText = '';

/** The director's column: 'read' = the lines with their actions; 'edit' = the script itself, the prompt and the checks. */
function mode(name) {
  const edit = name === 'edit';
  $('edit').hidden = $('compile').hidden = $('checks-box').hidden = !edit;
  $('intro').hidden = $('words').hidden = $('change').hidden = edit;
  $('variants').classList.toggle('off', edit);
  $('check').classList.toggle('reading', !edit);
}

function format(script) {                             // one action per line: short enough to read and to edit
  return `{\n "actions": [\n${script.actions.map((a) => `  ${JSON.stringify(a).replace(/([:,])(?=(?:[^"]*"[^"]*")*[^"]*$)/g, '$1 ')}`).join(',\n')}\n ],\n "reasoning": ${JSON.stringify(script.reasoning)}\n}`;
}

async function fillScript() {
  if (!run) tell();
  $('script-json').value = format(ours().script);
  $('seed').value = variant().seed;
  $('prompt').hidden = true;
  $('show-prompt').textContent = 'Show it'; $('show-prompt').setAttribute('aria-expanded', false);
  try {
    const P = await planner();
    promptText = P.buildPrompt(sceneFor());
    $('prompt').textContent = promptText;
    if (!$('checks').children.length) $('checks').append(...P.checks.map((c) => make('li', {}, make('b', { textContent: `${c.title}. ` }), c.description)));
    await check();
  } catch (e) {
    console.error(e);
    $('check').className = 'check-line bad'; $('check').textContent = 'The planner could not be loaded, so scripts cannot be checked now.';
    $('compile').disabled = true;
  }
}

async function check() {
  const own = S, P = await planner();
  if (S !== own || !S.ctx) return null;
  const r = checked = P.validate($('script-json').value, sceneFor()), line = $('check'), list = (xs) => make('ul', {}, ...xs.slice(0, 8).map((x) => make('li', { textContent: x.path && x.path !== 'compiler' ? `${x.path}: ${x.message}` : (x.message ?? String(x)) })));
  const same = $('script-json').value === format(ours().script);
  $('restore').hidden = same;
  $('script-json').classList.toggle('bad', !r.ok);
  $('compile').disabled = !r.ok;
  buttons();
  line.className = `check-line ${r.ok ? 'ok' : 'bad'}${$('edit').hidden ? ' reading' : ''}`;
  if (r.ok) line.replaceChildren(`${!same ? 'Your script' : S.own ? 'Placeholder script' : "Our director's script"}: ${r.script.actions.length} ${r.script.actions.length === 1 ? 'action' : 'actions'}, all checks passed.`, ...(r.warnings?.length ? [make('details', {}, make('summary', { textContent: `${r.warnings.length} ${r.warnings.length === 1 ? 'note' : 'notes'}` }), list(r.warnings))] : []));
  else line.replaceChildren(`${r.errors.length} ${r.errors.length === 1 ? 'problem' : 'problems'} to fix:`, list(r.errors));
  return r;
}

async function compile(draw = true) {
  const r = await check();
  if (!r?.ok) return null;
  const P = await planner(), plan = P.compile(r.script, sceneFor(), { seed: ours().compiler_seed });
  S.mine = { changed: !$('restore').hidden, script: r.script, plan, view: planView(plan), words: scriptView(r.script, S.data.persons), motion: null, seats: null };
  S.source = 'here';
  if (draw) { mode('read'); await show(); }
  return S.mine;
}

// Models are fetched only after a press of "Download": absent -> loading -> ready.  cached: an earlier visit's download is
// still in this browser, so "Generate" can start it without the network.  Own dialogues also need the speech model.
const MODELS = {
  motion: { say: 'motion networks', cache: 'engine-', start: async (o) => (await engineModule()).createEngine(o) },
  speech: { say: 'speech model', cache: 'speech-', start: async (o) => (await import('../engine/speech_model.mjs')).createSpeechModel(o) },
};
for (const m of Object.values(MODELS)) Object.assign(m, { state: 'absent', it: null, bytes: 0, files: [], version: '' });
let run = null, stopLoad = null;
const needed = () => (S?.own ? [MODELS.motion, MODELS.speech] : [MODELS.motion]), missing = () => needed().filter((m) => m.state === 'absent');
function cancelRun() { run?.abort(); }
function buttons() {
  const miss = missing(), bytes = miss.reduce((s, m) => s + m.bytes, 0), have = !miss.length && !stopLoad;
  $('download').hidden = have; $('generate').hidden = $('seed-row').hidden = !have;
  $('download').disabled = !!stopLoad;
  $('download').textContent = bytes ? `Download (${MB(bytes)})` : 'Download';
  $('generate').disabled = !checked?.ok || !!run;
}
function tell(text) {
  $('size').textContent = text ?? (stopLoad ? '' : !missing().length ? 'Networks are on this device.' : S?.own && MODELS.motion.state !== 'absent' ? 'Your own voice also needs a speech model. It downloads once, and only when you press the button.'
    : 'Generating motion here needs our networks. They download once, and only when you press the button.');
  buttons();
}
async function inCache(m) {
  const name = m.cache + m.version;
  if (!m.files.length || !globalThis.caches || !(await caches.has(name))) return false;
  const store = await caches.open(name);
  return (await Promise.all(m.files.map((f) => store.match(new URL(`../engine/${f}`, import.meta.url).href)))).every(Boolean);
}
async function startModels() {                        // those the scene needs and that are not running, one after the other
  stopLoad = new AbortController();
  progress('Preparing…', 0);
  tell();
  try {
    for (const m of needed()) if (!m.it) {
      const verb = m.state === 'cached' ? 'Reading' : 'Downloading';
      try {
        m.it = await m.start({ signal: stopLoad.signal, onProgress: ({ phase, loaded, total }) => progress(phase === 'download' ? `${verb} the ${m.say}: ${MB(loaded)} of ${MB(total)}` : `Starting the ${m.say}…`, phase === 'download' ? loaded / total : 1) });
        m.state = 'ready';
      } catch (e) { m.state = (await inCache(m).catch(() => false)) ? 'cached' : 'absent'; throw e; }
    }
  } finally { stopLoad = null; progress(null); tell(); }
}
async function download() {
  if (stopLoad || !missing().length) return;
  try { await startModels(); } catch (e) { if (e.name !== 'AbortError') { console.error(e); tell(`The download failed: ${e.message}`); } }
  if (S?.source === 'here' && !S.mine?.motion) show().catch(console.error);
}
function progress(text, part) { $('progress').hidden = text == null; if (text == null) return; $('progress').querySelector('p').textContent = text; $('progress').querySelector('span').style.width = `${Math.round((part ?? 0) * 100)}%`; }
const MB = (b) => `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`;

/** The speech features of the scene: a file for ours, computed here for the visitor's. */
async function speechOf(scene, signal) {
  const { frames, words } = scene.ctx;
  if (!scene.own) return { features: new Uint16Array(await get(new URL(`scenes/${scene.data.id}/speech.f16`, ASSETS), 'arrayBuffer', signal)), frames, words };
  if (!scene.own.features) {
    const F = new Float32Array(frames * 2 * 61);
    for (const p of [0, 1]) {
      progress(`Listening to ${scene.data.persons[p]}…`, p / 2);
      const x = await MODELS.speech.it.features(scene.own.tracks[p], frames);
      signal.throwIfAborted();
      for (let t = 0; t < frames; t++) F.set(x.subarray(t * 61, (t + 1) * 61), (t * 2 + p) * 61);
    }
    scene.own.features = F;
  }
  return { features: scene.own.features, frames, words };
}

async function generate() {
  if (run || !S?.ctx) return;
  const own = S, ctl = (run = new AbortController());
  buttons();
  try {
    for (const m of needed()) if (!m.it && !(await inCache(m))) m.state = 'absent';   // the browser dropped the files: ask again
    if (missing().length) return tell();
    const mine = await compile();
    if (!mine) return;
    progress('Preparing…', 0);
    if (needed().some((m) => !m.it)) await startModels();
    const engine = MODELS.motion.it, speech = await speechOf(own, ctl.signal);
    if (ctl.signal.aborted) return;
    const seed = Math.max(0, Math.floor(+$('seed').value || 0)), began = performance.now();
    const m = await engine.generate({ plan: mine.plan, scene: { speech }, seed, signal: ctl.signal }, onBlock);
    if (ctl.signal.aborted || S !== own) return;
    const low = (p, f) => mine.plan.posture_hard[f * 2 + p] === 2;
    Object.assign(mine, { motion: m, seats: seatBlocks(m, low), seed });
    S.source = 'here';
    mode('read');
    seek(0);
    await show();
    progress(null);
    $('size').textContent = `Done in ${((performance.now() - began) / 1000).toFixed(0)} s${engine.info?.backend === 'webgpu' ? ' on your GPU' : engine.info ? ' on your processor' : ''}.`;
  } catch (e) {
    if (e.name !== 'AbortError') { console.error(e); progress(null); $('check').className = 'check-line bad'; $('check').textContent = `The motion could not be generated: ${e.message}`; }
  } finally {
    run = null;
    if (ctl.signal.aborted) progress(null);
    buttons();
  }
}
const STAGES = { legs: ['Lower bodies', 0, 0.4], feet: ['Feet and balance', 0.4, 0.45], upper: ['Upper bodies', 0.45, 1] };
function onBlock({ stage, done, total }) { if (run) { const [name, a, b] = STAGES[stage]; progress(`${name}: ${done} of ${total}`, a + (b - a) * done / total); } }

$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(promptText); } catch {
    const t = make('textarea', { value: promptText }); document.body.append(t); t.select(); document.execCommand('copy'); t.remove();
  }
  $('copy').textContent = 'Copied'; setTimeout(() => { $('copy').textContent = 'Copy the prompt'; }, 1600);
});
$('show-prompt').addEventListener('click', () => { const h = ($('prompt').hidden = !$('prompt').hidden); $('show-prompt').textContent = h ? 'Show it' : 'Hide it'; $('show-prompt').setAttribute('aria-expanded', !h); });
$('change').addEventListener('click', () => { mode('edit'); $('script-json').scrollTop = 0; });
$('back').addEventListener('click', () => (checked?.ok && !$('restore').hidden && S.source === 'paper' ? compile().catch(console.error) : mode('read')));   // a changed script shows its own list
let typing = 0;
$('script-json').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => check().catch(console.error), 300); });
$('restore').addEventListener('click', () => { $('script-json').value = format(ours().script); S.mine = null; if (S.own) return compile().catch(console.error); S.source = 'paper'; check().then(show).catch(console.error); });
$('own-edit').addEventListener('click', writeOwn);
$('compile').addEventListener('click', () => compile().catch((e) => { console.error(e); $('check').className = 'check-line bad'; $('check').textContent = `The script could not be compiled: ${e.message}`; }));
$('generate').addEventListener('click', generate);
$('download').addEventListener('click', download);
$('cancel').addEventListener('click', () => { stopLoad?.abort(); cancelRun(); });

// ------------------------------------------------------------------ playback
let line = null, drawn = null, visible = true;
const redraw = () => { drawn = null; };
function frame() {
  requestAnimationFrame(frame);
  if (!S || !visible) return;
  const t = clock.now();
  if (!(S.source === 'here' && !S.mine?.motion)) stage?.render(t);
  if (t === drawn) return;
  drawn = t;
  map.draw(t); timeline.draw(t); lines.draw(t); words.draw(t);
  $('time').textContent = `${clockText(t)} / ${clockText(S.data.seconds)}`;
  $('timeline').setAttribute('aria-valuenow', t.toFixed(1));
  const l = $('subs').checked ? S.data.lines.find((x) => t >= x.t0 - 0.05 && t <= x.t1 + 0.35) : null;
  if (l !== line) { line = l; $('subtitle').replaceChildren(...(l ? [make('span', {}, make('b', { className: `p${l.who}b`, textContent: `${S.data.persons[l.who]}:` }), l.text)] : [])); }
}
clock.addEventListener('state', () => {
  $('play-icon').setAttribute('d', clock.playing ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M8 5v14l11-7z');
  $('play').setAttribute('aria-label', clock.playing ? 'Pause' : 'Play');
  $('sound').hidden = !clock.silent;
  redraw();
});
const withSound = () => { clock.seek(0); clock.play().catch(console.error); };
$('sound').addEventListener('click', withSound);
$('play').addEventListener('click', () => clock.toggle());
$('subs').addEventListener('change', redraw);
$('names').addEventListener('change', (e) => { if (stage) { stage.labels = e.target.checked; stage.dirty = true; } });
$('reset').addEventListener('click', () => stage?.resetCamera());
$('full').addEventListener('click', () => (document.fullscreenElement ? document.exitFullscreen() : $('view').requestFullscreen?.()));
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || $('play').disabled || e.target.closest?.('input, textarea, summary, pre')) return;
  if (e.key === ' ' && !e.target.closest?.('button, a')) { e.preventDefault(); clock.toggle(); }
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.target.closest?.('[role=tab], .strip')) { e.preventDefault(); seek(clock.now() + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 / 30 : 2)); }
});
new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe($('app'));   // nothing is drawn off screen

// ------------------------------------------------------------------ start
async function start() {
  const { scenes } = await get(new URL('index.json', ASSETS), 'json');
  let group = null;
  const mineCard = make('button', { type: 'button', className: 'card own-card', onclick: () => openOwn().catch(console.error) }, make('span', {}, make('b', { textContent: 'Your own dialogue' }), make('small', { textContent: 'write it and voice it' })));
  mineCard.dataset.id = 'own';
  for (const s of scenes) {
    if (s.group !== group) $('strip').append(make('h3', { textContent: (group = s.group) }));
    const c = make('button', { type: 'button', className: 'card', innerHTML: pathThumb(s.paths_cm) }), small = make('small', { textContent: `${clockText(s.seconds)} · ` });
    small.append(s.live ? make('em', { textContent: 'try it' }) : s.tags[0]);
    c.append(make('span', {}, make('b', { textContent: s.title }), small));
    c.dataset.id = s.id;
    c.addEventListener('click', () => open(s.id, s.live ? 0 : s.variants - 1, s.live ? 'paper' : 'both'));
    $('strip').append(c);
  }
  $('strip').append(mineCard);                       // our examples first, the visitor's own dialogue last
  const go = async (auto) => {
    if (location.hash === '#own') return openOwn();
    const [id, v] = location.hash.slice(1).split('/'), s = scenes.find((x) => x.id === id) ?? scenes[0];
    const k = v && s.variants > 1 ? (await get(new URL(`scenes/${s.id}/scene.json`, ASSETS), 'json')).variants.findIndex((x) => x.id === v) : 0;
    return open(s.id, k, 'paper', auto);
  };
  addEventListener('hashchange', () => go(false));
  await go(true);
}
if (parent !== window) {
  const post = () => parent.postMessage({ type: 'demo-height', height: Math.ceil($('app').getBoundingClientRect().height) }, '*');
  new ResizeObserver(post).observe($('app'));
  addEventListener('load', post);
}
get(new URL('../engine/assets/files.json', import.meta.url), 'json').then(async (list) => {   // the list of files only, not the files
  for (const [m, l] of [[MODELS.motion, list], [MODELS.speech, list.speech]]) if (l) {
    Object.assign(m, { version: l.version, files: Object.keys(l.files).filter((f) => !/fp16/.test(f)) });
    m.bytes = m.files.reduce((sum, f) => sum + l.files[f], 0);
    if (m.state === 'absent' && (await inCache(m))) m.state = 'cached';
  }
}).catch(console.warn).finally(() => tell());
start().catch((e) => { console.error(e); message('The list of scenes could not be loaded. If you opened the file directly, serve the folder over HTTP instead (see the README).'); });
requestAnimationFrame(frame);
