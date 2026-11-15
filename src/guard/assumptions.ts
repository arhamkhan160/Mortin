import type { Db } from "../core/db.ts";
import { countOpenAssumptions, queryDrawers, type Drawer } from "../core/drawers.ts";

export interface AssumptionCheck {
  count: number;
  open: Drawer[];
  exceeded: boolean;
}

/** Open `assumed` model drawers for a task; auto facts never count (§12.0). */
export function checkAssumptions(db: Db, taskId: string | null, budget: number): AssumptionCheck {
  const count = countOpenAssumptions(db, taskId);
  const open =
    count > 0
      ? queryDrawers(db, {
          status: "assumed",
          source: "model",
          task_id: taskId,
          limit: 200,
        })
      : [];
  return { count, open, exceeded: count > budget };
}
