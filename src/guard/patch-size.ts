export interface PatchSizeCheck {
  allowed: boolean;
  files: number;
  limit: number;
  message: string;
}

/** Soft guard: more files than the limit needs a justification-specific claim. */
export function checkPatchSize(files: readonly string[], limit: number): PatchSizeCheck {
  const unique = new Set(files.map((f) => f.trim()).filter((f) => f.length > 0));
  if (unique.size <= limit) {
    return { allowed: true, files: unique.size, limit, message: `ok: ${unique.size} file(s) <= ${limit}` };
  }
  return {
    allowed: false,
    files: unique.size,
    limit,
    message: `refused: ${unique.size} files > patchFileLimit ${limit}. Write a justification-specific claim or reduce the change.`,
  };
}
