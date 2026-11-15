import { existsSync, statSync } from "node:fs";
import path from "node:path";

/** Vault paths are always repo-relative with forward slashes. */
export function toVaultPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function isWindows(): boolean {
  return process.platform === "win32";
}

/** Case-insensitive comparison only on Windows (§28.1). */
export function samePath(a: string, b: string): boolean {
  const x = toVaultPath(a);
  const y = toVaultPath(b);
  return isWindows() ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/**
 * Windows long-path support. Node handles most paths, but the spec asks for
 * extended-length prefixes at the fs boundary (§28.1).
 */
export function fsPath(p: string): string {
  if (!isWindows()) return p;
  const abs = path.resolve(p);
  if (abs.startsWith("\\\\?\\")) return abs;
  if (abs.length < 250) return abs;
  if (abs.startsWith("\\\\")) return "\\\\?\\UNC\\" + abs.slice(2);
  return "\\\\?\\" + abs;
}

export class PathOutsideRootError extends Error {
  constructor(p: string) {
    super(`path is outside the repository root: ${p}`);
    this.name = "PathOutsideRootError";
  }
}

/**
 * Resolve a vault-relative path to an absolute fs path, refusing traversal
 * outside the root. Returns the forward-slash vault form and the fs path.
 */
export function resolveInside(root: string, rel: string): { vaultPath: string; absolute: string } {
  const vaultPath = toVaultPath(rel);
  if (vaultPath.length === 0) throw new PathOutsideRootError(rel);
  if (path.isAbsolute(vaultPath) || /^[A-Za-z]:/.test(vaultPath)) {
    throw new PathOutsideRootError(rel);
  }
  const rootAbs = path.resolve(root);
  const absolute = path.resolve(rootAbs, vaultPath);
  const relBack = path.relative(rootAbs, absolute);
  if (relBack.startsWith("..") || path.isAbsolute(relBack)) throw new PathOutsideRootError(rel);
  return { vaultPath, absolute };
}

export function fileExists(abs: string): boolean {
  try {
    return existsSync(fsPath(abs)) && statSync(fsPath(abs)).isFile();
  } catch {
    return false;
  }
}

export function isBinary(buf: Uint8Array): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/** Round-trip a path for messages: always forward slashes. */
export function displayPath(p: string): string {
  return toVaultPath(p);
}
