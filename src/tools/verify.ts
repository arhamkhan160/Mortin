import { verifyOnDemand, type VerifyOnDemandResult } from "../core/verify.ts";
import { jsonBlock, type ToolDeps } from "./context.ts";

export interface VerifyToolInput {
  id: string;
  note?: string;
}

export async function verifyTool(
  deps: ToolDeps,
  input: VerifyToolInput,
): Promise<VerifyOnDemandResult> {
  const id = input.id?.trim();
  if (!id) throw new Error("verify requires a drawer id");
  return verifyOnDemand(deps.db, deps.root, id, input.note);
}

export function renderVerify(result: VerifyOnDemandResult): string {
  const versionLine = result.version === null ? "" : `\nversion: ${result.version}`;
  return [
    `verify ${result.id}: ${result.previous_status} -> ${result.new_status}`,
    `claim: ${result.claim}`,
    `evidence: ${result.diff_summary}${versionLine}`,
    jsonBlock(result),
  ].join("\n");
}
