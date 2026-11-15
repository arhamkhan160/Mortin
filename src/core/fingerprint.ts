import { createHash } from "node:crypto";

/** Normalize line endings only (§9.1). Nothing else is normalized. */
export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

/** Split normalized text into lines. A trailing newline does not add a line. */
export function splitLines(text: string): string[] {
  const normalized = normalizeLineEndings(text);
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export function sha16(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
}

/** sha256(join("\n", lines[start..end])) first 16 hex, 1-based inclusive. */
export function fingerprintLines(lines: readonly string[]): string {
  return sha16(normalizeLineEndings(lines.join("\n")));
}

export function fingerprintRange(allLines: readonly string[], start: number, end: number): string {
  assertRange(start, end, allLines.length);
  return fingerprintLines(allLines.slice(start - 1, end));
}

export class RangeError extends Error {
  constructor(start: number, end: number, length: number) {
    super(`line range ${start}-${end} is outside 1-${length}`);
    this.name = "RangeError";
  }
}

export function assertRange(start: number, end: number, length: number): void {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > length) {
    throw new RangeError(start, end, length);
  }
}
