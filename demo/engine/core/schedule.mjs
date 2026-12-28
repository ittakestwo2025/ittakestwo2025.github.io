// The two samplers: ancestral DDPM steps for the legs, DDIM steps with eta 1 for the upper body. Both predict x0.
export class Schedule {
  constructor({ timesteps, alphas_cumprod }) { this.t = timesteps; this.a = alphas_cumprod; }

  /** out = one DDPM step from noise level index i; noise may be null at the last step. */
  ddpm(i, x0, x, noise) {
    const t = this.t[i], prev = t - 1, at = this.a[t], ap = prev >= 0 ? this.a[prev] : 1, cur = at / ap, b = 1 - cur;
    const c0 = (Math.sqrt(ap) * b) / (1 - at), c1 = (Math.sqrt(cur) * (1 - ap)) / (1 - at), sd = t > 0 ? Math.sqrt(Math.max(((1 - ap) / (1 - at)) * b, 1e-20)) : 0;
    for (let k = 0; k < x.length; k++) x[k] = c0 * x0[k] + c1 * x[k] + (sd ? sd * noise[k] : 0);
  }

  ddim(i, x0, x, noise) {
    const at = this.a[this.t[i]], ap = i + 1 < this.t.length ? this.a[this.t[i + 1]] : 1;
    const sd = Math.sqrt(((1 - ap) / (1 - at)) * (1 - at / ap)), c0 = Math.sqrt(ap), dir = Math.sqrt(Math.max(1 - ap - sd * sd, 0)), sa = Math.sqrt(at), sb = Math.sqrt(1 - at);
    for (let k = 0; k < x.length; k++) x[k] = c0 * x0[k] + dir * ((x[k] - sa * x0[k]) / sb) + sd * noise[k];
  }
}
