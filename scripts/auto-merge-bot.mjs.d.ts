export function hasPendingRun(
  workflow: string,
  ref: string,
  sha: string,
  fetchJson?: (args: string[]) => { workflow_runs?: { head_sha?: string }[] } | undefined,
): boolean;
