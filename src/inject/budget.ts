/** The spec's only token approximation: ceil(chars / 4) (§10.2). */
export function tokenEstimate(text: string): number {
  return Math.ceil(text.length / 4);
}

export function linesTokens(lines: readonly string[]): number {
  return tokenEstimate(lines.join("\n"));
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
