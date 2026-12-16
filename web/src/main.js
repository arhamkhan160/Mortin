import Lenis from 'lenis';
import { createScene } from './scene.js';
import { renderBenchmark } from './bench.js';
import { wireCopy } from './copy.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- smooth scroll ----
const lenis = reduce ? null : new Lenis({ lerp: 0.09 });
document.querySelectorAll('a[href^="#"]').forEach(a => a.addEventListener('click', e => {
  const el = document.querySelector(a.getAttribute('href'));
  if (!el) return;
  e.preventDefault();
  lenis ? lenis.scrollTo(el, { duration: 1.4 }) : el.scrollIntoView();
  if (a.getAttribute('href') === '#main') el.focus?.();
}));

// ---- hero entrance ----
document.querySelectorAll('[data-enter]').forEach((el, i) => el.style.setProperty('--i', i));
requestAnimationFrame(() => document.documentElement.classList.add('is-ready'));

// ---- scene ----
const canvas = document.getElementById('scene');
let scene = null;
try { scene = createScene(canvas); } catch (err) { canvas.remove(); console.warn('WebGL unavailable', err); }

const sections = [...document.querySelectorAll('[data-scene]')];
let tops = [];
const measure = () => { tops = sections.map(s => s.getBoundingClientRect().top + scrollY); };
measure();
addEventListener('resize', () => { measure(); scene?.resize(); });
addEventListener('load', measure);

function sceneT(y) {
  let i = 0;
  while (i < tops.length - 1 && y >= tops[i + 1]) i++;
  if (i === tops.length - 1) return i;
  return i + (y - tops[i]) / (tops[i + 1] - tops[i]);
}

addEventListener('pointermove', e => scene?.setPointer(e.clientX / innerWidth * 2 - 1, e.clientY / innerHeight * 2 - 1), { passive: true });

// ---- chapter steps light up with the check ----
const steps = [...document.querySelectorAll('.steps li')];
const nav = document.querySelector('.nav');
const bench = document.getElementById('benchmark');
const install = document.getElementById('install');

function tick(time) {
  lenis?.raf(time);
  const y = lenis ? lenis.scroll : scrollY;
  const t = sceneT(y);
  steps.forEach((li, i) => li.classList.toggle('is-on', t >= 1.95 + i * 0.2));

  const b = bench.getBoundingClientRect();
  nav.classList.toggle('is-light', b.top < 60 && b.bottom > 60);
  // the bright section covers the canvas: skip the GPU work
  const covered = b.top <= 0 && b.bottom >= innerHeight && install.getBoundingClientRect().top >= innerHeight;
  if (scene && !covered) { scene.setT(reduce ? Math.round(t) : t); scene.frame(reduce ? 0 : time); }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// ---- benchmark ----
renderBenchmark(bench);

// ---- install tabs ----
const tabs = [...document.querySelectorAll('[role="tab"]')];
function select(tab) {
  tabs.forEach(t => {
    const on = t === tab;
    t.setAttribute('aria-selected', on);
    t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
  });
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => select(tab));
  tab.addEventListener('keydown', e => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    const next = tabs[(i + d + tabs.length) % tabs.length];
    select(next); next.focus();
  });
});

wireCopy();
