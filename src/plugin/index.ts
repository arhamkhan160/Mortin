import { Plugin } from "@opencode/plugin";
import type { FileDiff } from "@opencode/schema/file-diff";
import { installMortin } from "./install.ts";
import type {
  MortinCompactionEvent,
  MortinContextEvent,
  MortinHost,
  MortinPromptEvent,
  MortinToolEditor,
} from "./host.ts";
import type { WorkingFile } from "../capture/edits.ts";

/**
 * OpenCode entry point. Everything below this line is adapter code; the
 * behaviour lives in `installMortin` so the same plugin file runs in the TUI,
 * the SDK host, and the test harness without importing either (§13.5).
 */
export default Plugin.define({
  id: "mortin.chest",
  async setup(ctx) {
    const host: MortinHost = {
      root: ctx.location.directory,
      options: ctx.options,
      toolTransform: (callback) =>
        ctx.tool.transform((editor) => callback(editor as unknown as MortinToolEditor)),
      contextHook: (callback) =>
        ctx.session.hook("context", (event) =>
          callback(event as unknown as MortinContextEvent),
        ),
      promptHook: (callback) =>
        ctx.session.hook("prompt", (event) => callback(event as unknown as MortinPromptEvent)),
      compactionHook: (callback) =>
        ctx.session.hook("compaction", (event) =>
          callback(event as unknown as MortinCompactionEvent),
        ),
      async vcsDiff() {
        try {
          const output = await ctx.vcs.diff({ mode: "working" });
          const data = (output as unknown as { data?: readonly FileDiff.Info[] }).data;
          return (data ?? []) as unknown as readonly WorkingFile[];
        } catch {
          return null;
        }
      },
    };
    const installed = await installMortin(host);
    return installed ? installed.cleanup : undefined;
  },
});
