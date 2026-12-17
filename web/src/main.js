import { mountBulb } from './bulb.js';
import { renderBenchmark } from './bench.js';
import { wireCopy } from './copy.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

// one bulb behind the whole page. Scroll is its only input: it glows brighter the further down you are, and it
// moves to a new place for each section, clear of that section's text
let bulb = null;
const world = document.querySelector('.world');
try { bulb = mountBulb(world.querySelector('canvas')); }
catch (err) { world.classList.add('is-still'); console.warn('WebGL unavailable', err); }

// where the bulb stands while each section holds the screen (x, y: -1..1 of the screen; s: size)
const spots = {
  top: { x: 0.45, y: -0.12, s: 0.85 },
  session: { x: 0.62, y: 0.05, s: 1.25 },
  how: { x: 0.5, y: -0.02, s: 1.1 },
  benchmark: { x: 0.62, y: 0.1, s: 1.35 },
  install: { x: 0.6, y: -0.05, s: 1.1 },
  faq: { x: -0.72, y: 0.05, s: 1.0 },
  contact: { x: 0, y: 0.1, s: 1.6 },
};
const scenes = [document.querySelector('.hero'), ...document.querySelectorAll('main > section:not(.hero)'), document.getElementById('contact')];
const ids = ['top', ...scenes.slice(1).map(el => el.id)];
const foot = document.getElementById('contact');
// a reload starts at the top: restored at the foot, the page would open inside the burst's light
history.scrollRestoration = 'manual';
let leaving = false, input = -1e9;
for (const t of ['wheel', 'touchmove', 'keydown']) addEventListener(t, () => { input = performance.now(); }, { passive: true });
const ease = t => t * t * (3 - 2 * t);
const mix = (a, b, t) => a + (b - a) * t;
function place() {
  const max = document.documentElement.scrollHeight - innerHeight, p = max > 0 ? scrollY / max : 0;
  // the section the screen is in, and how far the next one has come up
  let i = 0;
  while (i < scenes.length - 1 && scenes[i + 1].getBoundingClientRect().top < innerHeight - 1) i++;
  const next = scenes[i + 1], t = next ? ease(Math.min(1, Math.max(0, 1 - next.getBoundingClientRect().top / innerHeight))) : 0;
  const a = spots[ids[i]], b = next ? spots[ids[i + 1]] : a;
  const narrow = innerWidth < 768;
  // between two sections the bulb lunges at the viewer and whips round, then settles in its new place
  const lunge = Math.sin(Math.PI * t);
  // the run past the footer: scrolling through it bursts the bulb
  const runH = parseFloat(getComputedStyle(foot).paddingBottom) - 48, runTop = foot.getBoundingClientRect().bottom - runH;
  const burst = Math.min(1, Math.max(0, (innerHeight - runTop) / runH));
  const at = {
    glow: 0.25 + 1.25 * p,
    x: mix(a.x, b.x, t) * (narrow ? 0.15 : 1), y: mix(a.y, b.y, t) + (narrow ? 0.12 : 0) - lunge * 0.15,
    s: mix(a.s, b.s, t) * (narrow ? 0.9 : 1) * (1 + lunge * 0.9) * (1 + burst * 0.6),
    turn: reduce ? 0 : p * Math.PI * 2 + lunge * 1.4,
    burst,
  };
  document.documentElement.style.setProperty('--flash', Math.max(0, (burst - 0.35) / 0.65) ** 2);
  // only a visitor's own scroll leaves: a restored scroll position (a reload at the foot) or a jump link never does
  if (burst > 0.985 && !leaving && performance.now() - input < 800) leave();
  // reduced motion: the bulb still brightens with scroll but stays where it is
  if (reduce) { at.s = 1.1 * (1 + burst * 0.6); at.x = narrow ? 0 : 0.5; at.y = 0; at.s = 1.1; }
  bulb?.set(at);
}
// at the burst's end the light fills the screen and the download page opens out of it
function leave() {
  leaving = true;
  document.documentElement.classList.add('is-leaving');
  sessionStorage.setItem('mortin-burst', '1');
  setTimeout(() => { location.href = 'install.html'; }, reduce ? 200 : 650);
}
// back from the download page: whole bulb, back at the footer
addEventListener('pageshow', e => {
  if (!e.persisted) return;
  leaving = false; document.documentElement.classList.remove('is-leaving');
  scrollTo(0, document.getElementById('contact').offsetTop);
});
addEventListener('scroll', place, { passive: true });
addEventListener('resize', place);
place();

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
