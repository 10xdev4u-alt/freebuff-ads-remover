import fs from 'node:fs';

export type MissLogEntry = { v: number; at: number; route: string; surface?: string };

/** All JSONL lines in oldest-first order, including the rotated segment. */
export function readMissLogLines(filePath: string): string[] {
  let lines: string[] = [];
  for (const segment of [filePath + '.1', filePath]) {
    if (!fs.existsSync(segment)) continue;
    try {
      // Skip only malformed lines: a crash mid-append must not make the
      // accumulated envelopes undrainable. Filtering here also covers the
      // submit path, which must truncate the same filtered list it posted.
      lines = lines.concat(fs.readFileSync(segment, 'utf8').split('\n').filter((line) => {
        try {
          const parsed = JSON.parse(line) as unknown;
          return parsed !== null && typeof parsed === 'object';
        } catch { return false; }
      }));
    } catch { /* skip an unreadable segment */ }
  }
  return lines;
}

export interface MissEnvelope {
  v: number;
  at: number;
  route: string;
  host?: string;
  method?: string;
  surface?: string;
  appVersion?: string;
  extVersion?: string;
  installIdHash?: string;
  signals?: string[];
}

export class MissLog {
  private filePath: string;

  // maxBytes is retained for call-site compatibility. Rotation used to rename
  // the active file over <file>.1 on every overflow, destroying all earlier
  // misses; the log is now append-only so the inbound relay can drain them.
  constructor(filePath: string, _maxBytes: number = 1024 * 1024) {
    this.filePath = filePath;
  }

  append(entry: MissLogEntry): void {
    const line = JSON.stringify(entry) + '\n';
    try {
      fs.appendFileSync(this.filePath, line);
    } catch { /* fail open */ }
  }

  read(opts?: { since?: number; limit?: number }): MissLogEntry[] {
    let entries: MissLogEntry[] = [];
    try {
      entries = readMissLogLines(this.filePath).map((l) => JSON.parse(l) as MissLogEntry);
    } catch { return []; }
    if (opts?.since) entries = entries.filter((e) => e.at >= (opts.since as number));
    if (opts?.limit) entries = entries.slice(-opts.limit);
    return entries;
  }
}
