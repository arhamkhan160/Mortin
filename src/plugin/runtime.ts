import { checkDrawer, type DiffCache, type FileStat, type StatCache } from "../core/verify.ts";
import { getDrawer, type Drawer } from "../core/drawers.ts";
import { getTask, ensureTask, type Task } from "../core/tasks.ts";
import { latestAccessId, turnAccesses } from "../capture/access.ts";
import {
  newEditSyncState,
  readWorkingTreeDiff,
  syncEditAnchors,
  type EditSyncState,
  type WorkingFile,
} from "../capture/edits.ts";
import { buildInjection, type CheckedDrawer, type InjectionResult } from "../inject/build.ts";
import type { Db } from "../core/db.ts";
import type { MortinConfig } from "./config.ts";
import { logWarn } from "./log.ts";

export interface SessionRuntime {
  taskId: string;
  lastAccessId: number;
  edits: EditSyncState;
}

export interface RuntimeOptions {
  db: Db;
  root: string;
  config: MortinConfig;
  /** Host VCS diff; `null` falls back to `git diff`. */
  vcsDiff?: () => Promise<readonly WorkingFile[] | null>;
}

/**
 * Per-plugin-process state. The only cache is the M3 stat cache; nothing here
 * is persisted, and the vault stays the single source of truth.
 */
export class MortinRuntime {
  readonly db: Db;
  readonly root: string;
  readonly config: MortinConfig;
  readonly statCache: StatCache = new Map<string, FileStat>();

  private readonly sessions = new Map<string, SessionRuntime>();
  private readonly warned = new Set<string>();
  private readonly vcsDiff: (() => Promise<readonly WorkingFile[] | null>) | undefined;

  constructor(options: RuntimeOptions) {
    this.db = options.db;
    this.root = options.root;
    this.config = options.config;
    this.vcsDiff = options.vcsDiff;
  }

  warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    logWarn(message);
  }

  ensureSession(sessionID: string | null | undefined): SessionRuntime {
    const id = sessionID && sessionID.length > 0 ? sessionID : "unknown";
    let session = this.sessions.get(id);
    if (!session) {
      session = { taskId: id, lastAccessId: 0, edits: newEditSyncState() };
      this.sessions.set(id, session);
    }
    return session;
  }

  ensureTask(sessionID: string | null | undefined, title?: string): Task {
    return ensureTask(this.db, this.ensureSession(sessionID).taskId, title);
  }

  getTask(sessionID: string | null | undefined): Task | null {
    return getTask(this.db, this.ensureSession(sessionID).taskId);
  }

  private async verifyDrawer(
    drawer: Drawer,
    callStats: Map<string, FileStat | null>,
    priorStats: Map<string, FileStat | null>,
    diffs: DiffCache,
  ): Promise<CheckedDrawer> {
    const outcome = await checkDrawer(this.db, this.root, drawer, this.statCache, callStats, priorStats, diffs);
    return { drawer: getDrawer(this.db, drawer.id), outcome };
  }

  private async syncEdits(session: SessionRuntime): Promise<void> {
    if (!this.config.capture.editAnchors) return;
    let files: readonly WorkingFile[] | null = null;
    try {
      files = this.vcsDiff ? await this.vcsDiff() : null;
    } catch (err) {
      this.warnOnce(
        "vcs-diff",
        `vcs diff unavailable, edit anchors skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    if (files === null) {
      try {
        files = readWorkingTreeDiff(this.root);
      } catch (err) {
        this.warnOnce(
          "git-diff",
          `git diff unavailable, edit anchors skipped: ${err instanceof Error ? err.message : String(err)}`,
        );
        return;
      }
    }
    try {
      await syncEditAnchors(
        {
          db: this.db,
          root: this.root,
          config: this.config,
          task_id: session.taskId,
          session_id: session.taskId,
        },
        session.edits,
        files,
      );
    } catch (err) {
      this.warnOnce(
        "edit-capture",
        `edit capture skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * One model call: capture edits that landed since the last turn, then build
   * exactly one chest. The access window is everything since the last build.
   */
  async buildChest(
    sessionID: string | null | undefined,
    excludeIds?: ReadonlySet<string>,
  ): Promise<InjectionResult> {
    const session = this.ensureSession(sessionID);
    this.ensureTask(session.taskId);
    await this.syncEdits(session);

    const turn = turnAccesses(this.db, session.taskId, session.lastAccessId);
    // One stat per distinct file per model call (§9.3). The skip decision uses
    // the stat cache as it stood when this call began, so a sibling drawer in
    // the same changed file cannot inherit a freshly written entry.
    const callStats = new Map<string, FileStat | null>();
    const diffs: DiffCache = new Map();
    const priorStats: Map<string, FileStat | null> = new Map(this.statCache);
    const result = await buildInjection({
      db: this.db,
      config: this.config,
      taskId: session.taskId,
      sessionId: session.taskId,
      turnAccesses: turn,
      excludeIds,
      verify: this.config.verify.enabled
        ? (drawer) => this.verifyDrawer(drawer, callStats, priorStats, diffs)
        : undefined,
    });
    session.lastAccessId = latestAccessId(this.db, session.taskId);
    return result;
  }
}
