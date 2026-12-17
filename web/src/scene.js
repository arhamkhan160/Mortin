// The scene: a slab of code, memories pinned to its lines, and a check that sweeps through.
// Everything is a pure function of `t` (scroll position in sections) plus idle time,
// so scrolling back plays it in reverse.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

const C = {
  dimTok: new THREE.Color('#1d2b52'),
  tok: new THREE.Color('#3a5cb8'),
  key: new THREE.Color('#5b8cff'),
  hot: new THREE.Color('#8fd3ff'),
  red: new THREE.Color('#ff3b52'),
  pin: new THREE.Color('#4f86ff'),
  lock: new THREE.Color('#a8e1ff'),
};

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (a, b, v) => { const x = clamp((v - a) / (b - a)); return x * x * (3 - 2 * x); };
const lerp = (a, b, k) => a + (b - a) * k;
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// Camera keyframes, one per page section. t = section index.
const KEYS = [
  { cam: [0, 0.3, 11.5], look: [0, 0, 0], gx: 3.6, ry: -0.6 },
  { cam: [-0.6, 0.9, 11.5], look: [0.2, 0.3, 0], gx: 3.2, ry: -0.32 },
  { cam: [0.2, -0.2, 11], look: [0.4, -0.1, 0], gx: 3.1, ry: -0.18 },
  { cam: [0, 0, 14], look: [0, 0, 0], gx: 0, ry: 0 },
  { cam: [0, 2.4, 19], look: [0, 0, 0], gx: 0, ry: 0.3 },
  { cam: [0, -0.6, 16], look: [0, 0, 0], gx: 0, ry: 0 },
];

export function createScene(canvas, { x = 0 } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#04060b'); // not setClearColor: that skips colour management inside the composer
  scene.fog = new THREE.Fog('#04060b', 12, 30);
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);

  const world = new THREE.Group();
  scene.add(world);
  const slab = new THREE.Group();
  world.add(slab);

  // ---- code lines: one instanced mesh, every token a thin bar ----
  const R = rng(7);
  const LINES = 54, LH = 0.135, TOP = (LINES * LH) / 2;
  const tokens = []; // {line, x, w, w2, y, col}
  let indent = 0;
  for (let i = 0; i < LINES; i++) {
    if (R() < 0.12 && indent > 0) indent--;
    else if (R() < 0.2 && indent < 4) indent++;
    if (R() < 0.08) continue; // blank line
    let x = -2.5 + indent * 0.3;
    const n = 1 + Math.floor(R() * 4);
    for (let k = 0; k < n; k++) {
      const w = 0.18 + R() * (k === 0 ? 0.6 : 1.1);
      if (x + w > 2.6) break;
      const col = k === 0 && R() < 0.45 ? C.key : R() < 0.12 ? C.hot : R() < 0.5 ? C.tok : C.dimTok;
      tokens.push({ line: i, x, w, w2: 0.15 + R() * 1.2, y: TOP - i * LH, col });
      x += w + 0.09;
    }
  }
  const barGeo = new THREE.BoxGeometry(1, 0.075, 0.03);
  barGeo.translate(0.5, 0, 0);
  const bars = new THREE.InstancedMesh(barGeo, new THREE.MeshBasicMaterial({ toneMapped: false }), tokens.length);
  const m4 = new THREE.Matrix4(), col = new THREE.Color();
  tokens.forEach((tk, i) => { m4.makeScale(tk.w, 1, 1).setPosition(tk.x, tk.y, 0); bars.setMatrixAt(i, m4); bars.setColorAt(i, tk.col); });
  slab.add(bars);

  // backplate + frame
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(5.8, LINES * LH + 0.8), new THREE.MeshBasicMaterial({ color: '#060b18', transparent: true, opacity: 0.85 }));
  plate.position.set(0.05, -LH / 2, -0.06);
  slab.add(plate);
  const border = new THREE.LineSegments(new THREE.EdgesGeometry(plate.geometry), new THREE.LineBasicMaterial({ color: '#2f6bff', transparent: true, opacity: 0.35 }));
  border.position.copy(plate.position);
  slab.add(border);
  // gutter ticks (line numbers)
  const gut = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.12, 0.03), new THREE.MeshBasicMaterial({ color: '#1a2a55' }), LINES);
  for (let i = 0; i < LINES; i++) { m4.makeTranslation(-2.72, TOP - i * LH, 0); gut.setMatrixAt(i, m4); }
  slab.add(gut);

  // ---- memory pins ----
  const lineFirstToken = new Map();
  tokens.forEach((tk, i) => { if (!lineFirstToken.has(tk.line)) lineFirstToken.set(tk.line, []); lineFirstToken.get(tk.line).push(i); });
  const anchorLines = [...lineFirstToken.keys()].filter((_, i) => i % 4 === 1).slice(0, 12);
  const STALE = new Set([1, 4, 6, 9, 11]);
  const pinGeo = new THREE.BoxGeometry(1.05, 0.46, 0.03);
  const pinEdge = new THREE.EdgesGeometry(pinGeo);
  const lineGeo = new THREE.BoxGeometry(1, 0.045, 0.01); lineGeo.translate(0.5, 0, 0);
  const ringGeo = new THREE.RingGeometry(0.62, 0.66, 48);
  const pins = anchorLines.map((ln, k) => {
    const idx = lineFirstToken.get(ln);
    const last = tokens[idx[idx.length - 1]];
    const side = k % 3 === 2 ? -1 : 1;
    const home = new THREE.Vector3(side > 0 ? 3.2 + (k % 2) * 0.9 : -3.6 - (k % 2) * 0.5, last.y + (R() - 0.5) * 0.25, 0.9 + R() * 1.4);
    const g = new THREE.Group();
    const face = new THREE.Mesh(pinGeo, new THREE.MeshBasicMaterial({ color: '#081230', transparent: true, opacity: 0.92 }));
    const edge = new THREE.LineSegments(pinEdge, new THREE.LineBasicMaterial({ color: C.pin.clone(), transparent: true, toneMapped: false }));
    const l1 = new THREE.Mesh(lineGeo, new THREE.MeshBasicMaterial({ color: C.pin.clone(), toneMapped: false, transparent: true }));
    l1.scale.x = 0.55; l1.position.set(-0.4, 0.07, 0.02);
    const l2 = new THREE.Mesh(lineGeo, new THREE.MeshBasicMaterial({ color: '#2a3f7a', transparent: true }));
    l2.scale.x = 0.8; l2.position.set(-0.4, -0.07, 0.02);
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: C.lock, transparent: true, opacity: 0, toneMapped: false, depthWrite: false }));
    g.add(face, edge, l1, l2, ring);
    g.position.copy(home);
    slab.add(g);
    const anchor = new THREE.Vector3(side > 0 ? last.x + last.w : -2.5, last.y, 0);
    const lg = new THREE.BufferGeometry().setFromPoints([home, anchor]);
    const link = new THREE.Line(lg, new THREE.LineBasicMaterial({ color: '#2f6bff', transparent: true, opacity: 0.5 }));
    slab.add(link);

    // fragments for stale pins
    let frags = null;
    if (STALE.has(k)) {
      const N = 42, pos = new Float32Array(N * 3), vel = [];
      for (let i = 0; i < N; i++) vel.push(new THREE.Vector3((R() - 0.5) * 2.4, (R() - 0.2) * 1.6, (R() - 0.3) * 1.8));
      const fg = new THREE.BufferGeometry(); fg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      frags = new THREE.Points(fg, new THREE.PointsMaterial({ color: C.red, size: 0.06, transparent: true, opacity: 0, toneMapped: false, depthWrite: false }));
      frags.userData.vel = vel;
      slab.add(frags);
    }
    return { k, g, face, edge, l1, ring, link, home, anchor, line: ln, idx, stale: STALE.has(k), frags, phase: R() * 6.28, seed: R() };
  });
  const keepers = pins.filter(p => !p.stale);

  // ---- the check: a scan line sweeping down the slab ----
  const scan = new THREE.Group();
  const scanCore = new THREE.Mesh(new THREE.PlaneGeometry(9, 0.025), new THREE.MeshBasicMaterial({ color: '#cfeeff', transparent: true, toneMapped: false }));
  const scanGlow = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.2), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uO: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: 'varying vec2 vUv; uniform float uO; void main(){ float d=abs(vUv.y-.5)*2.; float a=pow(1.-d,3.)*(vUv.y>.5?1.:.35); float e=smoothstep(0.,.15,vUv.x)*smoothstep(1.,.85,vUv.x); gl_FragColor=vec4(.25,.55,1.,a*e*uO*.55); }',
  }));
  scanGlow.position.y = 0.3;
  scan.add(scanGlow, scanCore);
  scan.position.z = 0.4;
  slab.add(scan);

  // ---- dust ----
  const DN = 1400, dpos = new Float32Array(DN * 3);
  for (let i = 0; i < DN; i++) { dpos[i * 3] = (R() - 0.5) * 40; dpos[i * 3 + 1] = (R() - 0.5) * 26; dpos[i * 3 + 2] = (R() - 0.5) * 24 - 4; }
  const dgeo = new THREE.BufferGeometry(); dgeo.setAttribute('position', new THREE.BufferAttribute(dpos, 3));
  const dust = new THREE.Points(dgeo, new THREE.PointsMaterial({ color: '#4f7dff', size: 0.035, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
  scene.add(dust);

  // ---- post ----
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.75, 0.4, 0.25);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // ---- state ----
  let t = 0, px = 0, py = 0, sx = 0, sy = 0, narrow = false;
  const cam = new THREE.Vector3(), look = new THREE.Vector3(), tmp = new THREE.Vector3();

  function resize() {
    const w = innerWidth, h = innerHeight;
    narrow = w / h < 0.9;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    bloom.resolution.set(w, h);
    camera.aspect = w / h;
    camera.fov = narrow ? 52 : 38;
    camera.updateProjectionMatrix();
  }
  resize();

  function key(tt) {
    const i = clamp(Math.floor(tt), 0, KEYS.length - 1), j = Math.min(i + 1, KEYS.length - 1);
    const k = smooth(0, 1, tt - i), a = KEYS[i], b = KEYS[j];
    cam.set(lerp(a.cam[0], b.cam[0], k), lerp(a.cam[1], b.cam[1], k), lerp(a.cam[2], b.cam[2], k));
    look.set(lerp(a.look[0], b.look[0], k), lerp(a.look[1], b.look[1], k), lerp(a.look[2], b.look[2], k));
    return { gx: lerp(a.gx, b.gx, k), ry: lerp(a.ry, b.ry, k) };
  }

  function frame(time) {
    const s = time * 0.001;
    sx = lerp(sx, px, 0.05); sy = lerp(sy, py, 0.05);
    const { gx, ry } = key(t);

    world.position.x = narrow ? 0 : gx + x;
    world.position.y = narrow ? 1.4 : 0;
    world.rotation.y = ry + sx * 0.12 + Math.sin(s * 0.3) * 0.02;
    world.rotation.x = -sy * 0.06;
    camera.position.copy(cam).add(tmp.set(sx * 0.6, -sy * 0.4, narrow ? 6 : 0));
    camera.lookAt(look);

    const stale = smooth(1.0, 1.5, t);      // chapter 1: code changes under the memories
    const sweep = smooth(2.0, 2.6, t);      // chapter 2: the check runs top to bottom
    const ring = smooth(3.2, 4.2, t);       // connect: kept memories orbit, ready to serve
    const scanY = lerp(TOP + 0.8, -TOP - 0.8, sweep);
    scan.position.y = scanY;
    scanCore.material.opacity = sweep > 0 && sweep < 1 ? 1 : 0;
    scanGlow.material.uniforms.uO.value = sweep > 0 && sweep < 1 ? 1 : 0;

    // rewrite the anchored lines of stale memories; once the check withdraws the memory, the line is just new code
    pins.forEach(p => {
      if (!p.stale) return;
      const settled = clamp((p.home.y - scanY) / 1.4);
      p.idx.forEach(i => {
        const tk = tokens[i];
        m4.makeScale(lerp(tk.w, tk.w2, stale), 1, 1).setPosition(tk.x, tk.y, 0);
        bars.setMatrixAt(i, m4);
        bars.setColorAt(i, col.copy(tk.col).lerp(C.red, stale * 0.85 * (1 - settled)));
      });
    });
    bars.instanceMatrix.needsUpdate = true;
    bars.instanceColor.needsUpdate = true;

    pins.forEach((p, n) => {
      const bob = Math.sin(s * (0.6 + p.seed * 0.5) + p.phase) * 0.06;
      const passed = clamp((p.home.y - scanY) / 1.4); // 0 before the scan reaches it, 1 well after
      const hit = clamp((p.home.y - scanY) / 0.5);
      if (p.stale) {
        const c = col.copy(C.pin).lerp(C.red, stale);
        p.edge.material.color.copy(c); p.l1.material.color.copy(c);
        const jit = stale * (1 - hit) * 0.03;
        const sh = smooth(0, 1, hit);
        p.g.position.set(p.home.x + Math.sin(s * 40 + n) * jit, p.home.y + bob, p.home.z);
        p.g.scale.setScalar(Math.max(0.001, 1 - sh));
        p.link.material.opacity = 0.5 * (1 - sh);
        p.link.material.color.copy(c);
        // shards fall away from where the pin was
        const f = p.frags, a = f.geometry.attributes.position, d = smooth(0, 1, passed) * 1.6;
        f.userData.vel.forEach((v, i) => a.setXYZ(i, p.home.x + v.x * d, p.home.y + v.y * d - 2.2 * d * d, p.home.z + v.z * d));
        a.needsUpdate = true;
        f.material.opacity = hit > 0 && passed < 1 ? 1 - passed : 0;
        f.visible = f.material.opacity > 0.01;
      } else {
        const lock = hit;
        p.edge.material.color.copy(C.pin).lerp(C.lock, lock);
        p.l1.material.color.copy(C.pin).lerp(C.lock, lock);
        p.ring.material.opacity = hit > 0 && passed < 1 ? (1 - passed) * 0.9 : 0;
        p.ring.scale.setScalar(1 + passed * 1.4);
        // orbit when ready to serve
        const kk = keepers.indexOf(p), a = (kk / keepers.length) * Math.PI * 2 + s * 0.18;
        const rr = 4.1 + (t > 4.5 ? smooth(4.5, 5, t) * 1.6 : 0);
        tmp.set(Math.cos(a) * rr, Math.sin(a * 2 + p.phase) * 0.5 + (kk - 3) * 0.12, Math.sin(a) * rr);
        p.g.position.set(lerp(p.home.x, tmp.x, ring), lerp(p.home.y + bob, tmp.y, ring), lerp(p.home.z, tmp.z, ring));
        p.g.rotation.y = lerp(0, -a + Math.PI / 2, ring);
        p.link.material.opacity = 0.5 * (1 - ring);
        p.link.material.color.copy(C.pin).lerp(C.lock, lock);
      }
      if (!p.stale) {
        const pa = p.link.geometry.attributes.position;
        pa.setXYZ(0, p.g.position.x, p.g.position.y, p.g.position.z); pa.needsUpdate = true;
      }
    });

    plate.material.opacity = lerp(0.85, 0.45, ring);
    dust.rotation.y = s * 0.01 + t * 0.06;
    dust.position.y = -t * 0.6;

    composer.render();
  }

  return {
    resize,
    frame,
    setT(v) { t = v; },
    setPointer(x, y) { px = x; py = y; },
  };
}
