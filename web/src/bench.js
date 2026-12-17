// Numbers from bench/results/hallucination-cases.md (run 2026-12-13).
const ARMS = [
  { name: 'Mortin', false: 0, falseNote: '0 of 300', recall: 100, us: true },
  { name: 'agentmemory', false: 16.7, falseNote: '60 of 360', recall: 100 },
  { name: 'memorix, suspects served', short: 'memorix (suspects)', false: 5.7, falseNote: '18 of 318', recall: 100 },
  { name: 'Serena', false: 0, recall: 66.7 },
  { name: 'Aider repo map', short: 'Aider', false: 0, recall: 58.7 },
  { name: 'memorix', false: 0, recall: 6.0 },
];

// Per case: o = no false memory, x = served a false memory, - = served nothing. Columns follow ARMS.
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

const pct = v => `${v.toFixed(1)}%`;
// false-memory bars share a 20% scale so 16.7% reads as large; recall uses 100%.
const meter = (v, max, label, note, color, d) =>
  `<div class="meter"><i style="--v:${v / max};--c:${color};--d:${d}ms"></i><b>${label}${note ? `<small>${note}</small>` : ''}</b></div>`;

function ledger(body) {
  body.innerHTML = ARMS.map((a, i) => `<tr${a.us ? ' class="is-us"' : ''}>
    <td><span>${a.name}</span></td>
    <td data-label="False memories served">${meter(a.false, 20, pct(a.false), a.falseNote, a.false ? 'var(--void)' : 'var(--ink)', i * 90)}</td>
    <td data-label="True memories still served">${meter(a.recall, 100, pct(a.recall), '', a.us ? 'var(--tape)' : 'var(--ink)', i * 90 + 60)}</td>
  </tr>`).join('');
}

function cases(box) {
  const word = { o: 'no false memory', x: 'served a false memory', '-': 'served nothing' };
  const cls = { o: 'ok', x: 'bad', '-': 'none' };
  box.innerHTML = `<table>
    <caption class="sr">Result per code change and tool</caption>
    <thead><tr><th scope="col">Code change</th>${ARMS.map(a => `<th scope="col"${a.us ? ' class="is-us"' : ''}>${a.short || a.name}</th>`).join('')}</tr></thead>
    <tbody>${CASES.map(([id, label, row]) => `<tr><td><span>${id}</span>${label}</td>${[...row].map((c, i) =>
      `<td${ARMS[i].us ? ' class="is-us"' : ''}><span class="mk mk--${cls[c]}" role="img" aria-label="${ARMS[i].name}: ${word[c]}"></span></td>`).join('')}</tr>`).join('')}</tbody>
  </table>`;
}

export function renderBenchmark(root) {
  const body = root.querySelector('[data-ledger]');
  ledger(body);
  cases(root.querySelector('.cases__scroll'));
  const table = body.closest('table');
  new IntersectionObserver((entries, io) => entries.forEach(e => {
    if (e.isIntersecting) { table.classList.add('is-in'); io.disconnect(); }
  }), { threshold: 0.35 }).observe(table);
}
