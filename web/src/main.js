import { mountBulb } from './bulb.js';
import { renderBenchmark } from './bench.js';
import { wireCopy } from './copy.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

function mount(sel, opts) {
  const canvas = document.querySelector(sel);
  try { return mountBulb(canvas, { still: reduce, ...opts }); }
  catch (err) { canvas.closest('[data-scene]')?.classList.add('is-still'); console.warn('WebGL unavailable', err); return null; }
}

// the bulb glows brighter the further down the page you are: dim at the top of the hero, brighter as it
// leaves, then past full (blazing) by the end of the checks section, where the second bulb stays in view
const hero = mount('[data-bulb="hero"]');
const how = mount('[data-bulb="how"]', { scale: 0.92 });
const heroSec = document.querySelector('.hero'), howSec = document.getElementById('how');
const clamp = v => Math.min(1, Math.max(0, v));
function onScroll() {
  const vh = innerHeight;
  hero?.glow(0.3 + 0.5 * clamp(scrollY / (heroSec.offsetHeight * 0.8)));
  const r = howSec.getBoundingClientRect();
  how?.glow(0.8 + 0.6 * clamp((vh * 0.5 - r.top) / (r.height - vh * 0.5)));
}
addEventListener('scroll', onScroll, { passive: true });
addEventListener('resize', onScroll);
onScroll();

// a bad contact: the hero bulb flickers for a moment every few seconds
let heroTimer = 0;
const heroLoop = () => { heroTimer = setTimeout(() => { hero?.flicker(true); heroTimer = setTimeout(() => { hero?.flicker(false); heroLoop(); }, 900); }, 5200); };
if (hero && !reduce) heroLoop();
// the bulb turns toward a real mouse only: touch would fire a false pointer on every tap
if (matchMedia('(hover: hover) and (pointer: fine)').matches) addEventListener('pointermove', e => hero?.pointer(e.clientX / innerWidth * 2 - 1), { passive: true });

// the pause button on each moving bulb (WCAG 2.2.2)
document.querySelectorAll('[data-bulb-pause]').forEach(btn => btn.addEventListener('click', () => {
  const on = btn.getAttribute('aria-pressed') !== 'true';
  btn.setAttribute('aria-pressed', on);
  btn.classList.toggle('is-paused', on);
  btn.setAttribute('aria-label', on ? 'Play the bulb' : 'Pause the bulb');
  const bulb = btn.dataset.bulbPause === 'hero' ? hero : how;
  bulb?.pause(on);
  if (bulb === hero) { clearTimeout(heroTimer); hero.flicker(false); if (!on) heroLoop(); }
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
