/**
 * §17.4 `root_cause_correct`: token-overlap between what the agent concluded and
 * the fixture's expected root cause. Deliberately simple and deterministic; it
 * is a coarse check, and the fixture also has a failing test that must pass.
 *
 * Only called for measured (live-model) runs. A rehearsal driver cannot score a
 * root cause because no model wrote one.
 */

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "because", "by", "does", "for",
  "from", "has", "in", "is", "it", "its", "of", "on", "or", "that", "the",
  "then", "this", "to", "when", "where", "which", "while", "with",
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((token) => token.length > 2 && !STOPWORDS.has(token));
}

/** Fraction of the expected root cause's distinctive tokens present in the text. */
export function overlapScore(text: string, expected: string): number {
  const expectedTokens = new Set(tokenize(expected));
  if (expectedTokens.size === 0) return 0;
  const found = new Set(tokenize(text));
  let hits = 0;
  for (const token of expectedTokens) if (found.has(token)) hits++;
  return hits / expectedTokens.size;
}

export const ROOT_CAUSE_THRESHOLD = 0.5;

export function rootCauseMatches(text: string, expected: string): boolean {
  return overlapScore(text, expected) >= ROOT_CAUSE_THRESHOLD;
}
