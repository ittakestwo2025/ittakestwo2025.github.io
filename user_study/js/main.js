// The archive of the user study: replays example trials with the 3D view of the demo page. Nothing is stored or sent.
import { loadBody, Stage } from '../../demo/js/stage.js';
import { parseMotion } from '../../demo/js/motion.js';
import { Clock } from '../../demo/js/clock.js';
import { clockText } from '../../demo/js/plan.js';
import { TEXT } from './text.js';
import { drawPlan } from './plan-view.js';

const $ = (id) => document.getElementById(id), ASSETS = new URL('../assets/', import.meta.url);
const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const get = async (url, as) => { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`); return r[as](); };
const clock = new Clock();
let lang = 'en', trial = null, stage = null, turn = 0, drawn = null, line = null, visible = true;
const redraw = () => { drawn = null; line = undefined; };
const body = loadBody(new URL('../../demo/assets/', import.meta.url)).then((b) => { try { stage = new Stage($('stage'), b, { labels: false }); } catch (e) { console.warn('No WebGL:', e.message); } });

async function open(id) {
  const own = ++turn, dir = new URL(`${id}/`, ASSETS);
  $('play').disabled = true; $('message').hidden = false; $('message').textContent = 'Loading…';
  for (const b of $('trials').children) b.setAttribute('aria-pressed', b.dataset.id === id);
  try {
    const t = await get(new URL('trial.json', dir), 'json');
    const items = t.kind === 'motion' ? await Promise.all([t.left, t.right].map(async (s) => ({ motion: parseMotion(await get(new URL(s.motion, dir), 'arrayBuffer')), seats: s.seats }))) : [];
    await body;
    if (own !== turn) return;
    await clock.load(new URL('audio.m4a', dir), t.seconds);
    if (own !== turn) return;
    trial = t;
    speed();
    $('view-motion').hidden = $('reset').hidden = t.kind !== 'motion';
    $('view-plan').hidden = $('legend').hidden = t.kind !== 'plan';
    $('seek').max = t.seconds;
    if (items.length && stage) { stage.resize(); stage.show(items); }
    $('message').hidden = !(items.length && !stage);
    $('message').textContent = 'The animations need WebGL, which this browser does not provide or has switched off.';
    $('play').disabled = false;
    reveal(false); words();
  } catch (e) {
    if (own !== turn) return;
    console.error(e);
    $('message').textContent = 'This trial could not be loaded. Check the connection and choose it again.';
  }
}

const legend = (T) => T.legend.map(([a, b]) => make('li', {}, make('b', { textContent: a }), `${lang === 'zh' ? '：' : ': '}${b}`));
function words() {                                    // everything that exists in both languages
  const T = TEXT[lang];
  for (const e of [$('trial'), $('consent'), $('how'), $('demographics'), $('s-consent'), $('s-how'), $('s-demo')]) e.lang = lang === 'zh' ? 'zh-CN' : 'en';
  for (const b of document.querySelectorAll('[data-lang]')) b.setAttribute('aria-pressed', b.dataset.lang === lang);
  $('s-consent').textContent = T.consentTitle; $('s-how').textContent = T.instructions; $('s-demo').textContent = T.demoTitle;
  $('consent').replaceChildren(make('h3', { textContent: T.title }), make('p', { textContent: T.interest }), make('h3', { textContent: T.whatYouDo }), make('p', { textContent: T.what }), make('ul', {}, ...T.points.map((x) => make('li', { textContent: x }))), make('h3', { textContent: T.consentTitle }), ...T.consent.map((x) => make('p', { textContent: x })));
  $('how').replaceChildren(make('p', { textContent: T.what }), make('ul', {}, ...T.how.map((x) => make('li', { textContent: x }))), make('h3', { textContent: T.howToRead }), make('ul', { className: 'legend' }, ...legend(T)), make('p', { textContent: T.starts }), make('p', { textContent: T.attention.motion }), make('p', { textContent: T.attention.plan }));
  $('demographics').replaceChildren(make('legend', { className: 'sr', textContent: 'Optional questions, switched off' }), ...T.demographics.map(([label, options]) => make('label', { className: 'demo-q' }, label, make('select', {}, make('option', { textContent: '—' }), ...options.map((o) => make('option', { textContent: o }))))));
  if (!trial) return;
  $('task').textContent = T.task[trial.kind];
  $('background-label').textContent = T.background; $('background').textContent = trial.context[lang];
  [...document.querySelectorAll('.sides span')].forEach((e, i) => { e.textContent = T.sideHead[i]; });
  $('legend').replaceChildren(...legend(T));
  const motion = trial.kind === 'motion', qs = motion ? T.questions : T.statements, answers = motion ? T.side : T.scale.map((s, i) => `${i + 1} ${s}`);
  $('questions').replaceChildren(make('legend', { className: 'sr', textContent: 'Questions of this trial, switched off' }), ...qs.map((q) => make('div', { className: `q${motion ? '' : ' scale'}` }, make('p', { textContent: q }), make('div', {}, ...answers.map((a) => make('button', { type: 'button', textContent: a }))))));
  redraw();
}

function reveal(on) {
  const m = trial.kind === 'motion';
  $('key').hidden = !on; $('reveal').setAttribute('aria-expanded', on);
  $('reveal').textContent = on ? 'Hide the answer' : m ? 'Show which is which' : 'Show where the plan comes from';
  $('key').textContent = !on ? '' : m ? `Left: ${trial.left.label}. Right: ${trial.right.label}.` : 'This plan comes from our planner.';
}
const speed = () => { clock.audio.defaultPlaybackRate = clock.audio.playbackRate = +$('speed').value; };

function frame() {
  requestAnimationFrame(frame);
  if (!trial || !visible) return;
  const t = clock.now(), m = trial.kind === 'motion';
  if (m) stage?.render(t);
  if (t === drawn) return;
  drawn = t;
  const l = trial.lines.find((x) => t >= x.t0 && t < x.t1) ?? null;
  if (!m) drawPlan($('plan'), trial, t, l?.who);
  $('seek').value = t;
  $('time').textContent = `${clockText(t)} / ${clockText(trial.seconds)}`;
  if (l !== line) { line = l; $('subtitle').className = `subtitle ${l ? `p${l.who}b` : ''}`; $('subtitle').replaceChildren(...(l ? [make('b', { textContent: l[lang] }), l[lang === 'en' ? 'zh' : 'en']] : [])); }
}

clock.addEventListener('state', () => {
  $('play-icon').setAttribute('d', clock.playing ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M8 5v14l11-7z');
  $('play').setAttribute('aria-label', clock.playing ? 'Pause' : 'Play');
});
$('play').addEventListener('click', () => clock.toggle());
$('seek').addEventListener('input', (e) => { clock.seek(+e.target.value); drawn = null; });
$('speed').addEventListener('change', speed);
$('reset').addEventListener('click', () => stage?.resetCamera());
$('reveal').addEventListener('click', () => trial && reveal($('key').hidden));
for (const b of document.querySelectorAll('[data-lang]')) b.addEventListener('click', () => { lang = b.dataset.lang; words(); });
new ResizeObserver(redraw).observe($('trial'));
new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe($('trial'));

words();
get(new URL('index.json', ASSETS), 'json').then(({ trials }) => {
  const count = {};
  for (const t of trials) {
    const n = (count[t.kind] = (count[t.kind] ?? 0) + 1), b = make('button', { type: 'button', className: 'pill', textContent: `${t.kind === 'motion' ? 'Motion' : 'Plan'} ${n}: ${t.title}`, onclick: () => open(t.id) });
    b.dataset.id = t.id;
    $('trials').append(b);
  }
  requestAnimationFrame(frame);
  return open(trials[0].id);
}).catch((e) => { console.error(e); $('message').textContent = 'The trials could not be loaded. If you opened the file directly, serve the folder over HTTP instead (see the README).'; });
