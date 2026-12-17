import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fsPath } from "../core/paths.ts";

export interface CaptureConfig {
  ownReadTools: boolean;
  structuralFacts: boolean;
  editAnchors: boolean;
  sweepOnCompaction: boolean;
}

export interface MortinConfig {
  vault: string;
  budgetTokens: number;
  compactionBudgetTokens: number;
  assumptionBudget: number;
  patchFileLimit: number;
  recentAccessWindow: number;
  autoFactBudget: number;
  maxFactsPerFile: number;
  verifyCandidatesMax: number;
  /** §17.2 `nofp` arm: injection on, fingerprints off (nothing goes stale). */
  verify: { enabled: boolean };
  capture: CaptureConfig;
  watch: { enabled: boolean; ignore: string[] };
  git: { useHooks: boolean };
  redact: { enabled: boolean; patterns: string[] };
}

export const DEFAULT_CONFIG: MortinConfig = {
  vault: ".mortin/vault.db",
  budgetTokens: 1200,
  compactionBudgetTokens: 1500,
  assumptionBudget: 8,
  patchFileLimit: 3,
  recentAccessWindow: 8,
  autoFactBudget: 200,
  maxFactsPerFile: 2,
  verifyCandidatesMax: 40,
  verify: { enabled: true },
  capture: {
    ownReadTools: true,
    structuralFacts: true,
    editAnchors: true,
    sweepOnCompaction: true,
  },
  watch: {
    enabled: false,
    ignore: ["node_modules", "dist", "build", "out", ".git", ".mortin", "**/*.map"],
  },
  git: { useHooks: false },
  redact: { enabled: false, patterns: [] },
};

export interface LoadedConfig {
  config: MortinConfig;
  warnings: string[];
  source: string | null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function numberOr(v: unknown, fallback: number, min: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.floor(v));
}

function boolOr(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

/** Deep-ish merge restricted to the documented keys; unknown keys are ignored. */
export function mergeConfig(base: MortinConfig, overrides: unknown): MortinConfig {
  if (!isRecord(overrides)) return base;
  const o = overrides;
  const capture = isRecord(o.capture) ? o.capture : {};
  const watch = isRecord(o.watch) ? o.watch : {};
  const git = isRecord(o.git) ? o.git : {};
  const redact = isRecord(o.redact) ? o.redact : {};
  const verify = isRecord(o.verify) ? o.verify : {};
  return {
    vault: typeof o.vault === "string" && o.vault.length > 0 ? o.vault : base.vault,
    budgetTokens: numberOr(o.budgetTokens, base.budgetTokens, 100),
    compactionBudgetTokens: numberOr(o.compactionBudgetTokens, base.compactionBudgetTokens, 100),
    assumptionBudget: numberOr(o.assumptionBudget, base.assumptionBudget, 0),
    patchFileLimit: numberOr(o.patchFileLimit, base.patchFileLimit, 1),
    recentAccessWindow: numberOr(o.recentAccessWindow, base.recentAccessWindow, 1),
    autoFactBudget: numberOr(o.autoFactBudget, base.autoFactBudget, 0),
    maxFactsPerFile: numberOr(o.maxFactsPerFile, base.maxFactsPerFile, 0),
    verifyCandidatesMax: numberOr(o.verifyCandidatesMax, base.verifyCandidatesMax, 0),
    verify: { enabled: boolOr(verify.enabled, base.verify.enabled) },
    capture: {
      ownReadTools: boolOr(capture.ownReadTools, base.capture.ownReadTools),
      structuralFacts: boolOr(capture.structuralFacts, base.capture.structuralFacts),
      editAnchors: boolOr(capture.editAnchors, base.capture.editAnchors),
      sweepOnCompaction: boolOr(capture.sweepOnCompaction, base.capture.sweepOnCompaction),
    },
    watch: {
      enabled: boolOr(watch.enabled, base.watch.enabled),
      ignore: Array.isArray(watch.ignore)
        ? watch.ignore.filter((v): v is string => typeof v === "string")
        : base.watch.ignore,
    },
    git: { useHooks: boolOr(git.useHooks, base.git.useHooks) },
    redact: {
      enabled: boolOr(redact.enabled, base.redact.enabled),
      patterns: Array.isArray(redact.patterns)
        ? redact.patterns.filter((v): v is string => typeof v === "string")
        : base.redact.patterns,
    },
  };
}

/**
 * `mortin.json` at the repo root is optional. Plugin options from
 * `opencode.json(c)` arrive through the same merge path.
 */
export function loadConfig(root: string, overrides?: unknown): LoadedConfig {
  const file = path.join(root, "mortin.json");
  const warnings: string[] = [];
  let source: string | null = null;
  let config = DEFAULT_CONFIG;
  if (existsSync(fsPath(file))) {
    try {
      const parsed = JSON.parse(readFileSync(fsPath(file), "utf8")) as unknown;
      config = mergeConfig(config, parsed);
      source = file;
    } catch (err) {
      warnings.push(`mortin.json could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (overrides !== undefined) config = mergeConfig(config, overrides);

  // v1.1 keys are accepted and ignored; they must not change behaviour (§14).
  if (config.watch.enabled) {
    warnings.push("watch.enabled is a v1.1 optimisation and has no effect in v1 (no watcher runs)");
  }
  if (config.git.useHooks) {
    warnings.push("git.useHooks is a v1.1 optimisation and has no effect in v1 (no hooks are installed)");
  }
  if (!config.capture.ownReadTools) {
    warnings.push(
      "capture.ownReadTools=false is the fallback path only: capture becomes best-effort and the benchmark must record it",
    );
  }
  return { config, warnings, source };
}

export function vaultPath(root: string, config: MortinConfig): string {
  return path.resolve(root, config.vault);
}
