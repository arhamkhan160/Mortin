import * as THREE from 'three';

// The Mortin bulb: a glass bulb whose filament is the Mortin bolt, on a ribbed screw base (the plug of the logo).
// One bulb, fixed behind the whole page. It moves only when the page scrolls: set({ glow, x, y, s, turn }) gives
// its brightness (0 dark, 1 full, up to 1.5 blazing), where it stands (x, y: -1..1 of the screen), its size and
// its turn. It eases to each target and then stops drawing; nothing runs on a timer or follows the pointer.

const YELLOW = 0xffc915, ORANGE = 0xff6a1a;

// the logo's bolt as a centre line, in the logo's 100 x 220 box (y down), ending where the base begins
const BOLT = [[80, 6], [22, 116], [52, 116], [42, 150]];

function glassProfile() {
  // an A-shape bulb from the neck up, as (radius, height) pairs: a cone that swells, then a round crown
  const pts = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40, y = -0.08 + t * 1.48;
    const r = t < 0.62 ? 0.26 + 0.3 * Math.pow(t / 0.62, 1.6) : 0.56 * Math.sqrt(Math.max(0, 1 - ((t - 0.62) / 0.38) ** 2));
    pts.push(new THREE.Vector2(Math.max(r, 0.0001), y));
  }
  return pts;
}

function makeBulb() {
  const g = new THREE.Group();

  const glass = new THREE.Mesh(
    new THREE.LatheGeometry(glassProfile(), 72),
    new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.06, metalness: 0, transmission: 0.92, thickness: 0.05,
      ior: 1.45, transparent: true, opacity: 0.55, clearcoat: 1, clearcoatRoughness: 0.08, side: THREE.DoubleSide, depthWrite: false })
  );
  glass.position.y = 0.04; g.add(glass);

  // filament: the bolt as a glowing wire, centred in the bulb
  const S = 0.0062, pt = ([x, y]) => new THREE.Vector3((x - 50) * S, 0.98 - y * S, 0);
  const path = new THREE.CurvePath();
  for (let i = 0; i < BOLT.length - 1; i++) path.add(new THREE.LineCurve3(pt(BOLT[i]), pt(BOLT[i + 1])));
  const hot = new THREE.MeshStandardMaterial({ color: 0x2a2116, emissive: YELLOW, emissiveIntensity: 2.4, roughness: 0.5 });
  const filament = new THREE.Mesh(new THREE.TubeGeometry(path, 90, 0.016, 8, false), hot);
  g.add(filament);
  // two support wires from the stem to the filament's ends
  const wireMat = new THREE.MeshStandardMaterial({ color: 0x8d8a84, metalness: 0.8, roughness: 0.35 });
  [[pt(BOLT[0]), new THREE.Vector3(0.06, 0.02, 0)], [pt(BOLT[BOLT.length - 1]), new THREE.Vector3(-0.04, 0.02, 0)]].forEach(([a, b]) => {
    const w = new THREE.Mesh(new THREE.TubeGeometry(new THREE.LineCurve3(a, b), 8, 0.005, 6, false), wireMat); g.add(w);
  });
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.09, 0.2, 24), new THREE.MeshPhysicalMaterial({ color: 0xffffff, transmission: 0.8, roughness: 0.15, transparent: true, opacity: 0.5 }));
  stem.position.y = -0.04; g.add(stem);

  // screw base: brass-dark shell with ribs and a black contact, like the plug on the logo
  const metal = new THREE.MeshStandardMaterial({ color: 0x3a3733, metalness: 0.9, roughness: 0.32 });
  const shell = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.25, 0.42, 48), metal);
  shell.position.y = -0.31; g.add(shell);
  for (let i = 0; i < 4; i++) {
    const rib = new THREE.Mesh(new THREE.TorusGeometry(0.265, 0.022, 10, 48), metal);
    rib.rotation.x = Math.PI / 2; rib.position.y = -0.17 - i * 0.095; g.add(rib);
  }
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.17, 0.08, 40), new THREE.MeshStandardMaterial({ color: 0x0c0b09, roughness: 0.6 }));
  band.position.y = -0.56; g.add(band);
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.08, 24, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x8a6a2a, metalness: 0.9, roughness: 0.3 }));
  tip.position.y = -0.6; g.add(tip);

  const light = new THREE.PointLight(ORANGE, 2.5, 6, 1.8); light.position.set(0, 0.62, 0); g.add(light);
  return { g, hot, glass, light };
}

export function mountBulb(canvas) {
  const glowEl = canvas.parentElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  // opaque, in the page colour: the still picture behind it shows only if WebGL draws nothing
  renderer.setClearColor(0x0c0b09, 1);
  // a full-screen layer behind text: 1.5x is sharp enough on Retina and 3x phones, at half the 2x fill cost
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.debug.onShaderError = () => glowEl.classList.add('is-still');
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 60);
  scene.add(new THREE.HemisphereLight(0xfff4e0, 0x0c0b09, 0.55));
  const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(-3, 4, 5); scene.add(key);
  const rim = new THREE.DirectionalLight(ORANGE, 1.1); rim.position.set(4, 1, -3); scene.add(rim);
  const b = makeBulb(); scene.add(b.g);

  // the burst: the glass breaks into shards that fly out at the viewer while the filament flares (burst 0..1)
  const N = 90, shards = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(0.075),
    new THREE.MeshStandardMaterial({ color: 0xfff4e0, emissive: YELLOW, emissiveIntensity: 0.7, metalness: 0.2, roughness: 0.1, transparent: true, opacity: 0.85 }), N);
  shards.visible = false; b.g.add(shards);
  const prof = glassProfile(), seeds = [], dummy = new THREE.Object3D();
  for (let i = 0; i < N; i++) {
    const p = prof[6 + Math.floor(Math.random() * 34)], a = Math.random() * Math.PI * 2;
    const o = new THREE.Vector3(Math.cos(a) * p.x, p.y + 0.04, Math.sin(a) * p.x);
    const d = new THREE.Vector3(o.x, o.y - 0.6, o.z).normalize().add(new THREE.Vector3(0, 0.3, 1.1)).normalize();
    seeds.push({ o, d, v: 1 + Math.random() * 3.5, axis: new THREE.Vector3().randomDirection(), r: 4 + Math.random() * 12, k: 0.5 + Math.random() });
  }

  const now = { glow: 0.25, x: 0, y: 0, s: 1, turn: 0, burst: 0 }, to = { ...now };
  let halfW = 1, halfH = 1, raf = 0, last = 0;
  const v = new THREE.Vector3();

  function resize() {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h, false); camera.aspect = w / h;
    // the bulb (about 1.7 units tall) stands about 60% of the screen's height, less on a narrow phone
    const fov = THREE.MathUtils.degToRad(camera.fov), dist = 1.45 / Math.tan(fov / 2) / Math.min(1, camera.aspect * 1.6);
    camera.position.set(0, 0.3, dist); camera.lookAt(0, 0.3, 0); camera.updateProjectionMatrix();
    halfH = Math.tan(fov / 2) * dist; halfW = halfH * camera.aspect;
    wake();
  }
  addEventListener('resize', resize);

  const wake = () => { if (!raf) raf = requestAnimationFrame(frame); };
  function frame(time) {
    raf = 0;
    const dt = last ? Math.min(0.05, (time - last) / 1000) : 1 / 60; last = time;
    const k = 1 - Math.exp(-dt * 6);
    let moving = false;
    for (const n in to) { now[n] += (to[n] - now[n]) * k; if (Math.abs(to[n] - now[n]) > 0.001) moving = true; }
    const { burst } = now;
    // a flare as it breaks, then the filament burns out
    const glow = now.glow * (1 + 5 * Math.sin(Math.min(1, burst * 2) * Math.PI)) * (burst > 0.6 ? 1 - (burst - 0.6) / 0.4 : 1);
    b.glass.visible = burst < 0.02; shards.visible = burst >= 0.02;
    if (shards.visible) {
      seeds.forEach((sd, i) => {
        dummy.position.copy(sd.o).addScaledVector(sd.d, burst * sd.v);
        dummy.quaternion.setFromAxisAngle(sd.axis, burst * sd.r);
        dummy.scale.setScalar(sd.k * (1 - burst * 0.4));
        dummy.updateMatrix(); shards.setMatrixAt(i, dummy.matrix);
      });
      shards.instanceMatrix.needsUpdate = true;
    }
    b.hot.emissiveIntensity = 0.03 + glow * 2.6;
    b.hot.color.setHex(glow < 0.05 ? 0x1a1714 : 0x2a2116);
    b.light.intensity = glow * 2.8;
    renderer.toneMappingExposure = 0.85 + glow * 0.35;
    b.glass.material.opacity = 0.4 + Math.min(glow, 1.2) * 0.18;
    b.g.position.set(now.x * halfW, now.y * halfH, 0);
    b.g.scale.setScalar(now.s);
    b.g.rotation.set(Math.sin(now.turn * 2) * 0.12, -0.35 + now.turn, Math.sin(now.turn * 3) * 0.08);
    renderer.render(scene, camera);
    // the CSS halo sits on the bulb's glass
    v.set(0, 0.62 * now.s, 0).add(b.g.position).project(camera);
    glowEl.style.setProperty('--glow', glow.toFixed(3));
    glowEl.style.setProperty('--gx', ((v.x + 1) * 50).toFixed(2) + '%');
    glowEl.style.setProperty('--gy', ((1 - v.y) * 50).toFixed(2) + '%');
    if (moving) wake(); else last = 0;
  }
  resize();

  return { set(next) { Object.assign(to, next); wake(); }, jump(next) { Object.assign(to, next); Object.assign(now, next); wake(); } };
}
