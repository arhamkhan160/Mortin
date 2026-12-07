/**
 * Memory and disk cost per arm.
 *
 * RAM: a sampler polls every process under the bench, every `intervalMs`, and
 * gives each one to the arm whose pattern matches it or its nearest matching
 * ancestor (so a language server started by Serena counts for Serena). Per arm
 * it keeps the peak of the summed working set. Processes that live shorter
 * than one interval can be missed: the peak is a lower bound.
 * The bench process itself hosts the in-process arms (Mortin, notes) and is
 * reported as `bench-process`. Shared services (Ollama, FalkorDB containers,
 * GPU memory) are reported apart, since every LLM arm uses the same ones.
 */
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

export interface ArmPattern {
  arm: string;
  match: RegExp;
}

interface Proc {
  pid: number;
  ppid: number;
  rss: number;
  cmd: string;
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", (c: string) => (out += c));
    p.on("close", () => resolve(out));
    p.on("error", () => resolve(""));
  });
}

async function processes(): Promise<Proc[]> {
  if (process.platform === "win32") {
    const json = await run("powershell", [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,CommandLine | ConvertTo-Json -Compress",
    ]);
    try {
      return (JSON.parse(json) as { ProcessId: number; ParentProcessId: number; WorkingSetSize: number; CommandLine: string | null }[]).map((p) => ({
        pid: p.ProcessId,
        ppid: p.ParentProcessId,
        rss: Number(p.WorkingSetSize),
        cmd: p.CommandLine ?? "",
      }));
    } catch {
      return [];
    }
  }
  return (await run("ps", ["-eo", "pid=,ppid=,rss=,args="]))
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]) * 1024, cmd: m[4]! }));
}

const GIB: Record<string, number> = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, kB: 1e3, MB: 1e6, GB: 1e9 };

async function sharedServices(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const line of (await run("docker", ["stats", "--no-stream", "--format", "{{.Name}} {{.MemUsage}}"])).split("\n")) {
    const m = /^(mortin-bench-\w+) ([\d.]+)(\w+)/.exec(line.trim());
    if (m) out[m[1]!] = Number(m[2]) * (GIB[m[3]!] ?? 1);
  }
  const vram = Number((await run("nvidia-smi", ["--query-gpu=memory.used", "--format=csv,noheader,nounits"])).trim().split("\n")[0]);
  if (Number.isFinite(vram) && vram > 0) out["gpu-vram"] = vram * 1024 ** 2;
  return out;
}

export class ResourceSampler {
  readonly peaks = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private tick = 0;

  private readonly patterns: readonly ArmPattern[];
  private readonly intervalMs: number;

  constructor(patterns: readonly ArmPattern[], intervalMs = 2000) {
    this.patterns = patterns;
    this.intervalMs = intervalMs;
  }

  private bump(key: string, bytes: number): void {
    if (bytes > (this.peaks.get(key) ?? 0)) this.peaks.set(key, bytes);
  }

  async sample(): Promise<void> {
    const all = await processes();
    const byPid = new Map(all.map((p) => [p.pid, p]));
    const sums = new Map<string, number>();
    const owner = (p: Proc): string | undefined => {
      for (let cur: Proc | undefined = p, hops = 0; cur && hops < 12; cur = byPid.get(cur.ppid), hops++) {
        if (cur.pid === process.pid) return undefined;
        const hit = this.patterns.find((a) => a.match.test(cur!.cmd));
        if (hit) return hit.arm;
      }
      return undefined;
    };
    const underBench = (p: Proc): boolean => {
      for (let cur: Proc | undefined = p, hops = 0; cur && hops < 12; cur = byPid.get(cur.ppid), hops++) if (cur.ppid === process.pid) return true;
      return false;
    };
    for (const p of all) {
      if (!underBench(p)) continue;
      const arm = owner(p);
      if (arm) sums.set(arm, (sums.get(arm) ?? 0) + p.rss);
    }
    for (const [arm, bytes] of sums) this.bump(arm, bytes);
    this.bump("bench-process", process.memoryUsage().rss);
    if (this.tick++ % 5 === 0) for (const [k, v] of Object.entries(await sharedServices())) this.bump(`shared:${k}`, v);
  }

  start(): void {
    this.timer = setInterval(() => {
      if (this.busy) return;
      this.busy = true;
      this.sample().finally(() => (this.busy = false));
    }, this.intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<Record<string, number>> {
    clearInterval(this.timer);
    await this.sample();
    return Object.fromEntries(this.peaks);
  }
}

/** Bytes under a path (file or folder); 0 when it does not exist. */
export function diskBytes(p: string): number {
  try {
    const s = statSync(p);
    if (!s.isDirectory()) return s.size;
    return readdirSync(p).reduce((n, f) => n + diskBytes(path.join(p, f)), 0);
  } catch {
    return 0;
  }
}
