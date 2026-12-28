// Distances (m) and sizes measured on recorded conversations.  contact: pelvis distance p10, p50, p90 per kind;
// min_gap: closest two people stand; sway: idle wobble standing / sitting / low; shift: pelvis move along the facing at a
// posture change (0 stand, 1 sit, 2 low).
export const PRIORS = {
  "contact": {
    "pass_object": [
      0.9133,
      1.0656,
      1.2895
    ],
    "hug": [
      0.2138,
      0.2407,
      0.7212
    ],
    "handshake": [
      0.8457,
      0.9398,
      1.0522
    ],
    "pull_by_hand": [
      0.5712,
      0.6888,
      0.8966
    ],
    "pat": [
      0.5124,
      0.674,
      0.8464
    ],
    "high_five": [
      0.7348,
      0.8583,
      1.0669
    ],
    "hold_hands": [
      0.5712,
      0.6888,
      0.8966
    ],
    "touch_arm": [
      0.5124,
      0.674,
      0.8464
    ]
  },
  "min_gap": 0.4778,
  "sway": [
    0.0051,
    0.0014,
    0.0031
  ],
  "shift": {
    "0,1": -0.0553,
    "1,0": 0.3117,
    "0,2": 0.0261,
    "2,0": 0.0714
  }
};
