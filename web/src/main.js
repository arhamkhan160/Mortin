import { mountBulb } from './bulb.js';
import { renderBenchmark } from './bench.js';
import { wireCopy } from './copy.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

function mount(sel, opts) {
  const canvas = document.querySelector(sel);
  try { return mountBulb(canvas, { still: reduce, ...opts }); }
  catch (err) { canvas.closest('[data-scene]')?.classList.add('is-still'); console.warn('WebGL unavailable', err); return null; }
}

// hero: the bulb switches on, then a bad contact makes it flicker for a moment every few seconds
const hero = mount('[data-bulb="hero"]');
let heroTimer = 0;
const heroLoop = () => { heroTimer = setTimeout(() => { hero?.set('flicker'); heroTimer = setTimeout(() => { hero?.set('lit'); heroLoop(); }, 900); }, 5200); };
if (hero && !reduce) heroLoop();
addEventListener('pointermove', e => hero?.pointer(e.clientX / innerWidth * 2 - 1), { passive: true });

// how it works: the step crossing the middle of the screen sets the bulb's state
const how = mount('[data-bulb="how"]', { scale: 0.92 });
const steps = [...document.querySelectorAll('.how__steps li')];
const label = document.querySelector('[data-how-state]');
const words = { lit: 'Verified', flicker: 'Re-checking', dead: 'Withheld' };
const io = new IntersectionObserver(entries => entries.forEach(e => {
  if (!e.isIntersecting) return;
  const st = e.target.dataset.state;
  how?.set(st);
  label.textContent = words[st];
  label.dataset.state = st;
}), { rootMargin: '-45% 0px -45% 0px' });
steps.forEach(s => io.observe(s));

// the pause button on each moving bulb (WCAG 2.2.2)
document.querySelectorAll('[data-bulb-pause]').forEach(btn => btn.addEventListener('click', () => {
  const on = btn.getAttribute('aria-pressed') !== 'true';
  btn.setAttribute('aria-pressed', on);
  btn.classList.toggle('is-paused', on);
  btn.setAttribute('aria-label', on ? 'Play the bulb' : 'Pause the bulb');
  const bulb = btn.dataset.bulbPause === 'hero' ? hero : how;
  bulb?.pause(on);
  if (bulb === hero) { clearTimeout(heroTimer); hero.set('lit'); if (!on) heroLoop(); }
}));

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
