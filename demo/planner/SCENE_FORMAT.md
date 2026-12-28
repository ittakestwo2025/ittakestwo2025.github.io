# Scene, script and plan formats

`index.mjs` works on plain JavaScript objects. Nothing here needs a server.

## Scene (input of `buildPrompt`, `validate`, `compile`)

```jsonc
{
  "seq": "blue-mug",                 // optional, only copied into the plan
  "relationship": "siblings",        // the next four are shown to the LLM when present
  "emotion": "tense, then warm",
  "scenario": "One or two sentences of context.",
  "setting": "Where it happens, what stands where.",
  "characters": [                    // exactly two; index 0 is person A, index 1 is person B
    {"name": "Nora", "description": "optional"},
    {"name": "Tom",  "description": "optional"}
  ],
  "duration": 47.63,                 // seconds; required. The plan has round(duration * 30) frames
  "dialogue": [                      // sorted by t0; may be empty
    {"who": 1, "text": "Nora?", "t0": 1.5, "t1": 3.26,      // who: 0 = A, 1 = B; seconds
     "loudness": "",                 // optional audio cue: "loud", "soft" or ""
     "rate": 4.0,                    // optional: words per second     (computed from text and times if absent)
     "pause_before_s": 1.5}          // optional: silence before it, s (computed from the times if absent)
  ],
  "start": { ... },                  // required, see below
  "direction": "Tom sits down when ..."   // optional director's note, a string or a list of strings
}
```

Other keys (`title`, `id`, `persons`, `voice`, `intent`, `category` ...) are allowed and never reach the prompt, with
one exception: `category` is shown when `source` is present and is not `"synthetic"`.
`loudness` compares a line with the median line of the same speaker: more than 4 dB above is `loud`, more than 4 dB
below is `soft`. `audioLoudness(scene, [samplesA, samplesB], sampleRate)` computes it from audio.

### `start`: where the two people are at t = 0

Any one of these forms:

| Form | Example |
|---|---|
| explicit, map frame | `{"pos": [[0, -1.75], [0, 1.75]], "heading": [0, 180], "posture": [0, 0]}` |
| description | `{"relation": "face_to_face", "distance_m": 3.5, "posture": ["stand", "stand"]}`; relation: `face_to_face`, `side_by_side`, `a_behind_b`, `b_behind_a`, `apart_unaware` |
| captured, world frame | `{"root_xz": [[x, z], [x, z]], "heading_deg": [a, b], "posture": [0, 1]}` |
| recorded layout | `{"layout": {"relation": "L_shape", "posture": ["sit", "stand"], "distance": 1.2, "seed": 0}}`; needs `await loadStartPool()` first |

Posture is `stand` / `sit` / `low` or 0 / 1 / 2. `startState(scene)` returns the explicit form of any of them.

**Map frame** (what the LLM reads and writes): the stage from above, metres, X right, Y up. Heading in degrees:
0 = up, 90 = right, 180 = down, -90 = left. **World frame** (plan and generator): Y-up, x = X, z = -Y.

## Script (what the LLM returns)

`{"reasoning": "...", "actions": [ ... ]}`. The rules are in `checks`; the full JSON schema is `SCRIPT_SCHEMA`.

## Plan (output of `compile`)

| Field | Type, shape | Meaning |
|---|---|---|
| `fps`, `T` | 30, frames | |
| `persons` | 2 strings | `scene.persons`, or the characters' names |
| `root_xz` | Float32Array `T*2*2` | pelvis path, world x and z, metres; index `(t*2 + person)*2 + axis` |
| `heading` | Float32Array `T*2*4` | quaternion wxyz about +y that turns +z to the facing; w >= 0 |
| `posture_hard` | Int8Array `T*2` | 0 stand, 1 sit, 2 low |
| `contact` | Uint8Array `T*2*4` | left hand to partner's hand, left to body, right to hand, right to body |
| `seed_posture` | Int8Array 2 | posture at t = 0 (the generator picks its still seed pose from it) |
| `seed_static` | 0 or 1 | 1: start from a still seed pose; 0 only for `root_xz` starts |
| `diag` | object | compiler report: `warn`, `auto` (moves it added), `contacts` (distance and reach), `moves`, `min_gap`, `script` (as compiled) |
| `map` | `{pos, heading}` | Float64Arrays `T*2*2` and `T*2` (degrees) in the map frame, for drawing |

## Seed

`compile(script, scene, {seed})` adds small unscripted steps, gaze drift and sway from a seeded random generator. The
same seed always gives the same plan. The paper's plans use the index of the critic round that was kept as the seed; an example
that should reproduce its published plan must carry that number (the `final_round` of its planning run).
