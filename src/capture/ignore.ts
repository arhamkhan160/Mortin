import path from "node:path";
import { toVaultPath } from "../core/paths.ts";
import type { MortinConfig } from "../plugin/config.ts";
import { vaultPath } from "../plugin/config.ts";

const DEFAULT_IGNORED_DIRS = [".git", ".mortin", "node_modules", "dist", "build", "out"];

/** Directories capture never walks or anchors. Read_code may still read them. */
export function isIgnoredPath(rel: string, root: string, config: MortinConfig): boolean {
  const clean = toVaultPath(rel);
  if (clean.length === 0 || clean.startsWith("../")) return true;
  const parts = clean.split("/");
  if (parts.some((p) => DEFAULT_IGNORED_DIRS.includes(p))) return true;
  if (parts.some((p) => config.watch.ignore.includes(p))) return true;
  if (clean.endsWith(".map")) return true;
  const vault = toVaultPath(path.relative(root, vaultPath(root, config)));
  if (vault.length > 0 && (clean === vault || clean.startsWith(`${vault}-`))) return true;
  return false;
}
