// Reads an LLM's answer and says, in words that can go back to the LLM, what is wrong with it.
import { AREA, compile, KNEE_TRIGGER, parseHand, thighDistance } from './compiler.mjs';
import { fixed } from './num.mjs';
import { FPS } from './scene.mjs';
import { KINDS, SCRIPT_SCHEMA } from './schema.mjs';

/** Every rule, for display.  level error: the script is rejected; warning: the compiler copes, but look at it. */
export const checks = [
  { id: 'json', level: 'error', title: 'Valid JSON', description: 'The answer contains one JSON object. Code fences and text around it are ignored.' },
  { id: 'shape', level: 'error', title: 'Script structure', description: 'The object has "reasoning" (text) and a non-empty list "actions".' },
  { id: 'required', level: 'error', title: 'Required fields', description: 'Every action has an integer id, who, type and a start time t0.' },
  { id: 'values', level: 'error', title: 'Allowed values', description: 'Fields have the right type, and choices such as type, speed, posture or contact kind come from the fixed lists.' },
  { id: 'time', level: 'error', title: 'Inside the scene', description: 'Every action starts before the scene ends.' },
  { id: 'target', level: 'error', title: 'Complete targets', description: 'A move says where to: next to the partner, a point (X, Y), an offset (dX, dY) or away. Turns, postures and contacts carry their own value.' },
  { id: 'hands', level: 'error', title: 'Hand notation', description: 'Hands read like "A:R->hand": person A or B, L or R, touching the partner\'s hand or body.' },
  { id: 'ids', level: 'warning', title: 'Unique ids', description: 'Each action has its own id, so that remarks can point to it.' },
  { id: 'clamp', level: 'warning', title: 'Times are clamped', description: 'The first 0.35 s hold the start pose, an action ends after it starts, and nothing lasts beyond the end of the scene. Other times are moved.' },
  { id: 'line', level: 'warning', title: 'Known dialogue line', description: 'The line an action is tied to exists.' },
  { id: 'area', level: 'warning', title: 'On the stage', description: `Points lie within ${AREA} m of the centre of the map; points outside are pulled back to the edge.` },
  { id: 'reach', level: 'warning', title: 'Contacts within reach', description: 'When hands meet, the two people stand at a distance recorded for that kind of contact, and use the hand on the near side. If they are too far apart, the compiler walks one of them in.' },
  { id: 'speed', level: 'warning', title: 'Walkable moves', description: 'A move with an arrival time needs at most a brisk walk; faster moves arrive late.' },
  { id: 'seats', level: 'warning', title: 'Stand up before walking', description: 'A seated person stands up before they walk. The compiler adds a missing stand-up or delays the move.' },
  { id: 'space', level: 'warning', title: 'Room for two bodies', description: 'People keep about half a metre apart unless they hug, and seated knees do not cross. The compiler pushes them apart where needed.' },
];

/** The outermost JSON value in a text: a fenced block first, then the first balanced {...} or [...] that parses. */
function extractJson(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const spots = [...src.matchAll(/```[\w-]*\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
  spots.push(src);
  let failure = null;
  for (const s of spots) {
    for (let i = 0; i < s.length; i++) {
      if (s[i] !== '{' && s[i] !== '[') continue;
      const end = balancedEnd(s, i), piece = s.slice(i, end < 0 ? undefined : end);
      let plausible = false;
      for (const candidate of [piece, looseJson(piece)]) {
        try {
          const value = JSON.parse(candidate);
          if (Array.isArray(value) ? value.some((a) => a?.type) : 'actions' in value) return { value, loose: candidate !== piece };
          plausible = true;
          failure ??= { message: 'found JSON, but no "actions" list in it' };
        } catch (e) {
          if (/"actions"|"who"/.test(piece)) {
            failure = { message: end < 0 ? 'the JSON is cut off: a bracket is never closed' : `the JSON does not parse (${e.message})` };
          }
        }
      }
      if (end < 0) break;
      if (plausible || !failure) i = end - 1;
    }
  }
  return { failure: failure?.message ?? 'no JSON object found in the answer' };
}

function balancedEnd(s, i) {
  let depth = 0, quoted = false;
  for (; i < s.length; i++) {
    if (quoted) { if (s[i] === '\\') i++; else if (s[i] === '"') quoted = false; }
    else if (s[i] === '"') quoted = true;
    else if (s[i] === '{' || s[i] === '[') depth++;
    else if ((s[i] === '}' || s[i] === ']') && --depth === 0) return i + 1;
  }
  return -1;
}

/** drops // comments and trailing commas outside strings */
const looseJson = (s) => s.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|,(?=\s*[}\]])/g, (m) => (m[0] === '"' ? m : ''));

const TYPES = {
  integer: [Number.isInteger, 'a whole number'], number: [Number.isFinite, 'a number'], null: [(v) => v === null, 'null'],
  string: [(v) => typeof v === 'string', 'a text'], array: [Array.isArray, 'a list'],
  object: [(v) => v !== null && typeof v === 'object' && !Array.isArray(v), 'an object'],
};
const show = (v) => { const s = JSON.stringify(v) ?? 'nothing'; return s.length > 60 ? `${s.slice(0, 57)}...` : s; };

/** the action's fields against the JSON schema */
function checkFields(value, schema, path, add) {
  const types = [schema.type].flat();
  if (!types.some((t) => TYPES[t][0](value))) {
    add('values', path, `must be ${types.filter((t) => t !== 'null').map((t) => TYPES[t][1]).join(' or ')}, not ${show(value)}`);
    return;
  }
  if (schema.enum && !schema.enum.includes(value)) add('values', path, `must be one of ${schema.enum.join(', ')}; got ${show(value)}`);
  if (schema.items) value.forEach((v, i) => checkFields(v, schema.items, `${path}[${i}]`, add));
  for (const [k, s] of Object.entries(schema.properties ?? {})) if (k in value) checkFields(value[k], s, `${path}.${k}`, add);
}

/** LLMs often write null for a field they do not use; that means the same as leaving it out */
function dropNulls(v) {
  if (Array.isArray(v)) return v.map(dropNulls);
  if (v === null || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, dropNulls(x)]));
}

const TARGET_NEEDS = { point: ['X', 'Y'], offset: ['dX', 'dY'], away: ['dist'], partner: ['dist'] };

function checkAction(a, path, scene, error, warning) {
  const { duration } = scene, lines = scene.dialogue?.length ?? 0;
  if (Number.isFinite(a.t0)) {
    if (a.t0 > duration - 0.2) error('time', `${path}.t0`, `starts at ${a.t0} s, but the scene ends at ${fixed(duration, 1)} s`);
    else if (a.t0 < 0.35) warning('clamp', `${path}.t0`, `starts at ${a.t0} s; the start pose is held, so it begins at 0.35 s`);
    if (Number.isFinite(a.t1)) {
      if (a.t1 <= a.t0) warning('clamp', `${path}.t1`, `ends at ${a.t1} s, before it starts (t0 = ${a.t0} s); it lasts 0.2 s`);
      else if (a.t1 > duration + 0.05) warning('clamp', `${path}.t1`, `ends at ${a.t1} s; it is cut at the end of the scene, ${fixed(duration, 1)} s`);
    }
  }
  if (Number.isInteger(a.line) && (a.line < 0 || a.line >= lines)) {
    warning('line', `${path}.line`, `there is no dialogue line ${a.line}` + (lines ? ` (lines are 0 to ${lines - 1})` : ''));
  }
  const offStage = (x, y, p) => {
    if (Math.abs(x) > AREA || Math.abs(y) > AREA) warning('area', p, `(${x}, ${y}) is outside the stage, which reaches ${AREA} m from the centre`);
  };
  if (a.type === 'move') {
    const t = a.target;
    if (!t) error('target', path, 'a move needs a target, e.g. {"mode": "partner", "dist": 1.0, "side": "front"}');
    else if (!t.mode) {
      if (t.dX === undefined && t.dY === undefined) error('target', `${path}.target`, 'mode is missing (partner, point, offset or away)');
      else warning('target', `${path}.target`, 'mode is missing; dX and dY are read as an offset');
    } else if (TARGET_NEEDS[t.mode]) {
      const missing = TARGET_NEEDS[t.mode].filter((k) => t[k] === undefined);
      if (t.mode === 'point' && missing.length) error('target', `${path}.target`, `mode "point" also needs ${missing.join(' and ')}`);
      else if (missing.length === TARGET_NEEDS[t.mode].length) {
        if (t.mode === 'offset') error('target', `${path}.target`, 'mode "offset" also needs dX or dY');
        else warning('target', `${path}.target`, `mode "${t.mode}" without dist; 1 m is used`);
      }
      if (t.mode === 'point') offStage(t.X, t.Y, `${path}.target`);
    }
  }
  if (a.type === 'turn') {
    if (a.facing === undefined) warning('target', path, 'a turn without facing turns to the partner');
    if (a.facing === 'travel') error('target', `${path}.facing`, 'a turn faces partner, away, point, angle or keep, not travel');
    if (a.facing === 'angle' && a.angle_deg === undefined) error('target', path, 'facing "angle" also needs angle_deg');
    if (a.facing === 'point' && (a.X === undefined || a.Y === undefined)) {
      if (a.target?.X === undefined || a.target?.Y === undefined) error('target', path, 'facing "point" also needs X and Y');
      else warning('target', path, 'write X and Y in the action itself, not in target; as written, the person turns to the centre of the map');
    }
  }
  if (a.type === 'posture' && a.posture === undefined) error('target', path, 'posture is missing (stand, sit or low)');
  if (a.type === 'contact') {
    if (a.kind === undefined) error('target', path, `kind is missing (${KINDS.join(', ')})`);
    if (Array.isArray(a.hands)) {
      a.hands.forEach((h, i) => {
        if (typeof h === 'string' && !parseHand(h)) error('hands', `${path}.hands[${i}]`, `${show(h)} is not a hand; write it like "A:R->hand" or "B:L->body"`);
      });
    }
  }
}

/** which rule a remark of the compiler belongs to */
const rule = (s) => (/too fast/.test(s) ? 'speed' : /^contact|hand|for contact/.test(s) ? 'reach' : /stands? up|standing up/.test(s) ? 'seats' : 'space');

/**
 * text: the LLM's answer (or an already parsed script).  Returns {ok, script, errors, warnings, plan};
 * errors and warnings are [{check, path, message}].  When the script is usable it is also compiled (with `seed`), and
 * the compiler's remarks become warnings; `plan` is that result.  Pass {simulate: false} to skip this.
 */
export function validate(text, scene, { seed = 0, simulate = true } = {}) {
  const errors = [], warnings = [];
  const error = (check, path, message) => errors.push({ check, path, message });
  const warning = (check, path, message) => warnings.push({ check, path, message });
  const fail = () => ({ ok: false, script: null, errors, warnings, plan: null });

  let value = text;
  if (typeof text === 'string') {
    const found = extractJson(text);
    if (found.failure) { error('json', 'answer', found.failure); return fail(); }
    value = found.value;
    if (found.loose) warning('json', 'answer', 'comments or trailing commas were removed from the JSON');
  }
  if (Array.isArray(value)) {
    value = { reasoning: '', actions: value };
    warning('shape', 'answer', 'is a bare list; it is read as the list of actions');
  }
  if (!value || !Array.isArray(value.actions)) { error('shape', 'actions', 'must be a list of actions'); return fail(); }
  if (typeof value.reasoning !== 'string') warning('shape', 'reasoning', 'is missing; it does not affect the motion');
  if (!value.actions.length) error('shape', 'actions', 'the list is empty; write at least one action');

  const schema = SCRIPT_SCHEMA.properties.actions.items;
  const actions = value.actions.map(dropNulls), seen = new Set();
  actions.forEach((a, i) => {
    const path = `actions[${i}]` + (Number.isInteger(a?.id) ? ` (id ${a.id})` : ''), before = errors.length;
    if (!TYPES.object[0](a)) { error('values', path, `must be an object, not ${show(a)}`); return; }
    for (const k of schema.required) if (a[k] === undefined) error('required', path, `${k} is missing`);
    checkFields(a, schema, path, error);
    if (a.id !== undefined && seen.has(a.id)) warning('ids', path, `id ${a.id} is used twice`);
    seen.add(a.id);
    if (errors.length === before) checkAction(a, path, scene, error, warning);
  });

  const script = { reasoning: typeof value.reasoning === 'string' ? value.reasoning : '', actions };
  if (errors.length) return { ok: false, script, errors, warnings, plan: null };
  let plan = null;
  if (simulate) {
    plan = compile(script, scene, { seed });
    for (const s of [...plan.diag.warn, ...plan.diag.auto]) warning(rule(s), 'compiler', s);
    for (const c of plan.diag.contacts) {
      if (!c.ok && !plan.diag.warn.some((s) => s.startsWith(`contact ${c.id} `))) {
        warning('reach', 'compiler', `contact ${c.id} (${c.kind}) starts at ${fixed(c.dist, 2)} m; `
          + `${fixed(c.range[0], 2)}-${fixed(c.range[1], 2)} m is usual`);
      }
    }
  }
  return { ok: true, script, errors, warnings, plan };
}

// contact distance (pelvis to pelvis, m) recorded for body contacts of both, hand to hand, and one-sided touches
const RANGE = { hug: [0.21, 0.89], hand: [0.53, 1.34], touch: [0.49, 0.91] };

/** Share of a plan's frames that break a physical limit (the paper's plan metric); every value should be near 0. */
export function physicalChecks(plan) {
  const { T, root_xz: r, heading: q, posture_hard: post, contact: con } = plan, SEED = 10;
  const count = { interpenetration: 0, overspeed: 0, turn_rate: 0, contact_too_far: 0, seated_and_moving: 0, acceleration: 0,
    contact_range: 0, knees: 0, any: 0 };
  const xz = (f, k) => [r[(2 * f + k) * 2], r[(2 * f + k) * 2 + 1]];
  const yaw = (f, k) => 2 * Math.atan2(q[(2 * f + k) * 4 + 2], q[(2 * f + k) * 4]);
  for (let f = SEED; f < T; f++) {
    const p = [xz(f, 0), xz(f, 1)], gap = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]);
    const c = (k, col) => con[(2 * f + k) * 4 + col] === 1, body = (k) => c(k, 1) || c(k, 3), hand = (k) => c(k, 0) || c(k, 2);
    const v = [], a = [], w = [];
    for (let k = 0; k < 2; k++) {
      const p1 = xz(f - 1, k), p2 = xz(f - 2, k), turn = yaw(f, k) - yaw(f - 1, k);
      v.push(Math.hypot(p[k][0] - p1[0], p[k][1] - p1[1]) * FPS);
      a.push(Math.hypot(p[k][0] - 2 * p1[0] + p2[0], p[k][1] - 2 * p1[1] + p2[1]) * FPS * FPS);
      w.push((Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) * FPS * 180) / Math.PI);
    }
    const hug = body(0) && body(1), hands = hand(0) || hand(1);
    const [lo, hi] = hug ? RANGE.hug : hand(0) && hand(1) ? RANGE.hand : RANGE.touch;
    const seat = (k) => post[2 * f + k] === 1;
    const map = (k) => [p[k][0], -p[k][1]], deg = (k) => 180 - (yaw(f, k) * 180) / Math.PI;
    const hit = {
      interpenetration: (gap < 0.3 && !hug) || gap < 0.15, overspeed: Math.max(...v) > 1.5, turn_rate: Math.max(...w) > 360,
      contact_too_far: hands && gap > 1.3, seated_and_moving: (seat(0) && v[0] > 0.3) || (seat(1) && v[1] > 0.3),
      acceleration: Math.max(...a) > 5, contact_range: (hands || body(0) || body(1)) && (gap < lo || gap > hi),
      knees: seat(0) && seat(1) && thighDistance(map(0), deg(0), map(1), deg(1)) < KNEE_TRIGGER,
    };
    hit.any = Object.values(hit).some(Boolean);
    for (const k in hit) if (hit[k]) count[k]++;
  }
  return Object.fromEntries(Object.entries(count).map(([k, n]) => [k, n / Math.max(1, T - SEED)]));
}

