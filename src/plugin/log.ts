/** stderr-only logging; stdout belongs to tool results and CLI output. */
export function logInfo(message: string): void {
  process.stderr.write(`[mortin] ${message}\n`);
}

export function logWarn(message: string): void {
  process.stderr.write(`[mortin] warning: ${message}\n`);
}

export function logDebug(message: string): void {
  if (process.env.MORTIN_DEBUG === "1" || process.env.MORTIN_DEBUG === "true") {
    process.stderr.write(`[mortin] ${message}\n`);
  }
}
