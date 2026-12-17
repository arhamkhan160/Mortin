import { existsSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { ArmName, BenchFixture } from "./types.ts";

export interface DriverContext {
  root: string;
  workdir: string;
  fixture: BenchFixture;
  arm: ArmName;
  prompt: string;
  maxTurns: number;
  compactionEvery: number;
}

export interface DriverOutcome {
  turns: number;
  compactions: number;
  transcript: string;
  tokens_input?: number;
  tokens_output?: number;
  error?: string;
}

export interface BenchDriver {
  readonly name: string;
  /** False means the numbers are a harness rehearsal, never a model result. */
  readonly measured: boolean;
  run(ctx: DriverContext): Promise<DriverOutcome>;
}

function git(workdir: string, args: readonly string[]) {
  return spawnSync("git", args, {
    cwd: workdir,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  });
}

function fixtureDir(root: string, fixture: BenchFixture): string {
  return path.dirname(path.join(root, fixture.setup));
}

/**
 * Does nothing. Proves the whole pipeline runs unattended and produces a full
 * table; every `tests_pass` cell is honestly 0 because no agent worked.
 */
export const noopDriver: BenchDriver = {
  name: "noop",
  measured: false,
  async run(ctx) {
    return { turns: 0, compactions: 0, transcript: "", error: undefined };
  },
};

/**
 * Applies the fixture's reference `fix.patch`. This is a rehearsal of the
 * harness (clone → setup → agent seam → verify → metrics → report), not a
 * measurement of a model. Results carry `measured: false`.
 */
export const fixtureDriver: BenchDriver = {
  name: "fixture",
  measured: false,
  async run(ctx) {
    const patch = path.join(fixtureDir(ctx.root, ctx.fixture), "fix.patch");
    if (!existsSync(patch)) {
      return { turns: 0, compactions: 0, transcript: "", error: `missing ${patch}` };
    }
    const applied = git(ctx.workdir, ["apply", "--whitespace=nowarn", patch]);
    if (applied.status !== 0) {
      return {
        turns: 0,
        compactions: 0,
        transcript: "",
        error: `git apply fix.patch failed: ${applied.stderr.trim() || applied.stdout.trim()}`,
      };
    }
    const diff = git(ctx.workdir, ["diff", "--stat", "HEAD"]);
    return { turns: 1, compactions: 0, transcript: diff.stdout.trim(), error: undefined };
  },
};

const DRIVERS: readonly BenchDriver[] = [noopDriver, fixtureDriver];

export function resolveDriver(name: string): BenchDriver {
  const driver = DRIVERS.find((d) => d.name === name);
  if (!driver) {
    const names = DRIVERS.map((d) => d.name).join(" | ");
    throw new Error(
      `unknown bench driver "${name}" (available: ${names}). A live model driver must ` +
        "implement the BenchDriver seam in bench/driver.ts; see docs/bench.md.",
    );
  }
  return driver;
}

export const DRIVER_NAMES = DRIVERS.map((d) => d.name);
