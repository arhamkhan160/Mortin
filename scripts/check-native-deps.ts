/**
 * CI guard (§28.2): v1 must install with zero native modules and no postinstall
 * build. Fails when the dependency graph gains a banned package, an install
 * script, or a binding.gyp.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const BANNED = new Set([
  "better-sqlite3",
  "tree-sitter",
  "chokidar",
  "sharp",
  "canvas",
  "node-gyp",
  "prebuild-install",
  "node-pre-gyp",
]);

const root = process.cwd();
const problems: string[] = [];

// Packages reachable only through devDependencies do not ship and do not enter
// the build path. The OpenCode plugin types pull npm's own tooling (node-gyp is
// a JS build tool, not a native module), so banned *names* are enforced on the
// production graph while install scripts and binding.gyp stay forbidden
// everywhere (§28.2).
const devOnly = new Set<string>();

function readJson(file: string): any {
  return JSON.parse(readFileSync(path.join(root, file), "utf8"));
}

const pkg = readJson("package.json");
for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const) {
  for (const name of Object.keys(pkg[field] ?? {})) {
    if (BANNED.has(name)) problems.push(`${field}: banned native dependency "${name}"`);
    if (name.startsWith("tree-sitter-")) problems.push(`${field}: banned grammar "${name}"`);
  }
}

for (const lock of ["package-lock.json", "bun.lock", "pnpm-lock.yaml", "yarn.lock"]) {
  if (!existsSync(path.join(root, lock))) continue;
  if (lock === "package-lock.json") {
    const data = readJson(lock);
    for (const [name, info] of Object.entries<any>(data.packages ?? {})) {
      if (name && info?.dev) devOnly.add(name);
      if (info?.hasInstallScript) problems.push(`${lock}: "${name || "(root)"}" has an install script`);
      if (info?.inBundle) continue;
      if (name && !info?.dev && !info?.devOptional) {
        const pkgName = name.slice(name.lastIndexOf("node_modules/") + "node_modules/".length);
        if (BANNED.has(pkgName)) {
          problems.push(`${lock}: banned package "${pkgName}" appears in the production graph`);
        }
      }
    }
  } else {
    const text = readFileSync(path.join(root, lock), "utf8");
    for (const name of BANNED) {
      if (new RegExp(`(^|["/\\s])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(["/\\s]|$)`, "m").test(text)) {
        problems.push(`${lock}: banned package "${name}" appears in the lockfile`);
      }
    }
  }
}

const nodeModules = path.join(root, "node_modules");
if (existsSync(nodeModules)) {
  const scopes = readdirSync(nodeModules, { withFileTypes: true });
  for (const entry of scopes) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const candidates = entry.name.startsWith("@")
      ? readdirSync(path.join(nodeModules, entry.name), { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => `${entry.name}/${d.name}`)
      : [entry.name];
    for (const name of candidates) {
      const dir = path.join(nodeModules, ...name.split("/"));
      if (existsSync(path.join(dir, "binding.gyp"))) problems.push(`node_modules/${name} contains binding.gyp`);
      const manifest = path.join(dir, "package.json");
      if (!existsSync(manifest)) continue;
      try {
        const info = JSON.parse(readFileSync(manifest, "utf8"));
        if (info.scripts?.install || info.scripts?.postinstall) {
          problems.push(`node_modules/${name} declares an install script`);
        }
        if (BANNED.has(info.name) && !devOnly.has(`node_modules/${name}`)) {
          problems.push(`node_modules contains banned package "${info.name}"`);
        }
      } catch {
        /* unreadable package manifests are not this check's problem */
      }
    }
  }
}

if (problems.length > 0) {
  process.stderr.write(`native dependency check failed:\n${problems.map((p) => `  - ${p}`).join("\n")}\n`);
  process.exit(1);
}
process.stdout.write("native dependency check: ok (no native modules, no install scripts)\n");
