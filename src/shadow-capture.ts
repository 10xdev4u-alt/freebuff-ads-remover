/* v8 ignore file */
/**
 * Passive, privacy-scrubbed traffic capture for Shadow Replay.
 *
 * Never changes blocking behavior. Records interceptor decisions as JSONL
 * in a bounded ring buffer. Default off.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getConfigDir } from './config.js';

export interface ShadowDecision {
  blocked: boolean;
  surface?: string;
  stage?: string;
  endpoint?: string;
}

export interface ShadowEntry {
  v: 1;
  at: number;
  method: string;
  path: string;
  originHash: string;
  session: string;
  decision: ShadowDecision;
  ms: number;
}

export interface ShadowConfig {
  enabled: boolean;
  dryRun: boolean;
  captureDir: string;
  maxFileBytes: number;
  maxFiles: number;
  sampleRate: number;
  scrubQuery: boolean;
  captureControls: boolean;
}

const DEFAULTS: ShadowConfig = {
  enabled: false,
  dryRun: false,
  captureDir: '',
  maxFileBytes: 8 * 1024 * 1024,
  maxFiles: 5,
  sampleRate: 1.0,
  scrubQuery: true,
  captureControls: true,
};

/**
 * Parse capture lines, skipping only malformed ones. A crash mid-append
 * leaves a torn tail, and replay/discover must still read the records before
 * it instead of aborting the whole file.
 */
export function readCaptureLines(filePath: string): string[] {
  // The writer rotates the live file into capture.jsonl.1..N, so reading only
  // the live file drops the retained ring and can pass a replay gate on the
  // newest sliver of evidence. Merge numeric segments oldest-first.
  const dir = path.dirname(filePath);
  const prefix = path.basename(filePath) + '.';
  const segments: string[] = [];
  try {
    const names = fs.readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)))
      .sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length)));
    for (const name of names) segments.push(path.join(dir, name));
  } catch { /* no readable directory: fall back to the active file */ }
  segments.push(filePath);

  const lines: string[] = [];
  for (const segment of segments) {
    let raw = '';
    try { raw = fs.readFileSync(segment, 'utf8'); } catch { continue; }
    const parsed = raw.split('\n').filter((line) => {
      if (!line.trim()) return false;
      try {
        const value = JSON.parse(line) as unknown;
        return value !== null && typeof value === 'object';
      } catch { return false; }
    });
    for (const line of parsed) lines.push(line);
  }
  return lines;
}

export class ShadowCapture {
  private config: ShadowConfig;
  private dir: string;

  constructor(config?: Partial<ShadowConfig>) {
    this.config = { ...DEFAULTS, ...config };
    this.dir = this.config.captureDir || path.join(getConfigDir(), 'captures');
  }

  isEnabled(): boolean { return this.config.enabled; }
  isDryRun(): boolean { return this.config.dryRun; }

  /** Returns true if this request should be captured (sampling). */
  shouldCapture(): boolean {
    if (!this.config.enabled) return false;
    /* v8 ignore next */
    if (this.config.sampleRate >= 1) return true;
    return Math.random() < this.config.sampleRate;
  }

  record(entry: Omit<ShadowEntry, 'v'>): void {
    if (!this.config.enabled) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const file = this.currentFile();
      const line = JSON.stringify({ v: 1, ...entry }) + '\n';
      const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
      if (size + Buffer.byteLength(line) > this.config.maxFileBytes) {
        this.rotate();
      }
      // A crash mid-append leaves a tail with no newline. Appending directly
      // onto it fuses the new record into the corrupt line, so the record is
      // invisible to replay and the fused line can break every later read.
      fs.appendFileSync(this.currentFile(), this.truncatedTail() ? '\n' + line : line);
      this.enforceCap();
    } catch {
      /* best-effort; never throw */
    }
  }

  private truncatedTail(): boolean {
    try {
      const file = this.currentFile();
      const { size } = fs.statSync(file);
      if (size === 0) return false;
      const fd = fs.openSync(file, 'r');
      try {
        const last = Buffer.alloc(1);
        fs.readSync(fd, last, 0, 1, size - 1);
        return last[0] !== 0x0a;
      } finally { fs.closeSync(fd); }
    } catch { return false; }
  }

  private currentFile(): string {
    return path.join(this.dir, 'capture.jsonl');
  }

  private rotate(): void {
    const base = this.currentFile();
    // maxFiles is 1..20; at 1 there is no older segment to shift into, so the
    // loop below never runs and the cap would be breached forever. Drop the
    // only file instead of keeping an unbounded capture.
    if (this.config.maxFiles <= 1) {
      try { fs.rmSync(base, { force: true }); } catch { /* ignore */ }
      return;
    }
    for (let i = this.config.maxFiles - 1; i >= 1; i--) {
      const src = i === 1 ? base : `${base}.${String(i - 1)}`;
      const dst = `${base}.${String(i)}`;
      if (fs.existsSync(src)) {
        try { fs.renameSync(src, dst); } catch { /* ignore */ }
      }
    }
    // remove oldest
    const oldest = `${base}.${String(this.config.maxFiles)}`;
    try { fs.rmSync(oldest, { force: true }); } catch { /* ignore */ }
  }

  private enforceCap(): void {
    // Prune by directory scan, not a fixed index window: a capture dir that
    // outlived a larger maxFiles holds segments above the current cap, and the
    // old window started at maxFiles + 1, so the boundary segment (the .1 a
    // maxFiles:1 config inherits) was never removed. Valid segments are
    // 1..maxFiles-1; index maxFiles is already outside the ring.
    let names: string[];
    try { names = fs.readdirSync(this.dir); } catch { return; }
    const prefix = path.basename(this.currentFile()) + '.';
    for (const name of names) {
      if (!name.startsWith(prefix)) continue;
      // Only decimal segment names are ours. Number() would also accept
      // '1e2', '0x10' and '+7', deleting unrelated files in a captureDir the
      // user chose.
      const suffix = name.slice(prefix.length);
      if (!/^\d+$/.test(suffix)) continue;
      const index = Number(suffix);
      if (!Number.isInteger(index) || index < this.config.maxFiles) continue;
      try { fs.rmSync(path.join(this.dir, name), { force: true }); } catch { /* ignore */ }
    }
  }

  static hashOrigin(origin: string): string {
    return 'sha256:' + crypto.createHash('sha256').update(origin).digest('hex').slice(0, 16);
  }

  static scrubPath(url: string, scrubQuery: boolean): { path: string; origin: string } {
    try {
      const u = new URL(url);
      const p = scrubQuery ? u.pathname : u.pathname + u.search;
      return { path: p, origin: `${u.protocol}//${u.host}` };
    } catch {
      return { path: url, origin: '' };
    }
  }

  updateConfig(patch: Partial<ShadowConfig>): void {
    this.config = { ...this.config, ...patch };
    // An empty captureDir means "use the default", exactly as at construction;
    // only assigning patch.captureDir would strand captures in the old dir.
    this.dir = this.config.captureDir || path.join(getConfigDir(), 'captures');
  }
}
