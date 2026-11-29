import fs from 'node:fs';

export interface BlockLogEntry { v: number; at: number; stage: string; surface: string; endpoint: string; session: string }

export class BlockLog {
  private filePath: string;
  private maxBytes: number;

  constructor(filePath: string, maxBytes: number = 1024 * 1024) {
    this.filePath = filePath;
    this.maxBytes = maxBytes;
  }

  append(entry: BlockLogEntry): void {
    const line = JSON.stringify(entry) + '\n';
    try {
      fs.appendFileSync(this.filePath, line);
      const stat = fs.statSync(this.filePath);
      if (stat.size > this.maxBytes) {
        const rotated = this.filePath + '.1';
        try { fs.renameSync(this.filePath, rotated); } catch { /* ignore */ }
      }
    } catch { /* fail open */ }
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
