/**
 * Statistics for the evaluation (docs/eval-plan.md). Deterministic: every
 * resample uses a seeded generator, so a report rebuilds byte-identical.
 */

/** mulberry32: small, fast, good enough for resampling. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Interval {
  estimate: number;
  lo: number;
  hi: number;
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return Number.NaN;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const next = sorted[base + 1] ?? sorted[base]!;
  return sorted[base]! + (next - sorted[base]!) * (pos - base);
}

/**
 * Percentile bootstrap over independent units (tasks, repos, sessions).
 * Resample units, not rows: rows inside one unit are correlated.
 */
export function bootstrap<T>(
  units: readonly T[],
  statistic: (sample: readonly T[]) => number,
  options: { iterations?: number; seed?: number; alpha?: number } = {},
): Interval {
  const iterations = options.iterations ?? 2000;
  const alpha = options.alpha ?? 0.05;
  const next = rng(options.seed ?? 1);
  const estimate = statistic(units);
  if (units.length === 0) return { estimate, lo: Number.NaN, hi: Number.NaN };
  const stats: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const sample: T[] = [];
    for (let j = 0; j < units.length; j++) sample.push(units[Math.floor(next() * units.length)]!);
    const s = statistic(sample);
    if (Number.isFinite(s)) stats.push(s);
  }
  stats.sort((a, b) => a - b);
  return { estimate, lo: quantile(stats, alpha / 2), hi: quantile(stats, 1 - alpha / 2) };
}

/** Ratio of sums, the right pooled rate for clustered counts. */
export function ratioOfSums<T>(num: (u: T) => number, den: (u: T) => number): (sample: readonly T[]) => number {
  return (sample) => {
    let n = 0;
    let d = 0;
    for (const u of sample) {
      n += num(u);
      d += den(u);
    }
    return d === 0 ? Number.NaN : n / d;
  };
}

function normalCdf(z: number): number {
  // Abramowitz-Stegun 7.1.26; error < 1.5e-7.
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/**
 * Two-sided Wilcoxon signed-rank test on paired differences, normal
 * approximation with tie correction. Zeros are dropped (Wilcoxon's method).
 * ponytail: normal approximation; use exact tables if n < 10 matters.
 */
export function wilcoxon(diffs: readonly number[]): { n: number; w: number; p: number } {
  const nz = diffs.filter((d) => d !== 0);
  const n = nz.length;
  if (n === 0) return { n, w: 0, p: 1 };
  const order = nz.map((d, i) => ({ a: Math.abs(d), i })).sort((x, y) => x.a - y.a);
  const ranks = new Array<number>(n);
  let tie = 0;
  for (let i = 0; i < n; ) {
    let j = i;
    while (j + 1 < n && order[j + 1]!.a === order[i]!.a) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[order[k]!.i] = r;
    const t = j - i + 1;
    tie += t * t * t - t;
    i = j + 1;
  }
  let wPlus = 0;
  for (let i = 0; i < n; i++) if (nz[i]! > 0) wPlus += ranks[i]!;
  const mean = (n * (n + 1)) / 4;
  const sd = Math.sqrt((n * (n + 1) * (2 * n + 1)) / 24 - tie / 48);
  if (sd === 0) return { n, w: wPlus, p: 1 };
  const z = (wPlus - mean - Math.sign(wPlus - mean) * 0.5) / sd;
  return { n, w: wPlus, p: Math.min(1, 2 * (1 - normalCdf(Math.abs(z)))) };
}

/** Holm-Bonferroni adjusted p-values, in the input order. */
export function holm(pvalues: readonly number[]): number[] {
  const m = pvalues.length;
  const order = pvalues.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const out = new Array<number>(m);
  let running = 0;
  order.forEach(({ p, i }, k) => {
    running = Math.max(running, Math.min(1, (m - k) * p));
    out[i] = running;
  });
  return out;
}
