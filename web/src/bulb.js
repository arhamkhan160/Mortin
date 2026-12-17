import * as THREE from 'three';

// The Mortin bulb: a glass bulb whose filament is the Mortin bolt, on a ribbed screw base (the plug of the logo).
// glow(v) sets its brightness (the page drives it from scroll: brighter the further down you are), flicker(on)
// adds a bad-contact flicker. One renderer per canvas; it renders only while on screen.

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

// a flicker that reads as a bad contact, not a strobe: long holds, short drops
function flicker(time) {
  const s = Math.floor(time / 70);
  const r = Math.sin(s * 12.9898) * 43758.5453, n = r - Math.floor(r);
  return n < 0.22 ? 0.05 + n : n < 0.3 ? 0.5 : 1;
}

export function mountBulb(canvas, { still = false, scale = 1, lift = 0 } = {}) {
  let paused = still;
  const glowEl = canvas.parentElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  // opaque, in the page colour: the still picture behind it shows only if WebGL draws nothing
  renderer.setClearColor(0x0c0b09, 1);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  // a refused shader leaves an empty canvas: show the still picture instead
  renderer.debug.onShaderError = () => canvas.closest('[data-scene]')?.classList.add('is-still');
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 40);
  scene.add(new THREE.HemisphereLight(0xfff4e0, 0x0c0b09, 0.55));
  const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(-3, 4, 5); scene.add(key);
  const rim = new THREE.DirectionalLight(ORANGE, 1.1); rim.position.set(4, 1, -3); scene.add(rim);

  const b = makeBulb(); b.g.scale.setScalar(scale); b.g.position.y = lift; scene.add(b.g);

  // glow: how bright the bulb should be (0 dark, 1 full, up to 1.4 blazing), set from scroll by the page;
  // level eases toward it so a scroll reads as a dimmer, not a jump
  let glow = 0.2, level = 0.2, flickering = false, px = 0, visible = false, raf = 0;
  // the turn toward the pointer is a spring (stiffness 60, damping 14: just under critical, a hint of settle),
  // so it carries velocity and can be interrupted; every rate below is per second, not per frame
  let rot = -0.35, vel = 0, last = 0, onAt = -1;
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; wake(); });
  io.observe(canvas);
  const wake = () => { if (!raf && visible) raf = requestAnimationFrame(frame); };

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h, false); camera.aspect = w / h;
    // fit the bulb's height (about 1.7 units * scale) into the frame with a margin
    const fov = THREE.MathUtils.degToRad(camera.fov), need = 2.05 * scale;
    const dist = Math.max(need / 2 / Math.tan(fov / 2), need / 2 / Math.tan(fov / 2) / camera.aspect * 0.8);
    camera.position.set(0, 0.35 * scale + lift, dist); camera.lookAt(0, 0.3 * scale + lift, 0);
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas); resize();

  function frame(time) {
    raf = 0;
    const dt = last ? Math.min(0.05, (time - last) / 1000) : 1 / 60; last = time;
    // switch-on: the first time the bulb is on screen it stutters on once (650 ms), then holds
    if (onAt < 0) onAt = time;
    const switching = !paused && time - onAt < 650;
    const target = glow * (switching ? (flicker(time * 1.7) > 0.5 ? 1 : 0.12) : flickering && !paused ? flicker(time) : 1);
    level += (target - level) * (1 - Math.exp(-dt * (switching || flickering ? 40 : 7)));
    const hum = paused ? 1 : 1 + Math.sin(time / 260) * 0.03;
    b.hot.emissiveIntensity = 0.03 + level * 2.6 * hum;
    b.hot.color.setHex(level < 0.05 ? 0x1a1714 : 0x2a2116);
    b.light.intensity = level * 2.8 * hum;
    renderer.toneMappingExposure = 0.85 + level * 0.35;
    glowEl.style.setProperty('--glow', level.toFixed(3));
    b.glass.material.opacity = 0.4 + Math.min(level, 1.2) * 0.18;
    const aim = paused ? -0.35 : -0.35 + Math.sin(time / 3800) * 0.25 + px * 0.35;
    vel += ((aim - rot) * 60 - vel * 14) * dt; rot += vel * dt;
    b.g.rotation.y = rot;
    renderer.render(scene, camera);
    // keep drawing while easing, flickering or idling; a paused bulb draws only until glow and turn settle
    if (!paused || Math.abs(target - level) > 0.004 || Math.abs(aim - rot) > 0.002) wake();
    else last = 0;
  }
  wake();

  return {
    glow(v) { glow = v; wake(); },
    flicker(on) { flickering = on; wake(); },
    pointer(x) { px = x; },
    pause(on) { paused = on; wake(); },
  };
}
