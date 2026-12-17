import { createScene } from './scene.js';
import { renderBenchmark } from './bench.js';
import { wireCopy } from './copy.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
requestAnimationFrame(() => document.documentElement.classList.add('is-ready'));

const canvas = document.getElementById('scene');
let scene = null;
try { scene = createScene(canvas); scene.resize(); } catch (err) { canvas.remove(); console.warn('WebGL unavailable', err); }

// Scroll position as a scene time: each [data-t] marker owns a value, and t runs between
// neighbouring markers as their centres pass the middle of the screen.
const marks = [...document.querySelectorAll('[data-t]')].map(el => ({ el, v: +el.dataset.t }));
let centres = [];
const measure = () => { centres = marks.map(m => { const r = m.el.getBoundingClientRect(); return r.top + scrollY + r.height / 2; }); };
measure();
addEventListener('resize', () => { measure(); scene?.resize(); });
addEventListener('load', measure);
document.fonts.ready.then(measure);

function sceneT() {
  const y = scrollY + innerHeight / 2;
  if (y <= centres[0]) return marks[0].v;
  for (let i = 0; i < marks.length - 1; i++) {
    if (y < centres[i + 1]) return marks[i].v + (marks[i + 1].v - marks[i].v) * (y - centres[i]) / (centres[i + 1] - centres[i]);
  }
  return marks[marks.length - 1].v;
}

addEventListener('pointermove', e => scene?.setPointer(e.clientX / innerWidth * 2 - 1, e.clientY / innerHeight * 2 - 1), { passive: true });

const bar = document.querySelector('.bar');
const papers = [...document.querySelectorAll('.paper, .tape')];
function tick(time) {
  // the top bar takes the colour of whatever is under it
  bar.classList.toggle('is-paper', papers.some(p => { const r = p.getBoundingClientRect(); return r.top < 40 && r.bottom > 40; }));
  // paper sections hide the canvas completely: skip the GPU work then
  const covered = papers.some(p => { const r = p.getBoundingClientRect(); return r.top <= 0 && r.bottom >= innerHeight; });
  if (scene && !covered) { scene.setT(sceneT()); scene.frame(time, reduce); }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

renderBenchmark(document.getElementById('benchmark'));
wireCopy();

// install tabs (WAI-ARIA tabs: arrows move between them)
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
