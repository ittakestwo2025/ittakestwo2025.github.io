// The top-down drawing of the plan trials: a disc per person with a wedge where they face, a grey square under a seated
// person, a ring around the speaker, a line while the two touch, and the path of the last two seconds.
const COLORS = ['#4f7fc0', '#dd7f45'], INK = '#222222', R = 0.22;

export function drawPlan(canvas, trial, t, speaker) {
  const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2), P = trial.plan;
  if (!w) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const all = P.xz_cm.flat(), min = [0, 1].map((k) => Math.min(...all.map((p) => p[k])) / 100 - 1), max = [0, 1].map((k) => Math.max(...all.map((p) => p[k])) / 100 + 1);
  const mid = [0, 1].map((k) => (min[k] + max[k]) / 2), hx = Math.max((max[0] - min[0]) / 2, 2), hz = Math.max((max[1] - min[1]) / 2, 2), s = Math.min(w / 2 / hx, h / 2 / hz);
  const X = (x) => w / 2 + (x - mid[0]) * s, Y = (z) => h / 2 + (z - mid[1]) * s;
  const N = P.xz_cm[0].length, at = (k, time) => { const u = Math.min(Math.max(time * P.fps, 0), N - 1), i = Math.floor(u), j = Math.min(i + 1, N - 1), a = P.xz_cm[k][i], b = P.xz_cm[k][j]; return [0, 1].map((c) => (a[c] + (b[c] - a[c]) * (u - i)) / 100); };
  const yaw = (k) => { const u = Math.min(Math.max(t * P.fps, 0), N - 1), i = Math.floor(u), a = P.yaw_deg[k][i], b = P.yaw_deg[k][Math.min(i + 1, N - 1)]; return (a + (((b - a + 540) % 360) - 180) * (u - i)) * Math.PI / 180; };
  const c = canvas.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.fillStyle = '#fff'; c.fillRect(0, 0, w, h);
  c.strokeStyle = '#e3e3e3'; c.lineWidth = 1; c.beginPath();
  for (let g = Math.ceil(mid[0] - w / 2 / s); X(g) <= w; g++) { c.moveTo(X(g), 0); c.lineTo(X(g), h); }
  for (let g = Math.ceil(mid[1] - h / 2 / s); Y(g) <= h; g++) { c.moveTo(0, Y(g)); c.lineTo(w, Y(g)); }
  c.stroke();
  const now = [at(0, t), at(1, t)], state = (k) => P.posture.find((p) => p[0] === k && t >= p[2] && t < p[3])?.[1];
  for (const k of [0, 1]) {
    if (state(k) === 'sit') { c.fillStyle = '#bdbdbd'; c.fillRect(X(now[k][0] - 0.25), Y(now[k][1] - 0.25), 0.5 * s, 0.5 * s); }
    c.globalAlpha = 0.35; c.strokeStyle = COLORS[k]; c.lineWidth = 4; c.lineJoin = c.lineCap = 'round'; c.beginPath();
    for (let u = Math.max(0, t - 2), first = true; ; u = Math.min(u + 0.1, t)) { const p = at(k, u); c[first ? 'moveTo' : 'lineTo'](X(p[0]), Y(p[1])); first = false; if (u >= t) break; }
    c.stroke(); c.globalAlpha = 1;
  }
  if (P.contact.some((x) => t >= x[2] && t < x[3])) { c.strokeStyle = INK; c.lineWidth = 5; c.beginPath(); c.moveTo(X(now[0][0]), Y(now[0][1])); c.lineTo(X(now[1][0]), Y(now[1][1])); c.stroke(); }
  for (const k of [0, 1]) {
    const [x, z] = now[k], r = R * (state(k) === 'low' ? 0.75 : 1), a = yaw(k), d = [Math.sin(a), Math.cos(a)], n = [-d[1], d[0]];
    c.fillStyle = COLORS[k];
    c.beginPath(); c.arc(X(x), Y(z), r * s, 0, 7); c.fill();
    c.beginPath(); c.moveTo(X(x + d[0] * (r + 0.16)), Y(z + d[1] * (r + 0.16))); c.lineTo(X(x + n[0] * r * 0.75), Y(z + n[1] * r * 0.75)); c.lineTo(X(x - n[0] * r * 0.75), Y(z - n[1] * r * 0.75)); c.fill();
    if (speaker === k) { c.strokeStyle = INK; c.lineWidth = 3; c.beginPath(); c.arc(X(x), Y(z), (r + 0.07) * s, 0, 7); c.stroke(); }
  }
}
