// What an action script may contain (JSON Schema), and the default hands of each contact kind.
export const KINDS = ["handshake", "hug", "high_five", "pat", "hold_hands", "pull_by_hand", "pass_object", "touch_arm"];
export const POSTURES = ["stand", "sit", "low"];

// I = the initiator (`who`), P = the partner
export const DEFAULT_HANDS = {
  "handshake": [
    "I:R->hand",
    "P:R->hand"
  ],
  "hug": [
    "I:L->body",
    "I:R->body",
    "P:L->body",
    "P:R->body"
  ],
  "high_five": [
    "I:R->hand",
    "P:R->hand"
  ],
  "pat": [
    "I:R->body"
  ],
  "hold_hands": [
    "I:R->hand",
    "P:L->hand"
  ],
  "pull_by_hand": [
    "I:R->hand",
    "P:R->hand"
  ],
  "pass_object": [
    "I:R->hand",
    "P:R->hand"
  ],
  "touch_arm": [
    "I:R->body"
  ]
};

export const SCRIPT_SCHEMA = {
  "type": "object",
  "required": [
    "reasoning",
    "actions"
  ],
  "properties": {
    "reasoning": {
      "type": "string",
      "description": "brief staging rationale (<= 120 words)"
    },
    "actions": {
      "type": "array",
      "items": {
        "type": "object",
        "required": [
          "id",
          "who",
          "type",
          "t0"
        ],
        "properties": {
          "id": {
            "type": "integer"
          },
          "who": {
            "type": "string",
            "enum": [
              "A",
              "B"
            ]
          },
          "type": {
            "type": "string",
            "enum": [
              "move",
              "turn",
              "posture",
              "contact",
              "follow"
            ]
          },
          "t0": {
            "type": "number",
            "description": "start time (s)"
          },
          "t1": {
            "type": [
              "number",
              "null"
            ],
            "description": "end time (s): arrival for move, end for contact / follow"
          },
          "line": {
            "type": [
              "integer",
              "null"
            ],
            "description": "dialogue line index this action is tied to"
          },
          "target": {
            "type": "object",
            "properties": {
              "mode": {
                "type": "string",
                "enum": [
                  "partner",
                  "point",
                  "offset",
                  "away"
                ]
              },
              "dist": {
                "type": "number"
              },
              "side": {
                "type": "string",
                "enum": [
                  "front",
                  "left",
                  "right",
                  "behind"
                ]
              },
              "X": {
                "type": "number"
              },
              "Y": {
                "type": "number"
              },
              "dX": {
                "type": "number"
              },
              "dY": {
                "type": "number"
              }
            }
          },
          "speed": {
            "type": "string",
            "enum": [
              "slow",
              "normal",
              "fast"
            ]
          },
          "facing": {
            "type": "string",
            "enum": [
              "travel",
              "partner",
              "keep",
              "away",
              "point",
              "angle"
            ]
          },
          "angle_deg": {
            "type": "number",
            "description": "map heading for turn / move facing=angle"
          },
          "X": {
            "type": "number"
          },
          "Y": {
            "type": "number"
          },
          "posture": {
            "type": "string",
            "enum": [
              "stand",
              "sit",
              "low"
            ]
          },
          "kind": {
            "type": "string",
            "enum": [
              "handshake",
              "hug",
              "high_five",
              "pat",
              "hold_hands",
              "pull_by_hand",
              "pass_object",
              "touch_arm"
            ]
          },
          "hands": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "dist": {
            "type": "number"
          },
          "side": {
            "type": "string",
            "enum": [
              "front",
              "left",
              "right",
              "behind"
            ]
          },
          "note": {
            "type": "string"
          }
        }
      }
    }
  }
};
