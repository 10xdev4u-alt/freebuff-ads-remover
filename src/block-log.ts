import fs from 'node:fs';

export interface BlockLogEntry { v: number; at: number; stage: string; surface: string; endpoint: string; session: string }

export class BlockLog {
  private filePath: string;

  // maxBytes is retained for call-site compatibility; the log is now
  // append-only so no size-triggered rotation can discard blocks.
  constructor(filePath: string, _maxBytes: number = 1024 * 1024) {
    this.filePath = filePath;
  }

  append(entry: BlockLogEntry): void {
    const line = JSON.stringify(entry) + '\n';
    // Append-only: renaming the active file over <file>.1 on each overflow
    // destroyed every block before the previous rotation, so the Paper Trail
    // export silently disagreed with the in-memory badge total. A pre-existing
    // .1 from older installs is still merged by read(), but never overwritten.
    try {
      // A crash mid-append leaves a tail with no newline. Appending directly
      // onto it fuses the new record into the corrupt line, which read() then
      // skips — one real block counted by the badge but missing from every
      // export. Re-establish the line boundary first.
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

  read(opts?: { since?: number; limit?: number }): BlockLogEntry[] {
    // Rotation renames the active file to <file>.1, so the newest entries can
    // live in either segment. Read oldest first, then apply filters once.
    let entries: BlockLogEntry[] = [];
    for (const segment of [this.filePath + '.1', this.filePath]) {
      if (!fs.existsSync(segment)) continue;
      try {
        // A crash mid-append can leave one truncated line. Skip only that
        // line; discarding the whole segment would blank the export while
        // the in-memory badge still shows the real total.
        const part = fs.readFileSync(segment, 'utf8').split('\n')
          .map((line) => {
            try {
              const parsed = JSON.parse(line) as BlockLogEntry | null;
              return parsed && typeof parsed === 'object' && typeof parsed.at === 'number'
                ? parsed : null;
            } catch { return null; }
          })
          .filter((entry): entry is BlockLogEntry => entry !== null);
        entries = entries.concat(part);
      } catch { /* a corrupt segment contributes nothing; keep the others */ }
    }
    if (opts?.since) entries = entries.filter((e) => e.at >= (opts.since as number));
    if (opts?.limit) entries = entries.slice(-opts.limit);
    return entries;
  }

  toJson(opts?: { since?: number; limit?: number }): string {
    return JSON.stringify(this.read(opts));
  }

  toCsv(opts?: { since?: number; limit?: number }): string {
    const entries = this.read(opts);
    const header = 'v,at,stage,surface,endpoint,session';
    const rows = entries.map((e) => [e.v, e.at, e.stage, e.surface, e.endpoint, e.session].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','));
    return [header, ...rows].join('\n');
  }
}
