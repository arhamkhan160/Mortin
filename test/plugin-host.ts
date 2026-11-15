import type {
  MortinCompactionEvent,
  MortinContextEvent,
  MortinHost,
  MortinPromptEvent,
  MortinToolEditor,
  MortinToolInfo,
  Registration,
} from "../src/plugin/host.ts";
import type { WorkingFile } from "../src/capture/edits.ts";

interface ActiveRegistration {
  active: boolean;
}

/**
 * Stands in for the OpenCode host at the exact seam the plugin uses: tool
 * transforms, session hooks, and VCS diff. Disposing a transform removes its
 * tools, which is how "removing the plugin restores native tools" is tested.
 */
export class FakeHost implements MortinHost {
  readonly root: string;
  readonly options: unknown;
  readonly baseTools = new Map<string, MortinToolInfo>();
  readonly transforms: ((editor: MortinToolEditor) => void)[] = [];
  readonly contextHooks: ((event: MortinContextEvent) => void | Promise<void>)[] = [];
  readonly promptHooks: ((event: MortinPromptEvent) => void | Promise<void>)[] = [];
  readonly compactionHooks: ((event: MortinCompactionEvent) => void | Promise<void>)[] = [];
  diff: readonly WorkingFile[] | null = [];
  diffCalls = 0;

  constructor(root: string, options?: unknown) {
    this.root = root;
    this.options = options;
    for (const name of ["read", "grep", "edit", "bash"]) {
      this.baseTools.set(name, {
        name,
        description: `native ${name}`,
        input: { type: "object" },
        execute: async () => ({ content: `native ${name}` }),
      });
    }
  }

  toolTransform(callback: (editor: MortinToolEditor) => void): Promise<Registration> {
    this.transforms.push(callback);
    return Promise.resolve(this.registration("transform", callback));
  }

  contextHook(callback: (event: MortinContextEvent) => void | Promise<void>): Promise<Registration> {
    this.contextHooks.push(callback);
    return Promise.resolve(this.registration("context", callback));
  }

  promptHook(callback: (event: MortinPromptEvent) => void | Promise<void>): Promise<Registration> {
    this.promptHooks.push(callback);
    return Promise.resolve(this.registration("prompt", callback));
  }

  compactionHook(callback: (event: MortinCompactionEvent) => void | Promise<void>): Promise<Registration> {
    this.compactionHooks.push(callback);
    return Promise.resolve(this.registration("compaction", callback));
  }

  vcsDiff(): Promise<readonly WorkingFile[] | null> {
    this.diffCalls++;
    return Promise.resolve(this.diff);
  }

  private registration<T>(kind: string, value: T): Registration {
    const store =
      kind === "transform"
        ? (this.transforms as unknown as T[])
        : kind === "context"
          ? (this.contextHooks as unknown as T[])
          : kind === "prompt"
            ? (this.promptHooks as unknown as T[])
            : (this.compactionHooks as unknown as T[]);
    return {
      dispose: () => {
        const index = store.indexOf(value);
        if (index >= 0) store.splice(index, 1);
      },
    };
  }

  currentTools(): Map<string, MortinToolInfo & { id: string }> {
    const tools = new Map<string, MortinToolInfo & { id: string }>();
    for (const [name, tool] of this.baseTools) tools.set(name, { ...tool, id: name });
    const editor: MortinToolEditor = {
      list: () => [...tools.values()],
      get: (id) => tools.get(id),
      add: (tool) => {
        tools.set(tool.name, { ...tool, id: tool.name });
      },
      remove: (id) => {
        tools.delete(id);
      },
      update: (id, update) => {
        const tool = tools.get(id);
        if (tool) update(tool);
      },
    };
    for (const transform of this.transforms) transform(editor);
    return tools;
  }

  contextEvent(sessionID: string): MortinContextEvent {
    return {
      sessionID,
      tools: Object.fromEntries([...this.currentTools()].map(([name, tool]) => [name, tool])),
      system: [],
    };
  }

  async fireContext(event: MortinContextEvent): Promise<void> {
    for (const hook of [...this.contextHooks]) await hook(event);
  }

  async firePrompt(sessionID: string, text: string): Promise<void> {
    for (const hook of [...this.promptHooks]) await hook({ sessionID, prompt: { text } });
  }

  async fireCompaction(sessionID: string): Promise<MortinCompactionEvent> {
    const event: MortinCompactionEvent = {
      sessionID,
      tools: Object.fromEntries([...this.currentTools()].map(([name, tool]) => [name, tool])),
      system: [],
    };
    for (const hook of [...this.compactionHooks]) await hook(event);
    return event;
  }
}
