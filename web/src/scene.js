import * as THREE from 'three';

// One exhibit tag on a rail, sealed to its code with tamper tape. Scroll position `t`:
// 0 hero, 1 recorded, 2 checked, 3 moved, 4 code changed (seal tears), 5 close (the whole rack).
// The seal's clasp is the Mortin bolt, plugged into the tape: it glows while the memory is live
// and pops out when the code changes.

const W = 1, H = 1.56, DEPTH = 0.008, HOLE_Y = H / 2 - 0.12, RAIL_Y = 1.45;
const TW = W, TH = 0.19, JAG = 0.035;
const PX = 1024, PY = Math.round(PX * H / W);
const TAPE_Y_PX = 1032, TAPE_Y = H / 2 - (TAPE_Y_PX / PY) * H;

const INK = '#0b0d10', INK2 = '#4a5160', PAPER = '#f5f6f7', TAPE = '#ffc915', BURN = '#e5480f';
const SANS = 'Archivo', MONO = '"Martian Mono"', STENCIL = '"Big Shoulders Stencil Display"';

const MAIN = { id: 'd-0001', file: 'src/orders.ts', line: 4, agent: 'claude', sealed: '12 DEC 14:02', claim: ['Refund window', 'is 30 days.'],
  code: [['3', 'export function refundable(order) {'], ['4', '  const REFUND_DAYS = 30;']] };
const NEW = { id: 'd-0007', file: 'src/orders.ts', line: 6, agent: 'claude', sealed: '12 DEC 16:06', claim: ['Refund window', 'is 14 days.'],
  code: [['5', 'export function refundable(order) {'], ['6', '  const REFUND_DAYS = 14;']] };
const RACK = [
  { x: 1.35, len: 0.42, tag: { id: 'd-0002', file: 'src/auth/session.ts', line: 18, agent: 'codex', sealed: '11 DEC 09:40', claim: ['Sessions expire', 'after 12 hours.'], code: [['18', 'const SESSION_TTL = 12 * HOUR;']] } },
  { x: 2.7, len: 0.66, tag: { id: 'd-0003', file: 'src/db/migrate.ts', line: 41, agent: 'gemini', sealed: '10 DEC 17:12', claim: ['Migrations run in', 'one transaction.'], code: [['41', 'await db.tx(async (tx) => {']] } },
  { x: 4.05, len: 0.5, tag: { id: 'd-0004', file: 'src/cart/price.ts', line: 22, agent: 'claude', sealed: '9 DEC 11:03', claim: ['Prices are', 'stored in cents.'], code: [['22', 'total += item.cents * qty;']] } },
  { x: -1.35, len: 0.6, hidden: true, tag: { id: 'd-0005', file: 'api/routes.ts', line: 7, agent: 'copilot', sealed: '8 DEC 15:30', claim: ['Every route needs', 'a signed token.'], code: [['7', 'router.use(requireToken);']] } },
  { x: -2.7, len: 0.38, hidden: true, tag: { id: 'd-0006', file: 'src/mail/queue.ts', line: 12, agent: 'codex', sealed: '7 DEC 10:21', claim: ['Mail retries', 'three times.'], code: [['12', 'const MAX_RETRIES = 3;']] } },
];
const LOG = [['14:02', 'recorded', 'line 4'], ['14:20', 'checked', 'intact'], ['15:41', 'moved', 'line 6, intact'], ['16:05', 'changed', 'VOID, withheld']];

const smooth = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };

// ---------- textures ----------
function drawTag(ctx, tag, rows, scale = 1) {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.fillStyle = PAPER; ctx.fillRect(0, 0, PX, PY);
  // paper fibre
  let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  ctx.strokeStyle = 'rgba(11,13,16,0.035)'; ctx.lineWidth = 1;
  for (let i = 0; i < 500; i++) { const x = rnd() * PX, y = rnd() * PY; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + rnd() * 14 - 7, y + rnd() * 6 - 3); ctx.stroke(); }
  // printed reinforcement ring round the eyelet
  ctx.strokeStyle = '#c9ced6'; ctx.lineWidth = 10;
  ctx.beginPath(); ctx.arc(PX / 2, (0.12 / H) * PY, 78, 0, Math.PI * 2); ctx.stroke();

  const L = 70, R = PX - 70;
  ctx.fillStyle = INK; ctx.textBaseline = 'alphabetic';
  ctx.font = `800 132px ${STENCIL}`; ctx.fillText('EXHIBIT', L, 330);
  ctx.font = `500 50px ${MONO}`; ctx.textAlign = 'right'; ctx.fillText(tag.id, R, 326); ctx.textAlign = 'left';
  ctx.fillRect(L, 356, R - L, 8);

  const field = (label, value, x, y, size = 40) => {
    ctx.fillStyle = INK2; ctx.font = `800 30px ${STENCIL}`; ctx.letterSpacing = '2px'; ctx.fillText(label, x, y); ctx.letterSpacing = '0px';
    ctx.fillStyle = INK; ctx.font = `600 ${size}px ${SANS}`; ctx.fillText(value, x, y + size + 10);
  };
  const line = rows >= 3 ? `${tag.line + 2}` : `${tag.line}`;
  field('FILE', tag.file, L, 420);
  field('LINE', rows >= 3 ? `${line}  (was ${tag.line})` : line, 640, 420);
  field('AGENT', tag.agent, L, 530);
  field('SEALED', tag.sealed, 640, 530);
  ctx.fillStyle = INK2; ctx.font = `800 30px ${STENCIL}`; ctx.letterSpacing = '2px'; ctx.fillText('CLAIM', L, 650); ctx.letterSpacing = '0px';
  ctx.fillStyle = INK; ctx.font = `700 64px ${SANS}`;
  tag.claim.forEach((c, i) => ctx.fillText(c, L, 725 + i * 70));

  // code as sealed
  const top = 815;
  ctx.fillStyle = INK; ctx.fillRect(L, top, R - L, 130);
  ctx.font = `400 26px ${MONO}`;
  tag.code.forEach(([n, src], i) => {
    const y = top + 52 + i * 48 + (tag.code.length === 1 ? 24 : 0);
    ctx.fillStyle = '#8a93a3'; ctx.fillText(n.padStart(2, ' '), L + 24, y);
    ctx.fillStyle = '#e9ecf1'; ctx.fillText(src, L + 92, y);
  });
  // tamper residue: only visible once the tape is pulled
  ctx.save();
  ctx.beginPath(); ctx.rect(0, TAPE_Y_PX - (TH / H) * PY / 2, PX, (TH / H) * PY); ctx.clip();
  ctx.fillStyle = 'rgba(163,52,8,0.85)'; ctx.font = `800 64px ${STENCIL}`;
  for (let x = -40; x < PX; x += 190) ctx.fillText('VOID', x + ((x / 190) % 2 ? 0 : 20), TAPE_Y_PX + 24);
  ctx.restore();

  // custody log
  const ly = 1168;
  ctx.fillStyle = INK2; ctx.font = `800 30px ${STENCIL}`; ctx.letterSpacing = '2px'; ctx.fillText('CHAIN OF CUSTODY', L, ly); ctx.letterSpacing = '0px';
  ctx.fillStyle = INK; ctx.fillRect(L, ly + 14, R - L, 3);
  for (let i = 0; i < 4; i++) {
    const y = ly + 66 + i * 62;
    ctx.fillStyle = '#d5d9e0'; ctx.fillRect(L, y + 22, R - L, 2);
    if (i >= rows) continue;
    const [time, what, note] = (tag === MAIN ? LOG : [[tag.sealed.slice(-5), 'recorded', `line ${tag.line}`], [tag.sealed.slice(-5), 'checked', 'intact']])[i] || [];
    if (!time) continue;
    ctx.font = `400 28px ${MONO}`; ctx.fillStyle = INK2; ctx.fillText(time, L, y);
    ctx.fillStyle = INK; ctx.font = `600 32px ${SANS}`; ctx.fillText(what, L + 170, y);
    ctx.font = `400 28px ${MONO}`; ctx.fillStyle = what === 'changed' ? BURN : INK; ctx.fillText(note, L + 430, y);
  }
  ctx.restore();
}

function tagTexture(tag, rows, size = PX) {
  const c = document.createElement('canvas'); c.width = size; c.height = Math.round(size * H / W);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  tex.repeat.set(1 / W, 1 / H); tex.offset.set(0.5, 0.5);
  const draw = (t, r) => { drawTag(c.getContext('2d'), t, r, size / PX); tex.needsUpdate = true; };
  draw(tag, rows);
  return { tex, draw };
}

// zig-zag tear line shared by both halves so they interlock exactly
const zig = v => { const k = (v * 9) % 1; return (k < 0.5 ? k * 4 - 1 : 3 - k * 4) * JAG * (0.6 + 0.4 * Math.sin(v * 21)); };

function tapeHalf(side) {
  const x0 = side < 0 ? -TW / 2 : -JAG, x1 = side < 0 ? JAG : TW / 2, w = x1 - x0;
  const c = document.createElement('canvas'); c.width = Math.round(1024 * w / TW); c.height = 200;
  const ctx = c.getContext('2d'), sx = c.width / w;
  ctx.beginPath();
  if (side < 0) { ctx.moveTo(0, 0); for (let i = 0; i <= 40; i++) { const v = i / 40; ctx.lineTo((zig(v) - x0) * sx, v * c.height); } ctx.lineTo(0, c.height); }
  else { ctx.moveTo(c.width, 0); for (let i = 0; i <= 40; i++) { const v = i / 40; ctx.lineTo((zig(v) - x0) * sx, v * c.height); } ctx.lineTo(c.width, c.height); }
  ctx.closePath(); ctx.fillStyle = TAPE; ctx.fill(); ctx.clip();
  ctx.fillStyle = INK; ctx.font = `800 84px ${STENCIL}`; ctx.textBaseline = 'middle';
  const text = 'SEALED TO CODE · MORTIN · '; const step = ctx.measureText(text).width;
  // text starts at the tape's left end in both halves, so it runs on across the tear
  for (let x = (-TW / 2 - x0) * sx; x < c.width; x += step) ctx.fillText(text, x, 104);
  ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillRect(0, 14, c.width, 4); ctx.fillRect(0, c.height - 18, c.width, 4);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, TH), new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.5, roughness: 0.38, side: THREE.DoubleSide }));
  mesh.castShadow = true;
  // hinge on the outer edge so the torn end lifts off the tag
  const hinge = new THREE.Group();
  hinge.position.set(side < 0 ? -TW / 2 : TW / 2, TAPE_Y, DEPTH / 2 + 0.002);
  mesh.position.x = side < 0 ? w / 2 : -w / 2;
  hinge.add(mesh);
  return hinge;
}

function drawStamp(c) {
  const ctx = c.getContext('2d');
  ctx.globalCompositeOperation = 'source-over'; ctx.clearRect(0, 0, c.width, c.height);
  const VOID = BURN;
  ctx.strokeStyle = VOID; ctx.lineWidth = 12; ctx.strokeRect(14, 14, c.width - 28, c.height - 28);
  ctx.fillStyle = VOID; ctx.font = `800 150px ${STENCIL}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('WITHHELD', c.width / 2, 120);
  ctx.font = `500 34px ${MONO}`; ctx.fillText('CODE CHANGED', c.width / 2, 208);
  // worn rubber: knock out specks
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 900; i++) { ctx.beginPath(); ctx.arc(Math.random() * c.width, Math.random() * c.height, Math.random() * 3.2, 0, 7); ctx.fill(); }
}

function logoBolt() {
  const S = 0.0024, P = (x, y) => new THREE.Vector2((x - 48) * S, (110 - y) * S);
  const shape = pts => new THREE.Shape(pts.map(([x, y]) => P(x, y)));
  const opts = { depth: 0.03, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.006, bevelSegments: 2 };
  const face = new THREE.MeshStandardMaterial({ color: 0xf2b705, roughness: 0.42, metalness: 0.1, emissive: 0xff7a1a, emissiveIntensity: 0 });
  const side = new THREE.MeshStandardMaterial({ color: 0xe5480f, roughness: 0.45, metalness: 0.2, emissive: 0xe5480f, emissiveIntensity: 0 });
  const g = new THREE.Group();
  [[[82, 0], [14, 118], [50, 118], [40, 150], [56, 150], [86, 72], [54, 72]],
   [[34, 150], [62, 150], [62, 184], [34, 184]],
   [[42, 184], [54, 184], [49, 220]]].forEach(pts => {
    const m = new THREE.Mesh(new THREE.ExtrudeGeometry(shape(pts), opts), [face, side]); m.castShadow = true; g.add(m);
  });
  const rib = new THREE.MeshStandardMaterial({ color: 0x0b0d10, roughness: 0.6 });
  [158, 166, 174].forEach(y => { const b = new THREE.Mesh(new THREE.BoxGeometry(20 * S, 3 * S, 0.01), rib); b.position.set(0, (110 - y - 1.5) * S, 0.04); g.add(b); });
  g.userData = { face, side };
  return g;
}

function stampMesh() {
  const c = document.createElement('canvas'); c.width = 900; c.height = 260;
  drawStamp(c);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.173), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0, depthWrite: false }));
  m.position.set(0.1, -0.075, DEPTH / 2 + 0.004); m.rotation.z = -0.08;
  return m;
}

function makeShape() {
  const s = new THREE.Shape(), c = 0.16;
  s.moveTo(-W / 2, -H / 2); s.lineTo(W / 2, -H / 2); s.lineTo(W / 2, H / 2 - c); s.lineTo(W / 2 - c, H / 2);
  s.lineTo(-W / 2 + c, H / 2); s.lineTo(-W / 2, H / 2 - c); s.closePath();
  const hole = new THREE.Path(); hole.absarc(0, HOLE_Y, 0.042, 0, Math.PI * 2, true); s.holes.push(hole);
  return s;
}

export function createScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0b0d10');
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 60);

  scene.add(new THREE.HemisphereLight(0xf6f4ee, 0x1a1d24, 2.0));
  const key = new THREE.DirectionalLight(0xffffff, 3.4);
  key.position.set(-2.4, 3.6, 4.2); key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048); key.shadow.radius = 6;
  Object.assign(key.shadow.camera, { left: -6, right: 7, top: 3, bottom: -3, near: 1, far: 14 });
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xffe08a, 0.5); fill.position.set(4, 1, 2); scene.add(fill);

  const wall = new THREE.Mesh(new THREE.PlaneGeometry(40, 16), new THREE.MeshStandardMaterial({ color: 0x15181d, roughness: 0.95 }));
  wall.position.z = -0.7; wall.receiveShadow = true; scene.add(wall);
  const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 14, 16), new THREE.MeshStandardMaterial({ color: 0x9aa1ad, metalness: 0.85, roughness: 0.32 }));
  rail.rotation.z = Math.PI / 2; rail.position.set(1, RAIL_Y, 0); rail.castShadow = true; scene.add(rail);

  const geo = new THREE.ExtrudeGeometry(makeShape(), { depth: DEPTH, bevelEnabled: false });
  geo.translate(0, 0, -DEPTH / 2);
  const edge = new THREE.MeshStandardMaterial({ color: 0xdfe3e8, roughness: 0.9 });
  const eyeletGeo = new THREE.TorusGeometry(0.058, 0.016, 12, 32);
  const metal = new THREE.MeshStandardMaterial({ color: 0xb9bec7, metalness: 0.85, roughness: 0.3 });
  const stringMat = new THREE.MeshStandardMaterial({ color: 0xe6e1d6, roughness: 1 });

  function hang(x, len, tex) {
    const pivot = new THREE.Group(); pivot.position.set(x, RAIL_Y, 0);
    const str = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, len, 6), stringMat);
    str.position.y = -len / 2; str.castShadow = true; pivot.add(str);
    const body = new THREE.Group(); body.position.y = -len - HOLE_Y; pivot.add(body);
    const tag = new THREE.Mesh(geo, [new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 }), edge]);
    tag.castShadow = true; tag.receiveShadow = true; body.add(tag);
    const eye = new THREE.Mesh(eyeletGeo, metal); eye.position.set(0, HOLE_Y, 0); body.add(eye);
    scene.add(pivot);
    return { pivot, body, angle: 0, vel: 0 };
  }

  // the main exhibit
  const main = tagTexture(MAIN, 1);
  const hero = hang(0, 0.55, main.tex);
  const tapeL = tapeHalf(-1), tapeR = tapeHalf(1);
  hero.body.add(tapeL, tapeR);
  const stamp = stampMesh(); hero.body.add(stamp);
  const SEAT = new THREE.Vector3(0.3, TAPE_Y + 0.04, DEPTH / 2 + 0.03);
  const bolt = logoBolt(); bolt.position.copy(SEAT); bolt.rotation.z = -0.08; hero.body.add(bolt);
  const glow = new THREE.PointLight(0xff7a1a, 0, 0.9, 1.6); glow.position.set(SEAT.x, SEAT.y, 0.16); hero.body.add(glow);

  const rack = RACK.map(r => {
    const tex = tagTexture(r.tag, 2, 512).tex;
    const h = hang(r.x, r.len, tex);
    h.body.add(tapeHalf(-1), tapeHalf(1));
    const b = logoBolt(); b.position.set(0.3, TAPE_Y + 0.04, DEPTH / 2 + 0.03); b.rotation.z = -0.08; h.body.add(b);
    h.hidden = !!r.hidden; h.phase = r.x * 1.7;
    return h;
  });

  // redraw once the faces are loaded
  Promise.all([`800 40px ${STENCIL}`, `500 20px ${MONO}`, `700 40px ${SANS}`].map(f => document.fonts.load(f))).then(() => {
    main.draw(swapped ? NEW : MAIN, swapped ? 2 : rows);
    drawStamp(stamp.material.map.image); stamp.material.map.needsUpdate = true; RACK.forEach((r, i) => drawTag(rack[i].body.children[0].material[0].map.image.getContext('2d'), r.tag, 2, 0.5));
    rack.forEach(h => { h.body.children[0].material[0].map.needsUpdate = true; });
    [tapeL, tapeR].forEach((t, i) => { const fresh = tapeHalf(i ? 1 : -1); t.children[0].material.map = fresh.children[0].material.map; });
    rack.forEach(h => h.body.children.slice(2, 4).forEach((t, i) => { const fresh = tapeHalf(i ? 1 : -1); t.children[0].material.map = fresh.children[0].material.map; }));
  });

  let t = 0, rows = 1, swapped = false, px = 0, py = 0, last = 0, live = 1;

  function frameCamera() {
    const aspect = camera.aspect, tanH = Math.tan(THREE.MathUtils.degToRad(15));
    const portrait = aspect < 0.85;
    const close = smooth(4.4, 5, t), story = smooth(0.4, 1, t) * (1 - close);
    let D = portrait ? 9 : 5.4 - story * 0.7;
    D += close * (portrait ? 7 : 4.2);
    const hh = D * tanH, hw = hh * aspect;
    const tagY = RAIL_Y - 0.55 - HOLE_Y;
    let cx, cy;
    if (portrait) { cx = 0; cy = tagY - 0.52 * hh; }
    else { cx = -0.48 * hw; cy = tagY + 0.05; }
    cx += close * ((portrait ? 0.7 : 1.3) - cx);
    cy += close * ((portrait ? 0.1 : -0.1) - cy);
    camera.position.set(cx + px * 0.08, cy + 0.1 - py * 0.05, D);
    camera.lookAt(cx, cy, 0);
  }

  return {
    resize() {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    },
    setPointer(x, y) { px = x; py = y; },
    setT(next) {
      t = next;
      const r = t < 1.5 ? 1 : t < 2.5 ? 2 : t < 3.5 ? 3 : 4;
      const swap = t > 4.5;
      if (r !== rows || swap !== swapped) {
        if (r !== rows && !swap) hero.vel += 0.9;
        rows = r; swapped = swap;
        main.draw(swap ? NEW : MAIN, swap ? 2 : rows);
      }
      const tear = swap ? 0 : smooth(3.45, 3.95, t);
      tapeL.rotation.y = -tear * 1.9; tapeR.rotation.y = tear * 1.7;
      tapeL.position.z = tapeR.position.z = DEPTH / 2 + 0.002 + tear * 0.05;
      const s = swap ? 0 : smooth(3.8, 4.05, t);
      stamp.material.opacity = s * 0.92; stamp.scale.setScalar(1.18 - 0.18 * s);
      rack.forEach(h => { h.pivot.visible = t > 4.5; });
      // the clasp pops out as the tape tears; a new memory gets a fresh, live bolt
      const pop = swap ? 0 : smooth(3.4, 3.9, t);
      bolt.position.set(SEAT.x + pop * 0.35, SEAT.y - pop * pop * 1.4, SEAT.z + pop * 0.35);
      bolt.rotation.set(pop * 0.9, pop * 1.6, -0.08 - pop * 2.4);
      live = 1 - pop;
    },
    frame(time, still) {
      const dt = Math.min(0.05, (time - last) / 1000 || 0.016); last = time;
      // damped pendulum, nudged when the custody record changes
      hero.vel += (-9 * hero.angle - 1.6 * hero.vel) * dt;
      hero.angle += hero.vel * dt;
      const idle = still ? 0 : Math.sin(time / 1700) * 0.025;
      hero.pivot.rotation.z = hero.angle * 0.12 + idle;
      hero.pivot.rotation.y = (still ? 0 : px * 0.22) + Math.sin(time / 2300) * (still ? 0 : 0.05);
      rack.forEach(h => { h.pivot.rotation.z = still ? 0 : Math.sin(time / 1900 + h.phase) * 0.03; h.pivot.rotation.y = still ? 0 : Math.sin(time / 2600 + h.phase) * 0.12; });
      // live current: a slow orange breath in the bolt while the memory is valid
      const hum = live * (still ? 0.6 : 0.45 + 0.25 * Math.sin(time / 420) + 0.1 * Math.sin(time / 97));
      bolt.userData.face.emissiveIntensity = hum * 0.12; bolt.userData.side.emissiveIntensity = hum * 0.45;
      glow.intensity = hum * 0.55;
      frameCamera();
      renderer.render(scene, camera);
    },
  };
}
