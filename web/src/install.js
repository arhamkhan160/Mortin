import { createScene } from './scene.js';
import { wireCopy } from './copy.js';

document.querySelectorAll('[data-enter]').forEach((el, i) => el.style.setProperty('--i', i));
requestAnimationFrame(() => document.documentElement.classList.add('is-ready'));

// The same scene, parked where kept memories orbit, ready to serve.
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const canvas = document.getElementById('scene');
try {
  const scene = createScene(canvas, { x: 4.2 });
  scene.setT(4.35);
  addEventListener('resize', scene.resize);
  addEventListener('pointermove', e => scene.setPointer(e.clientX / innerWidth * 2 - 1, e.clientY / innerHeight * 2 - 1), { passive: true });
  const loop = time => { scene.frame(reduce ? 0 : time); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
} catch { canvas.remove(); }

wireCopy();
