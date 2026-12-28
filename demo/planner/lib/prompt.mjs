// The text a visitor pastes into an LLM.
import { fixed, norm, pyFloat } from './num.mjs';
import { startState, timedLines } from './scene.mjs';
import { RULES, SYSTEM } from './rules.mjs';
import { SCRIPT_SCHEMA } from './schema.mjs';

const POSTURE = ['standing', 'sitting', 'crouching / low'];

function sceneText(scene) {
  const start = startState(scene), out = [];
  for (const k of ['relationship', 'emotion', 'category', 'scenario', 'setting']) {
    if (k === 'category' && (!scene.source || scene.source === 'synthetic')) continue;   // it would give the staging away
    if (scene[k]) out.push(`${k}: ${scene[k]}`);
  }
  scene.characters.forEach((c, k) => out.push(`person ${'AB'[k]}: ${c.name}${c.description ? ` -- ${c.description}` : ''}`));
  out.push(`duration: ${fixed(scene.duration, 1)} s`);
  for (let k = 0; k < 2; k++) {
    const [x, y] = start.pos[k];
    out.push(`start ${'AB'[k]}: at (X=${fixed(x, 2)}, Y=${fixed(y, 2)}), heading ${fixed(start.heading[k], 0)} deg, `
      + POSTURE[start.posture[k]]);
  }
  const [a, b] = start.pos;
  out.push(`start distance between them: ${fixed(norm(a[0] - b[0], a[1] - b[1]), 2)} m`);
  out.push('dialogue (line index, start-end seconds, speaker, [audio cues], text):');
  const lines = timedLines(scene);
  lines.forEach((u, i) => {
    const cues = [u.loudness, `${pyFloat(u.rate)} words/s`,
      u.pause_before_s >= 1.5 ? `after ${pyFloat(u.pause_before_s)} s silence` : ''].filter(Boolean);
    out.push(`  L${i} ${fixed(u.t0, 1)}-${fixed(u.t1, 1)} ${'AB'[u.who]}: [${cues.join(', ')}] ${u.text}`);
  });
  if (!lines.length) out.push('  (no speech detected)');
  const notes = [scene.direction ?? []].flat().filter(Boolean);
  if (notes.length) {
    out.push("DIRECTOR'S NOTES (must follow; they override the staging principles where they conflict):");
    notes.forEach((x) => out.push(`- ${x}`));
  }
  return out.join('\n');
}

/** The user prompt of the paper's director, without the output instructions. */
export const directorPrompt = (scene) => `${RULES}\nSCENE\n${sceneText(scene)}\n\nWrite the blocking for both people as an `
  + 'action script. Ground every action in the scene, the dialogue timing or the audio cues; keep the reasoning short.';

const OUTPUT = 'OUTPUT FORMAT\nAnswer with one JSON object and nothing else: no text before or after it, no comments. '
  + 'Leave out the optional fields an action does not use. The object must match this JSON schema:\n';

/** One self-contained text: role, rules, scene, output format. */
export const buildPrompt = (scene) => `${SYSTEM}\n\n${directorPrompt(scene)}\n\n${OUTPUT}${JSON.stringify(SCRIPT_SCHEMA)}`;

/** The follow-up to paste back into the same chat when the answer did not pass. */
export function repairPrompt(errors, warnings = []) {
  const list = (xs) => xs.map((e) => `- ${e.path}: ${e.message}`).join('\n');
  return `Your action script cannot be used yet. Fix these problems:\n${list(errors)}\n`
    + (warnings.length ? `\nAlso consider these remarks:\n${list(warnings)}\n` : '')
    + '\nKeep everything else, including the ids of the other actions. '
    + 'Answer with the full corrected JSON object only ({"reasoning": ..., "actions": [...]}).';
}
