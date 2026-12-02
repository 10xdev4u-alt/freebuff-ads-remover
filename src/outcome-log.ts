import fs from 'node:fs';

export interface OutcomeLogEntry { v: number; at: number; healHash: string; route: string; suppressed: boolean }

/** All JSONL lines in oldest-first order, including the rotated segment. */
export function readOutcomeLogLines(filePath: string): string[] {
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

export class OutcomeLog {
  private filePath: string;

  // maxBytes is retained for call-site compatibility. Rotation used to rename
  // the active file over <file>.1 on every overflow, so the second overflow
  // destroyed the only rotated segment and up to a megabyte of outcomes that
  // submit/export could never see. The log is append-only now, like BlockLog
  // (wave 155) and MissLog (wave 175); readOutcomeLogLines still merges a
  // legacy .1 segment left by older versions.
  constructor(filePath: string, _maxBytes: number = 1024 * 1024) {
    this.filePath = filePath;
  }

  append(entry: OutcomeLogEntry): void {
    const line = JSON.stringify(entry) + '\n';
    try {
      // A crash mid-append leaves a tail with no newline. Appending directly
      // onto it fuses this record into the corrupt line, which read() then
      // skips. Re-establish the line boundary first.
      fs.appendFileSync(this.filePath, this.truncatedTail() ? '\n' + line : line);
    } catch { /* fail open */ }
  }

  private truncatedTail(): boolean {
    try {
      const { size } = fs.statSync(this.filePath);
      if (size === 0) return false;
      const fd = fs.openSync(this.filePath, 'r');
      try {
        const last = Buffer.alloc(1);
        fs.readSync(fd, last, 0, 1, size - 1);
        return last[0] !== 0x0a;
      } finally { fs.closeSync(fd); }
    } catch { return false; }
  }

  read(opts?: { since?: number; limit?: number }): OutcomeLogEntry[] {
    let entries: OutcomeLogEntry[] = [];
    try {
      entries = readOutcomeLogLines(this.filePath).map((l) => JSON.parse(l) as OutcomeLogEntry);
    } catch { return []; }
    if (opts?.since) entries = entries.filter((e) => e.at >= (opts.since as number));
    if (opts?.limit) entries = entries.slice(-opts.limit);
    return entries;
  }
}
