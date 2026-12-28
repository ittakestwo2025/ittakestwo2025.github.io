// The 3D view: one canvas, one or more synchronised views (variants side by side), one orbit camera for all of them.
import * as THREE from '../vendor/three/three.module.min.js';
import { OrbitControls } from '../vendor/three/OrbitControls.js';
import { samplePose, cameraTrack } from './motion.js';

const RIG = 4;                                       // the orbit rig's nominal distance; each view scales it to its framing
const FOV = 30;

export async function loadBody(base) {
  const [skel, buf] = await Promise.all([
    fetch(new URL('skeleton.json', base)).then(ok).then((r) => r.json()),
    fetch(new URL('mannequin.bin', base)).then(ok).then((r) => r.arrayBuffer()),
  ]);
  const hl = new DataView(buf).getUint32(4, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl)));
  const V = head.verts, pad = (n) => n + ((4 - (n % 4)) % 4);
  let at = 8 + hl;
  const take = (T, n) => { const a = new T(buf, at, n); at += pad(a.byteLength); return a; };
  const pos = take(Int16Array, V * 3), nor = take(Int8Array, V * 3), part = take(Uint8Array, V), jt = take(Uint8Array, V * 4), wt = take(Uint8Array, V * 4), idx = take(Uint16Array, head.tris * 3);
  const g = new THREE.BufferGeometry(), p = new Float32Array(V * 3);
  for (let i = 0; i < p.length; i++) p[i] = pos[i] * head.scale;
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3, true));
  g.setAttribute('skinIndex', new THREE.BufferAttribute(jt, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(wt, 4, true));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return { skel, geometry: g, part };
}
const ok = (r) => { if (!r.ok) throw new Error(`${r.url}: HTTP ${r.status}`); return r; };

function tinted(body, color) {                       // cloth in the person's colour, skin a lighter and shoes a darker tint
  const base = new THREE.Color(color), skin = base.clone().lerp(new THREE.Color('#ffffff'), 0.42), shoe = base.clone().multiplyScalar(0.4);
  const c = new Float32Array(body.part.length * 3);
  body.part.forEach((k, i) => (k === 1 ? skin : k === 2 ? shoe : base).toArray(c, i * 3));
  const g = new THREE.BufferGeometry();
  for (const n of ['position', 'normal', 'skinIndex', 'skinWeight']) g.setAttribute(n, body.geometry.getAttribute(n));
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  g.setIndex(body.geometry.getIndex());
  return g;
}

function floor() {
  const m = new THREE.ShaderMaterial({
    uniforms: { center: { value: new THREE.Vector2() } },
    vertexShader: 'varying vec2 w; void main(){ vec4 p = modelMatrix * vec4(position, 1.0); w = p.xz; gl_Position = projectionMatrix * viewMatrix * p; }',
    fragmentShader: `varying vec2 w; uniform vec2 center;
      void main(){ vec2 g = abs(fract(w / 0.5 - 0.5) - 0.5) * 0.5, d = fwidth(w);
        vec2 l = clamp((0.005 + d * 0.5 - g) / max(d, 1e-5), 0.0, 1.0) * clamp(0.010 / max(d, 1e-5), 0.25, 1.0);
        float a = max(l.x, l.y) * (1.0 - smoothstep(3.0, 8.0, distance(w, center)));
        gl_FragColor = vec4(mix(vec3(1.0), vec3(0.768), a), 1.0); }`,
  });
  const f = new THREE.Mesh(new THREE.PlaneGeometry(80, 80).rotateX(-Math.PI / 2), m);
  f.position.y = -0.002;
  return f;
}

class View {
  constructor(body, colors) {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#ffffff');
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 100);
    this.floor = floor();
    const sh = new THREE.Mesh(new THREE.PlaneGeometry(80, 80).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: 0.2, color: '#1c2430' }));
    sh.receiveShadow = true;
    this.key = new THREE.DirectionalLight('#ffffff', 2.2);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.radius = 5;
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.015;
    this.back = new THREE.DirectionalLight('#ffffff', 0.5);
    this.scene.add(this.floor, sh, this.key, this.key.target, this.back, this.back.target, new THREE.HemisphereLight(new THREE.Color('#f2f0ec').multiplyScalar(0.55), new THREE.Color('#ffffff').multiplyScalar(0.9), Math.PI));
    this.people = colors.map((c) => {
      const bones = body.skel.names.map((n) => { const b = new THREE.Bone(); b.name = n; return b; });
      const inv = [];
      body.skel.parents.forEach((p, j) => {
        const r = body.skel.rest[j], q = p < 0 ? [0, 0, 0] : body.skel.rest[p];
        bones[j].position.set(r[0] - q[0], r[1] - q[1], r[2] - q[2]);
        if (p >= 0) bones[p].add(bones[j]);
        inv.push(new THREE.Matrix4().makeTranslation(-r[0], -r[1], -r[2]));
      });
      const mesh = new THREE.SkinnedMesh(tinted(body, c), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.68, metalness: 0 }));
      mesh.frustumCulled = false;
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.add(bones[0]);
      mesh.bind(new THREE.Skeleton(bones, inv), new THREE.Matrix4());
      this.scene.add(mesh);
      return { mesh, bones, pose: null };
    });
    this.seats = new THREE.Group();
    this.scene.add(this.seats);
    this.target = new THREE.Vector3();
    this.size = [1, 1];
  }

  setMotion(m, seats = []) {
    this.motion = m;
    this.track = cameraTrack(m);
    this.map = m.names.map((n) => this.people[0].bones.findIndex((b) => b.name === n));
    this.people.forEach((p) => { p.pose = null; });
    this.seats.children.forEach((s) => { s.geometry.dispose(); s.material.dispose(); });
    this.seats.clear();
    for (const [x, z, yaw, w, d, h, t0, t1] of seats) {
      const s = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color: '#d9d8d4', roughness: 0.8, transparent: true }));
      s.position.set(x, h / 2, z);
      s.rotation.y = yaw;
      s.castShadow = s.receiveShadow = true;
      s.userData = { t0, t1 };
      this.seats.add(s);
    }
  }

  setTime(t) {
    const m = this.motion;
    this.people.forEach((p, k) => {
      p.pose = samplePose(m, k, t, p.pose);
      p.bones[0].position.fromArray(p.pose.root);
      this.map.forEach((b, j) => p.bones[b].quaternion.fromArray(p.pose.quat, j * 4));
    });
    for (const s of this.seats.children) {
      const a = Math.min(1, Math.max(0, Math.min((t - s.userData.t0) / 0.3, (s.userData.t1 - t) / 0.3)));
      s.visible = a > 0.01;
      s.material.opacity = a;
      s.castShadow = a > 0.6;
    }
    const x = Math.min(Math.max(t * m.fps, 0), m.frames - 1), f = Math.floor(x), g = Math.min(f + 1, m.frames - 1), w = x - f, L = (a) => a[f] * (1 - w) + a[g] * w;
    this.target.set(L(this.track.x), 0.86, L(this.track.z));
    this.half = L(this.track.half);
  }

  place(rig, orbit, w, h, free, top) {                // the rig's orbit, scaled so that both people fit the left `free` px below `top`
    const cam = this.camera, tv = Math.tan(FOV * Math.PI / 360);
    const need = Math.max(1.2 / tv * h / (h - top), (this.half + 0.1) / (tv * free / h) + 0.4);
    cam.aspect = w / h;
    if (free < w || top) cam.setViewOffset(w, h, (w - free) / 2, -top / 2, w, h); else cam.clearViewOffset();
    cam.position.copy(rig.position).sub(orbit).multiplyScalar(need / RIG).add(orbit).add(this.target);
    if (cam.position.y < 0.06) cam.position.y = 0.06;
    cam.lookAt(this.target.x + orbit.x, this.target.y + orbit.y, this.target.z + orbit.z);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    this.floor.material.uniforms.center.value.set(this.target.x, this.target.z);
    const r = Math.max(2.6, this.half + 1.4), s = this.key.shadow.camera;
    if (s.right !== r) { s.left = s.bottom = -r; s.right = s.top = r; s.near = 0.5; s.far = 24; s.updateProjectionMatrix(); }
    this.key.target.position.set(this.target.x, 0.6, this.target.z);
    this.key.position.copy(this.key.target.position).addScaledVector(KEY, 10);
    this.back.target.position.copy(this.key.target.position);
    this.back.position.copy(this.key.target.position).addScaledVector(BACK, 10);
  }

  head(k, v) {                                       // a point just above person k's head
    const p = this.people[k];
    p.bones[15].getWorldPosition(v);
    v.y += 0.30;
    return v;
  }
}
const KEY = new THREE.Vector3(0.304, 0.848, 0.434).normalize(), BACK = new THREE.Vector3(-0.497, 0.5, -0.709).normalize();

export class Stage {
  /** el: a positioned element the canvas fills. Throws when WebGL is not available. */
  constructor(el, body, { colors = ['#859ab9', '#d3988a'], labels = true } = {}) {
    this.el = el; this.body = body; this.colors = colors; this.labels = labels;
    this.reserve = this.reserveTop = 0;               // px on the right and at the top kept free of people (for the map)
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setClearColor('#ffffff');
    this.renderer.setScissorTest(true);
    el.prepend(this.renderer.domElement);
    this.rig = new THREE.PerspectiveCamera(FOV, 1, 0.05, 100);
    this.controls = new OrbitControls(this.rig, this.renderer.domElement);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.12, minDistance: 1.1, maxDistance: 14, maxPolarAngle: Math.PI / 2 - 0.02, zoomSpeed: 0.8, enableZoom: false });
    el.addEventListener('pointerdown', () => { this.controls.enableZoom = true; });          // the wheel zooms only after a click
    el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') this.controls.enableZoom = false; });
    this.renderer.domElement.style.touchAction = 'pan-y';                 // one finger may still scroll the page vertically
    this.controls.addEventListener('change', () => { this.dirty = true; });
    this.views = []; this.pool = []; this.tags = [];
    this.overlay = Object.assign(document.createElement('div'), { className: 'stage-overlay' });
    el.append(this.overlay);
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
  }

  /** items: [{motion, seats, caption, names}] shown next to each other. */
  show(items, { keepCamera = false } = {}) {
    while (this.pool.length < items.length) this.pool.push(new View(this.body, this.colors));
    this.views = this.pool.slice(0, items.length);
    this.overlay.replaceChildren();
    this.tags = items.map((it, i) => {
      this.views[i].setMotion(it.motion, it.seats);
      const cap = Object.assign(document.createElement('div'), { className: 'stage-caption', textContent: it.caption ?? '' });
      cap.hidden = !it.caption;
      const names = (it.names ?? []).map((n, k) => { const e = Object.assign(document.createElement('div'), { className: `stage-name p${k}`, textContent: n }); this.overlay.append(e); return e; });
      this.overlay.append(cap);
      return { cap, names };
    });
    if (!keepCamera) this.resetCamera();
    if (!items.length) { this.renderer.setViewport(0, 0, this.w, this.h); this.renderer.setScissor(0, 0, this.w, this.h); this.renderer.clear(); }
    this.dirty = true;
  }

  resetCamera() {
    if (!this.views.length) return;
    const az = this.views[0].track.azimuth, el = 0.2;
    this.controls.target.set(0, 0, 0);
    this.rig.position.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(RIG);
    this.controls.update();
    this.dirty = true;
  }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.w = w; this.h = h;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.dirty = true;
  }

  render(t) {
    this.controls.update();
    if (!this.views.length || (!this.dirty && t === this.last)) return;
    this.dirty = false; this.last = t;
    const n = this.views.length, W = n > 1 ? this.w - this.reserve : this.w, wide = W > this.h * 0.95, cols = n === 1 ? 1 : n === 2 ? (wide ? 2 : 1) : 2, rows = Math.ceil(n / cols);
    const cw = W / cols, ch = this.h / rows, v = new THREE.Vector3();
    this.renderer.setViewport(0, 0, this.w, this.h);
    this.renderer.setScissor(0, 0, this.w, this.h);
    this.renderer.clear();
    this.views.forEach((view, i) => {
      const x = (i % cols) * cw, y = Math.floor(i / cols) * ch;
      view.setTime(t);
      view.place(this.rig, this.controls.target, cw, ch, n > 1 ? cw : cw - this.reserve, n > 1 ? 0 : this.reserveTop);
      this.renderer.setViewport(x, this.h - y - ch, cw, ch);
      this.renderer.setScissor(x, this.h - y - ch, cw, ch);
      this.renderer.render(view.scene, view.camera);
      const tag = this.tags[i];
      tag.cap.style.transform = `translate(${x + cw / 2}px, ${y + ch - 8}px) translate(-50%, -100%)`;
      tag.names.forEach((e, k) => {
        view.head(k, v).project(view.camera);
        const px = x + (v.x + 1) / 2 * cw, py = y + (1 - v.y) / 2 * ch, vis = this.labels && v.z < 1 && px > x + 12 && px < x + cw - 12 && py > y + 8 && py < y + ch - 8;
        e.style.opacity = vis ? 1 : 0;
        e.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) translate(-50%, -100%)`;
      });
    });
  }
}
