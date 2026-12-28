// Views of a plan: a top-down map, a timeline that is also the seek bar, and timed lists (transcript, script in words).
const COL = ['#859ab9', '#d3988a'], INK = ['#4a6690', '#a4553f'];
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
export const clockText = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

// ------------------------------------------------------------------ from the planner's objects to what the views draw
const POSTURE = ['stand', 'sit', 'low'], LANES = ['L→hand', 'L→body', 'R→hand', 'R→body'];

/** planner/ plan -> {fps, xz_cm, yaw_deg, posture spans, contact spans}, the form scene.json stores. */
export function planView(plan, step = 3) {
  const T = plan.T ?? plan.root_xz.length / 4, n = Math.ceil(T / step), s = (f) => +(f / plan.fps).toFixed(2);
  const spans = (on, f) => { for (let a = 0; a < T; a++) if (on(a)) { let b = a; while (b < T && on(b)) b++; f(s(a), s(b)); a = b; } };
  const v = { fps: plan.fps / step, xz_cm: [[], []], yaw_deg: [[], []], posture: [], contact: [] };
  for (let p = 0; p < 2; p++) {
    for (let i = 0; i < n; i++) {
      const k = i * step * 2 + p, h = k * 4;
      v.xz_cm[p].push([plan.root_xz[k * 2] * 100, plan.root_xz[k * 2 + 1] * 100]);
      v.yaw_deg[p].push(2 * Math.atan2(plan.heading[h + 2], plan.heading[h]) * 180 / Math.PI);
    }
    for (const c of [1, 2]) spans((f) => plan.posture_hard[f * 2 + p] === c, (a, b) => v.posture.push([p, POSTURE[c], a, b]));
    for (let c = 0; c < 4; c++) spans((f) => plan.contact[(f * 2 + p) * 4 + c] > 0, (a, b) => v.contact.push([p, LANES[c], a, b]));
  }
  return v;
}

const num = (v) => String(+(+(v ?? 0)).toFixed(1) || 0);
/** One action of a script as a phrase whose subject is the acting person (as describe() in tools/export_scenes.py). */
function describe(a, names) {
  const other = names[a.who === 'A' ? 1 : 0], pace = { slow: ' slowly', fast: ' quickly' }[a.speed] ?? '';
  const side = { front: `in front of ${other}`, left: `at ${other}'s left side`, right: `at ${other}'s right side`, behind: `behind ${other}` };
  if (a.type === 'move') {
    const t = a.target ?? {};
    const s = t.mode === 'partner' ? `walks${pace} to ${num(t.dist ?? 1)} m ${side[t.side ?? 'front']}` : t.mode === 'point' ? `walks${pace} to (${num(t.X)}, ${num(t.Y)})`
      : t.mode === 'offset' ? `steps${pace} by (${num(t.dX)}, ${num(t.dY)}) m` : `walks away${pace} until ${num(t.dist ?? 3)} m from ${other}`;
    return s + (a.facing === 'partner' ? `, facing ${other}` : '');
  }
  if (a.type === 'turn') return { partner: `turns to ${other}`, away: `turns away from ${other}`, point: `turns to face (${num(a.X)}, ${num(a.Y)})`, angle: `turns to heading ${num(a.angle_deg)}°` }[a.facing] ?? 'turns';
  if (a.type === 'posture') return { sit: 'sits down', stand: 'stands up', low: 'crouches down' }[a.posture];
  if (a.type === 'follow') return `follows ${other}, ${num(a.dist ?? 1)} m ${a.side === 'behind' ? 'behind' : `at the ${a.side ?? 'left'}`}`;
  return { handshake: `shakes hands with ${other}`, hug: `hugs ${other}`, high_five: `high-fives ${other}`, pat: `pats ${other}`, hold_hands: `holds hands with ${other}`,
    pull_by_hand: `pulls ${other} by the hand`, pass_object: `hands something to ${other}`, touch_arm: `touches ${other}'s arm` }[a.kind];
}

export const scriptView = (script, names) => [...script.actions].sort((a, b) => a.t0 - b.t0)
  .map((a) => ({ who: 'AB'.indexOf(a.who), type: a.type, t0: a.t0, t1: a.t1 ?? a.t0 + (a.type === 'posture' || a.type === 'turn' ? 1.2 : 1.5), text: describe(a, names) }));

/** The same actions for a reader who has no map in mind: coordinates and angles become "2.9 m away from Dani", read off the plan. */
export function readable(items, plan, names) {
  const n = plan.xz_cm[0].length, k = (t) => Math.min(n - 1, Math.max(0, Math.round(t * plan.fps))), at = (p, t) => plan.xz_cm[p][k(t)].map((v) => v / 100);
  return items.map((a) => {
    const other = names[1 - a.who];
    let text = a.text, m;
    if ((m = text.match(/^(?:walks|steps)( slowly| quickly)? (?:to|by) \([^)]*\)(?: m)?(.*)$/))) {
      const A = at(a.who, a.t0), B = at(a.who, a.t1), q = at(1 - a.who, a.t1), d = Math.hypot(B[0] - A[0], B[1] - A[1]);   // against where the other is at the end, who may walk too
      const gain = Math.hypot(B[0] - q[0], B[1] - q[1]) - Math.hypot(A[0] - q[0], A[1] - q[1]);
      const way = gain < -0.5 * d ? ` towards ${other}` : gain > 0.5 * d ? ` away from ${other}` : d < 1 ? ' to the side' : ' across the room';
      text = d < 0.15 ? 'shifts on the spot' : `${d < 1 ? 'steps' : 'walks'}${m[1] ?? ''} ${d.toFixed(1)} m${way}${m[2]}`;
    } else if ((m = text.match(/^turns to (?:face \(([-\d.]+), ([-\d.]+)\)|heading ([-\d.]+)°)/))) {   // map: X right, Y up; plan: x right, z down; a heading is the yaw
      const A = at(a.who, a.t0), o = at(1 - a.who, a.t0), yaw = m[3] * Math.PI / 180, to = m[3] != null ? [Math.sin(yaw), Math.cos(yaw)] : [m[1] - A[0], -m[2] - A[1]];
      const c = (to[0] * (o[0] - A[0]) + to[1] * (o[1] - A[1])) / (Math.hypot(...to) * Math.hypot(o[0] - A[0], o[1] - A[1]) || 1);
      text = c > 0.8 ? `turns to ${other}` : c < -0.3 ? `turns away from ${other}` : 'turns to the side';
    } else text = text.replace(/^walks away( slowly| quickly)? until ([\d.]+) m from (.*?)(, facing .*)?$/, (_, pace, d, who, end) => `walks${pace ?? ''} away, to ${d} m from ${who}${end ?? ''}`);
    return { ...a, text };
  });
}

// ------------------------------------------------------------------ the map
export class PlanMap {
  constructor(canvas) { this.c = canvas; this.x = canvas.getContext('2d'); new ResizeObserver(() => this.fit()).observe(canvas); }

  /** actual(p, t) -> [x, z] of the generated pelvis, or null. */
  set(plan, seats, actual) { Object.assign(this, { plan, seats, actual }); this.fit(); }

  fit() {
    const r = Math.min(window.devicePixelRatio || 1, 2), w = this.c.clientWidth, h = this.c.clientHeight;
    if (!this.plan || !w || !h) return;
    this.c.width = w * r; this.c.height = h * r; this.r = r; this.w = w; this.h = h;
    let [x0, x1, z0, z1] = [1e9, -1e9, 1e9, -1e9];
    for (const p of this.plan.xz_cm) for (const [x, z] of p) { x0 = Math.min(x0, x / 100); x1 = Math.max(x1, x / 100); z0 = Math.min(z0, z / 100); z1 = Math.max(z1, z / 100); }
    const m = 0.7, s = Math.min(w / Math.max(x1 - x0 + 2 * m, 3), h / Math.max(z1 - z0 + 2 * m, 3));
    this.s = s; this.ox = w / 2 - (x0 + x1) / 2 * s; this.oz = h / 2 - (z0 + z1) / 2 * s;
    this.draw(this.t ?? 0);
  }

  draw(t) {
    this.t = t;
    if (!this.plan || !this.w) return;
    const { x: g, plan: P, s, ox, oz, w, h } = this, X = (v) => ox + v * s, Z = (v) => oz + v * s, R = 8;
    g.setTransform(this.r, 0, 0, this.r, 0, 0);
    g.clearRect(0, 0, w, h);
    g.lineWidth = 1; g.strokeStyle = '#e4e4e4'; g.beginPath();
    for (let k = Math.ceil(-ox / s); k <= (w - ox) / s; k++) { g.moveTo(Math.round(X(k)) + 0.5, 0); g.lineTo(Math.round(X(k)) + 0.5, h); }
    for (let k = Math.ceil(-oz / s); k <= (h - oz) / s; k++) { g.moveTo(0, Math.round(Z(k)) + 0.5); g.lineTo(w, Math.round(Z(k)) + 0.5); }
    g.stroke();
    for (const [x, z, yaw, sw, sd, , t0, t1] of this.seats) {
      if (t < t0 || t > t1) continue;
      g.save(); g.translate(X(x), Z(z)); g.rotate(-yaw); g.fillStyle = '#dcdad5'; g.fillRect(-sw * s / 2, -sd * s / 2, sw * s, sd * s); g.restore();
    }
    const n = P.xz_cm[0].length, i = Math.min(Math.max(t * P.fps, 0), n - 1), f = Math.floor(i), u = i - f, e = Math.min(f + 1, n - 1);
    const at = (p) => [0, 1].map((c) => (P.xz_cm[p][f][c] * (1 - u) + P.xz_cm[p][e][c] * u) / 100), now = [at(0), at(1)];
    g.lineJoin = g.lineCap = 'round';
    for (let p = 0; p < 2; p++) {
      const line = (b, width, alpha) => {
        g.globalAlpha = alpha; g.lineWidth = width; g.strokeStyle = COL[p]; g.beginPath();
        for (let k = 0; k <= b; k++) g.lineTo(X(P.xz_cm[p][k][0] / 100), Z(P.xz_cm[p][k][1] / 100));
        if (b === f) g.lineTo(X(now[p][0]), Z(now[p][1]));
        g.stroke(); g.globalAlpha = 1;
      };
      line(n - 1, 4, 0.3);
      line(f, 2.5, 1);
    }
    if (P.contact.some(([, , a, b]) => t >= a && t <= b)) { g.strokeStyle = '#3f9b62'; g.lineWidth = 3; g.beginPath(); now.forEach((q) => g.lineTo(X(q[0]), Z(q[1]))); g.stroke(); }
    for (let p = 0; p < 2; p++) {
      const [x, z] = now[p];
      let d = P.yaw_deg[p][e] - P.yaw_deg[p][f]; d -= Math.round(d / 360) * 360;
      const yaw = (P.yaw_deg[p][f] + d * u) * Math.PI / 180, a = Math.atan2(Math.cos(yaw), Math.sin(yaw));
      g.fillStyle = COL[p]; g.globalAlpha = 0.35; g.beginPath(); g.moveTo(X(x), Z(z)); g.arc(X(x), Z(z), 22, a - 0.5, a + 0.5); g.fill(); g.globalAlpha = 1;
      g.fillStyle = INK[p]; g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.beginPath(); g.arc(X(x), Z(z), R, 0, 7); g.fill(); g.stroke();
      g.fillStyle = '#fff'; g.font = '600 10px "Noto Sans", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('AB'[p], X(x), Z(z) + 0.5);
      const r = this.actual?.(p, t);
      if (r) { g.strokeStyle = '#222'; g.lineWidth = 1.2; g.beginPath(); g.arc(X(r[0]), Z(r[1]), R + 3, 0, 7); g.stroke(); }
    }
    g.fillStyle = '#666'; g.strokeStyle = '#666'; g.lineWidth = 1.2; g.font = '10px "Noto Sans", sans-serif'; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.beginPath(); g.moveTo(8, h - 11); g.lineTo(8, h - 8); g.lineTo(8 + s, h - 8); g.lineTo(8 + s, h - 11); g.stroke(); g.fillText('1 m', 12 + s, h - 6);
  }
}

// ------------------------------------------------------------------ the timeline
export class Timeline {
  /** root: an element; seek(t) is called on click, drag and tap. */
  constructor(root, seek) {
    this.root = root;
    root.classList.add('timeline');
    const drag = (e) => { const r = this.track.getBoundingClientRect(); seek(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * this.seconds); };
    root.addEventListener('pointerdown', (e) => { if (e.button !== 0 || !this.track) return; this.held = true; root.setPointerCapture(e.pointerId); drag(e); });
    root.addEventListener('pointermove', (e) => { if (this.held) drag(e); });
    for (const n of ['pointerup', 'pointercancel']) root.addEventListener(n, () => { this.held = false; });
  }

  /** lines and script: [{who, t0, t1, text}]; plan: as scene.json stores it. */
  set({ seconds, persons, lines, script, plan }) {
    this.seconds = seconds;
    const names = el('div', 'tl-names'), track = el('div', 'tl-track');
    this.track = track;
    const lane = (label) => {
      const pair = el('div', 'tl-group');
      names.append(el('div', 'tl-name', label)); track.append(pair);
      return [0, 1].map(() => { const l = el('div', 'tl-lane'); pair.append(l); return l; });
    };
    const bar = (lanes, p, a, b, cls, title, text) => {
      const t0 = Math.max(0, a), t1 = Math.min(seconds, b);
      if (t1 <= t0) return;
      const e = el('div', `tl-bar p${p} ${cls}`, text);
      e.style.left = `${t0 / seconds * 100}%`; e.style.width = `${(t1 - t0) / seconds * 100}%`; e.title = title;
      lanes[p].append(e);
    };
    const [speech, acts, post, cont] = ['Speech', 'Script', 'Posture', 'Contact'].map(lane);
    for (const l of lines) bar(speech, l.who, l.t0, l.t1, 'speech', `${persons[l.who]}: ${l.text}`);
    for (const a of script) bar(acts, a.who, a.t0, a.t1, 'action', `${persons[a.who]} ${a.text}`);
    for (const [p, kind, a, b] of plan.posture) bar(post, p, a, b, kind, `${persons[p]}: ${kind === 'sit' ? 'sitting' : 'low (crouch or bend)'}`, kind);
    for (const [p, what, a, b] of plan.contact) bar(cont, p, a, b, 'contact', `${persons[p]}: ${what[0] === 'L' ? 'left' : 'right'} hand on the partner's ${what.split('→')[1]}`);
    this.cursor = el('div', 'tl-cursor');
    track.append(this.cursor);
    this.root.replaceChildren(names, track);
  }

  draw(t) { if (this.cursor) this.cursor.style.left = `${Math.min(1, t / this.seconds) * 100}%`; }
}

// ------------------------------------------------------------------ timed lists
export class TimedList {
  constructor(root, seek, empty = '') { this.root = root; this.seek = seek; this.empty = empty; this.items = []; }

  /** items: [{who, t0, t1, text}] */
  set(items, persons, join = ' ') {
    this.items = items.map((a) => {
      const b = el('button', `act p${a.who}`), body = el('span', 'act-text');
      b.type = 'button';
      body.append(el('span', 'act-who', persons[a.who]), `${join}${a.text}`);
      b.append(el('span', 'act-time', clockText(Math.max(0, a.t0))), body);
      b.addEventListener('click', () => this.seek(Math.max(0, a.t0 - 0.2)));
      return { b, a, on: false };
    });
    this.root.replaceChildren(...(this.items.length ? this.items.map((i) => i.b) : [el('p', 'muted', this.empty)]));
    this.root.scrollTop = 0;
  }

  draw(t) {
    let hit = null;
    for (const i of this.items) {
      const on = t >= i.a.t0 && t <= i.a.t1;
      if (on !== i.on) { i.on = on; i.b.classList.toggle('on', on); if (on) hit = i.b; }
    }
    if (hit) this.root.scrollTo({ top: hit.offsetTop - this.root.clientHeight / 2 + hit.offsetHeight / 2, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
}

/** The script as a reader sees it: every spoken line, and under it what the two people do from there on. */
export class ScriptList extends TimedList {
  show(actions, lines, persons) {
    this.items = [];
    const rows = [], button = (a, cls, ...kids) => { const b = el('button', cls); b.type = 'button'; b.append(...kids); b.addEventListener('click', () => this.seek(Math.max(0, a.t0 - 0.2))); this.items.push({ b, a, on: false }); return b; };
    const step = (a) => rows.push(button(a, `act do p${a.who}`, el('span', 'act-time', clockText(Math.max(0, a.t0))), (() => { const s = el('span', 'act-text'); s.append(el('span', 'act-who', persons[a.who]), ` ${a.text}`); return s; })()));
    const left = [...actions].sort((a, b) => a.t0 - b.t0), until = (t) => { while (left.length && left[0].t0 < t) step(left.shift()); };
    if (left.length && lines.length && left[0].t0 < lines[0].t0) rows.push(el('p', 'cue-start', 'Before the first line'));
    lines.forEach((l) => {
      until(l.t0);
      const b = button(l, `cue p${l.who}`, el('span', 'cue-text', `“${l.text}”`));
      b.title = `${persons[l.who]}: ${l.text}`; b.prepend(el('b', '', persons[l.who]));
      rows.push(b);
    });
    until(Infinity);
    this.root.replaceChildren(...rows, ...(actions.length ? [] : [el('p', 'muted', this.empty)]));
    this.root.scrollTop = 0;
  }
}

/** The small map on a scene's card. */
export function pathThumb(paths) {
  const pts = paths.flat(), xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]), W = 60, H = 44, m = 8;
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs), s = Math.min((W - 2 * m) / Math.max(x1 - x0, 150), (H - 2 * m) / Math.max(z1 - z0, 120));
  const f = ([x, z]) => [(W / 2 + (x - (x0 + x1) / 2) * s).toFixed(1), (H / 2 + (z - (z0 + z1) / 2) * s).toFixed(1)];
  const one = (p, k) => `<polyline points="${p.map((q) => f(q).join()).join(' ')}" fill="none" stroke="${COL[k]}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" opacity=".7"/><circle cx="${f(p.at(-1))[0]}" cy="${f(p.at(-1))[1]}" r="4.5" fill="${INK[k]}"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">${paths.map(one).join('')}</svg>`;
}
