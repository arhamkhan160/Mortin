import type { WorkingFile } from "../capture/edits.ts";

/** The subset of the host API the plugin uses; tests provide the same shape. */
export interface Registration {
  dispose(): Promise<void> | void;
}

export interface MortinToolContext {
  readonly sessionID: string;
}

export interface MortinToolResult {
  content: string;
  metadata?: Record<string, unknown>;
}

export interface MortinToolInfo {
  name: string;
  description: string;
  input: Record<string, unknown>;
  execute(input: unknown, context: MortinToolContext): Promise<MortinToolResult>;
}

export interface MortinToolEditor {
  list(): readonly (MortinToolInfo & { id: string })[];
  get(id: string): (MortinToolInfo & { id: string }) | undefined;
  add(tool: MortinToolInfo): void;
  remove(id: string): void;
  update(id: string, update: (tool: MortinToolInfo & { id: string }) => void): void;
}

export interface MortinSystemPart {
  type: "text";
  text: string;
}

export interface MortinContextEvent {
  readonly sessionID: string;
  tools: Record<string, unknown>;
  system: MortinSystemPart[];
}

export interface MortinPromptEvent {
  readonly sessionID: string;
  readonly prompt: { text: string };
}

export interface MortinCompactionEvent extends MortinContextEvent {
  result?: { summary: string };
}

export interface MortinHost {
  readonly root: string;
  readonly options?: unknown;
  toolTransform(callback: (editor: MortinToolEditor) => void): Promise<Registration>;
  contextHook(callback: (event: MortinContextEvent) => void | Promise<void>): Promise<Registration>;
  promptHook(callback: (event: MortinPromptEvent) => void | Promise<void>): Promise<Registration>;
  compactionHook(callback: (event: MortinCompactionEvent) => void | Promise<void>): Promise<Registration>;
  /** `null` means the host has no VCS; the plugin falls back to a bounded git diff. */
  vcsDiff(): Promise<readonly WorkingFile[] | null>;
}
