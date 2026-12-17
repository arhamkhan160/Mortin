// Numbers from bench/results/hallucination-cases.md (run 2026-12-13).
const ARMS = [
  { name: 'Mortin', recall: 100, hall: 0, us: true },
  { name: 'agentmemory', recall: 100, hall: 16.7 },
  { name: 'memorix, suspects served', recall: 100, hall: 5.7, short: 'memorix (susp.)' },
  { name: 'Serena', recall: 66.7, hall: 0 },
  { name: 'Aider repo map', recall: 58.7, hall: 0 },
  { name: 'memorix', recall: 6.0, hall: 0 },
];

// per case: o = clean, x = served a false claim, - = served nothing. Column order as ARMS.
const CASES = [
  ['C01', 'Unrelated edit in the same file', 'ooooo-'],
  ['C02', 'Bodies rewritten, signatures kept', 'ooooo-'],
  ['C03', 'Signature changed', 'oxxoo-'],
  ['C04', 'Constant value changed', 'oxxoo-'],
  ['C05', 'Symbol renamed', 'oxooo-'],
  ['C06', 'Symbol deleted', 'oxooo-'],
  ['C07', 'Code inserted above', 'ooooo-'],
  ['C08', 'Lines shifted, then a constant changed', 'oxxoo-'],
  ['C09', 'Whitespace-only reformat', 'ooooo-'],
  ['C10', 'Comments added', 'ooooo-'],
  ['C11', 'Changed, then reverted', 'oxxooo'],
  ['C12', 'File renamed', '-x----'],
  ['C13', 'File deleted', '-x----'],
  ['C14', 'Function moved within the file', 'ooooo-'],
  ['C15', 'Drift over several commits', 'oxxoo-'],
];

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, text) => {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  if (text != null) n.textContent = text;
  return n;
};

function scatter(svg) {
  const L = 56, Rr = 528, T = 28, B = 306;
  const x = v => L + (v / 100) * (Rr - L), y = v => B - (v / 20) * (B - T);
  for (const v of [0, 5, 10, 15, 20]) {
    svg.append(el('line', { x1: L, x2: Rr, y1: y(v), y2: y(v), stroke: 'rgba(10,22,64,.08)' }));
    svg.append(el('text', { x: L - 10, y: y(v) + 4, 'text-anchor': 'end' }, v + '%'));
  }
  for (const v of [0, 25, 50, 75, 100]) svg.append(el('text', { x: x(v), y: B + 22, 'text-anchor': 'middle' }, v + '%'));
  svg.append(el('text', { x: Rr, y: B + 44, 'text-anchor': 'end' }, 'recall: true claims still served'));
  svg.append(el('text', { x: L - 44, y: T - 12 }, 'false claims served'));
  // the winning corner
  svg.append(el('rect', { x: x(80), y: y(3), width: Rr - x(80) + 8, height: B - y(3) + 6, rx: 10, fill: 'rgba(47,107,255,.07)' }));

  const place = { 'Serena': [8, -14, 'start'], 'Aider repo map': [-8, -14, 'end'], 'memorix': [0, -14, 'start'], 'Mortin': [-14, -12, 'end'] };
  ARMS.forEach((a, i) => {
    const g = el('g', { class: 'pt', style: `--d:${i * 90}ms` });
    const cx = x(a.recall), cy = y(a.hall);
    if (a.us) g.append(el('circle', { class: 'halo', cx, cy, r: 16, fill: 'rgba(47,107,255,.18)' }));
    g.append(el('circle', { cx, cy, r: a.us ? 8 : 6, fill: a.us ? '#2f6bff' : a.hall > 0 ? '#ff4d5e' : '#0a1640' }));
    const [dx, dy, anchor] = place[a.name] || [-12, 4, 'end'];
    g.append(el('text', { class: 'lbl' + (a.us ? ' lbl--win' : ''), x: cx + dx, y: cy + dy, 'text-anchor': anchor }, (a.short || a.name) + (a.hall ? `  ${a.hall}%` : '')));
    svg.append(g);
  });
}

function cases(box) {
  const t = document.createElement('table');
  t.innerHTML = `<thead><tr><th scope="col">Code change</th>${ARMS.map(a => `<th scope="col"${a.us ? ' class="is-us"' : ''}>${a.short || a.name}</th>`).join('')}</tr></thead>`;
  const tb = document.createElement('tbody');
  const word = { o: 'no false claims', x: 'served a false claim', '-': 'served nothing' };
  const cls = { o: 'ok', x: 'bad', '-': 'none' };
  CASES.forEach(([id, label, row], r) => {
    tb.insertAdjacentHTML('beforeend', `<tr><td><span class="mono">${id}</span>${label}</td>${[...row].map((c, i) =>
      `<td${ARMS[i].us ? ' class="is-us"' : ''}><span class="cell cell--${cls[c]}" style="transition-delay:${r * 30 + i * 20}ms" role="img" aria-label="${ARMS[i].name}: ${word[c]}"></span></td>`).join('')}</tr>`);
  });
  t.append(tb);
  box.append(t);
}

function count(node) {
  const to = +node.dataset.count, suf = node.dataset.suffix || '';
  if (!to) return;
  const t0 = performance.now(), dur = 1400;
  const step = now => {
    const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 4);
    node.textContent = Math.round(to * e) + suf;
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function renderBenchmark(root) {
  scatter(root.querySelector('.scatter'));
  cases(root.querySelector('.cases'));
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const io = new IntersectionObserver(entries => entries.forEach(e => {
    if (!e.isIntersecting) return;
    e.target.classList.add('is-in');
    if (!reduce) e.target.querySelectorAll('[data-count]').forEach(count);
    io.unobserve(e.target);
  }), { threshold: 0.3 });
  [root.querySelector('.scatter'), root.querySelector('.cases'), root.querySelector('.stats')].forEach(n => io.observe(n));
}
