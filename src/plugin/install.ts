import path from "node:path";
import { openVault, type VaultHandle } from "../core/db.ts";
import { recordMetric } from "../meter/record.ts";
import { loadConfig, vaultPath } from "./config.ts";
import { installHooks } from "./hooks.ts";
import type { MortinHost, Registration } from "./host.ts";
import { logInfo, logWarn } from "./log.ts";
import { MortinRuntime } from "./runtime.ts";
import { registerTools } from "./tools.ts";

export interface InstalledMortin {
  runtime: MortinRuntime;
  vault: VaultHandle;
  cleanup: () => Promise<void>;
}

/**
 * Host-agnostic wiring. `index.ts` adapts OpenCode's context to `MortinHost`;
 * tests use the same seam, so registration and cleanup are exercised for real.
 */
export async function installMortin(host: MortinHost): Promise<InstalledMortin | null> {
  const root = path.resolve(host.root);
  const loaded = loadConfig(root, host.options);
  for (const warning of loaded.warnings) logWarn(warning);

  let vault: VaultHandle;
  try {
    vault = await openVault(vaultPath(root, loaded.config));
  } catch (err) {
    logWarn(
      `vault could not be opened; Mortin is disabled for this session: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return null;
  }
  logInfo(`storage backend: ${vault.backend} (${path.relative(root, vault.file).replace(/\\/g, "/")})`);
  recordMetric(vault.db, { name: "storage_backend", meta: { backend: vault.backend } });

  const runtime = new MortinRuntime({
    db: vault.db,
    root,
    config: loaded.config,
    vcsDiff: () => host.vcsDiff(),
  });

  const registrations: Registration[] = [];
  try {
    registrations.push(await registerTools(runtime, (callback) => host.toolTransform(callback)));
    registrations.push(...(await installHooks(runtime, host)));
  } catch (err) {
    for (const registration of registrations.reverse()) {
      try {
        await registration.dispose();
      } catch {
        /* a failed dispose must not mask the setup error */
      }
    }
    vault.db.close();
    throw err;
  }

  let disposed = false;
  const cleanup = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    for (const registration of registrations.reverse()) {
      try {
        await registration.dispose();
      } catch (err) {
        logWarn(`dispose failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    try {
      vault.db.close();
    } catch {
      /* closing twice is harmless */
    }
  };

  return { runtime, vault, cleanup };
}
