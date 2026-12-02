import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BlockLog } from '../src/block-log.js';
import { MissLog } from '../src/miss-log.js';
import { OutcomeLog } from '../src/outcome-log.js';

function tmpFile(prefix: string): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), prefix)), 'log.jsonl');
}

describe('miss-log', () => {
  it('appends, reads, filters by since and limits', () => {
    const f = tmpFile('miss-');
    const log = new MissLog(f);
    log.append({ v: 1, at: 10, route: '/api/ad/a' });
    log.append({ v: 1, at: 20, route: '/api/ad/b' });
    log.append({ v: 1, at: 30, route: '/api/ad/c' });

    expect(log.read()).toHaveLength(3);
    expect(log.read({ since: 20 }).map((e) => e.route)).toEqual(['/api/ad/b', '/api/ad/c']);
    expect(log.read({ limit: 2 }).map((e) => e.route)).toEqual(['/api/ad/b', '/api/ad/c']);
    expect(log.read({ since: 20, limit: 1 }).map((e) => e.route)).toEqual(['/api/ad/c']);
  });

  it('returns [] for a missing file', () => {
    expect(new MissLog(path.join(os.tmpdir(), 'far-miss-absent', 'log.jsonl')).read()).toEqual([]);
  });

  it('returns [] for a corrupt file', () => {
    const f = tmpFile('miss-bad-');
    fs.writeFileSync(f, 'not json\n');
    expect(new MissLog(f).read()).toEqual([]);
  });

  it('keeps valid miss entries when one line is truncated', () => {
    const f = tmpFile('miss-partial-');
    const row = (at: number) => JSON.stringify({ v: 1, at, route: `/api/ad/${String(at)}` });
    fs.writeFileSync(f, [row(1), row(2), row(3)].join('\n') + '\n{"v":1,"at":4,"route":\n');
    expect(new MissLog(f).read().map((e) => e.at)).toEqual([1, 2, 3]);
  });

  it('does not fuse a new miss onto a truncated tail', () => {
    const f = tmpFile('miss-tail-');
    fs.writeFileSync(f, '{"v":1,"at":2,"route":"/api/ad/b"');
    const log = new MissLog(f);
    log.append({ v: 1, at: 3, route: '/api/ad/policy' });
    expect(log.read().map((e) => e.at)).toEqual([3]);
  });

  it('reads entries from both rotated and active segments', () => {
    const f = tmpFile('miss-merge-');
    const log = new MissLog(f, 80);
    for (let at = 1; at <= 3; at++) log.append({ v: 1, at, route: `/api/ad/${String(at)}` });
    expect(log.read().map((e) => e.at)).toEqual([1, 2, 3]);
  });

  it('fails open when the path is unwritable', () => {
    const log = new MissLog(path.join(os.tmpdir(), 'far-miss-absent', 'log.jsonl'));
    expect(() => { log.append({ v: 1, at: 1, route: '/x' }); }).not.toThrow();
  });

  it('keeps appending past maxBytes instead of overwriting rotated misses', () => {
    const f = tmpFile('miss-rot-');
    const log = new MissLog(f, 1);
    log.append({ v: 1, at: 1, route: '/api/ad/a' });
    log.append({ v: 1, at: 2, route: '/api/ad/b' });
    expect(fs.existsSync(f + '.1')).toBe(false);
    expect(log.read().map((e) => e.at)).toEqual([1, 2]);
  });

  it('does not drop older misses after repeated size overflows', () => {
    const f = tmpFile('miss-rot-loss-');
    const log = new MissLog(f, 80);
    for (let at = 1; at <= 4; at++) {
      log.append({ v: 1, at, route: `/api/ad/${String(at)}` });
    }
    expect(log.read().map((e) => e.at)).toEqual([1, 2, 3, 4]);
  });
});

describe('outcome-log', () => {
  it('appends, reads, filters by since and limits', () => {
    const f = tmpFile('out-');
    const log = new OutcomeLog(f);
    log.append({ v: 1, at: 10, healHash: 'h1', route: '/api/ad/a', suppressed: true });
    log.append({ v: 1, at: 20, healHash: 'h2', route: '/api/ad/b', suppressed: false });
    log.append({ v: 1, at: 30, healHash: 'h3', route: '/api/ad/c', suppressed: true });

    expect(log.read()).toHaveLength(3);
    expect(log.read({ since: 20 }).map((e) => e.healHash)).toEqual(['h2', 'h3']);
    expect(log.read({ limit: 1 }).map((e) => e.healHash)).toEqual(['h3']);
  });

  it('returns [] for a missing file', () => {
    expect(new OutcomeLog(path.join(os.tmpdir(), 'far-out-absent', 'log.jsonl')).read()).toEqual([]);
  });

  it('returns [] for a corrupt file', () => {
    const f = tmpFile('out-bad-');
    fs.writeFileSync(f, '{broken\n');
    expect(new OutcomeLog(f).read()).toEqual([]);
  });

  it('keeps valid outcome entries when one line is truncated', () => {
    const f = tmpFile('out-partial-');
    const row = (at: number) => JSON.stringify({ v: 1, at, healHash: 'h', route: `/api/ad/${String(at)}`, suppressed: true });
    fs.writeFileSync(f, [row(1), row(2), row(3)].join('\n') + '\n{"v":1,"at":4,"healHash":\n');
    expect(new OutcomeLog(f).read().map((e) => e.at)).toEqual([1, 2, 3]);
  });

  it('does not fuse a new outcome onto a truncated tail', () => {
    const f = tmpFile('out-tail-');
    fs.writeFileSync(f, '{"v":1,"at":2,"healHash":"h","route":"/api/ad/b"');
    const log = new OutcomeLog(f);
    log.append({ v: 1, at: 3, healHash: 'h', route: '/api/ad/policy', suppressed: true });
    expect(log.read().map((e) => e.at)).toEqual([3]);
  });

  it('fails open when the path is unwritable', () => {
    const log = new OutcomeLog(path.join(os.tmpdir(), 'far-out-absent', 'log.jsonl'));
    expect(() => { log.append({ v: 1, at: 1, healHash: 'h', route: '/x', suppressed: true }); }).not.toThrow();
  });

  it('never rotates, so a second overflow cannot destroy earlier outcomes', () => {
    const f = tmpFile('out-no-rot-');
    const log = new OutcomeLog(f, 80);
    const row = (at: number) => ({
      v: 1, at, healHash: `h${String(at)}`, route: `/api/ad/${String(at)}/${'x'.repeat(40)}`, suppressed: true,
    });
    for (let at = 1; at <= 4; at++) log.append(row(at));
    expect(fs.existsSync(f + '.1')).toBe(false);
    expect(log.read().map((e) => e.at)).toEqual([1, 2, 3, 4]);
  });

  it('reads a legacy rotated segment before the active file', () => {
    const f = tmpFile('out-merge-');
    const row = (at: number) => JSON.stringify({
      v: 1, at, healHash: `h${String(at)}`, route: `/api/ad/${String(at)}`, suppressed: true,
    });
    fs.writeFileSync(f + '.1', [row(1), row(2)].join('\n') + '\n');
    fs.writeFileSync(f, row(3) + '\n');
    expect(new OutcomeLog(f).read().map((e) => e.at)).toEqual([1, 2, 3]);
  });
});

describe('block-log json/csv', () => {
  it('renders json and csv with escaped quotes', () => {
    const f = tmpFile('block-');
    const log = new BlockLog(f);
    log.append({ v: 1, at: 7, stage: 'policy', surface: 'sponsorBreak', endpoint: '/api/ad/"quoted"', session: 'default' });

    expect(JSON.parse(log.toJson())).toHaveLength(1);
    const csv = log.toCsv();
    expect(csv.split('\n')[0]).toBe('v,at,stage,surface,endpoint,session');
    expect(csv).toContain('"/api/ad/""quoted"""');
  });

  it('honours since/limit in json and csv', () => {
    const f = tmpFile('block-2-');
    const log = new BlockLog(f);
    log.append({ v: 1, at: 1, stage: 'a', surface: 's', endpoint: '/1', session: 'd' });
    log.append({ v: 1, at: 2, stage: 'b', surface: 's', endpoint: '/2', session: 'd' });
    expect(JSON.parse(log.toJson({ since: 2 }))).toHaveLength(1);
    expect(log.toCsv({ limit: 1 }).split('\n')).toHaveLength(2);
  });

  it('reads a missing file as empty', () => {
    const log = new BlockLog(path.join(os.tmpdir(), 'far-block-absent', 'log.jsonl'));
    expect(log.read()).toEqual([]);
    expect(log.toJson()).toBe('[]');
    expect(log.toCsv()).toBe('v,at,stage,surface,endpoint,session');
  });

  it('returns [] for a corrupt file', () => {
    const f = tmpFile('block-bad-');
    fs.writeFileSync(f, 'nope\n');
    expect(new BlockLog(f).read()).toEqual([]);
  });

  it('keeps valid entries when one line is truncated mid-append', () => {
    const f = tmpFile('block-partial-');
    const entry = (at: number) => ({ v: 1, at, stage: 'policy', surface: 'sponsorBreak', endpoint: `/api/ad/${String(at)}`, session: 'default' });
    fs.writeFileSync(f, [entry(1), entry(2), entry(3)].map((e) => JSON.stringify(e)).join('\n') + '\n{"v":1,"at":4,"stage":"p\n');
    const log = new BlockLog(f);
    expect(log.read().map((e) => e.at)).toEqual([1, 2, 3]);
    expect(JSON.parse(log.toJson()) as unknown[]).toHaveLength(3);
    expect(log.toCsv().split('\n')).toHaveLength(4);
  });

  it('does not fuse a new block onto a truncated tail', () => {
    const f = tmpFile('block-tail-');
    fs.writeFileSync(f, '{"v":1,"at":2,"stage":"p');
    const log = new BlockLog(f);
    log.append({ v: 1, at: 3, stage: 'policy', surface: 'sponsorBreak', endpoint: '/api/ad/policy', session: 'default' });
    expect(log.read().map((e) => e.at)).toEqual([3]);
    expect(JSON.parse(log.toJson()) as unknown[]).toHaveLength(1);
  });

  it('keeps the healthy segment when the other has a truncated line', () => {
    const f = tmpFile('block-partial-rot-');
    const entry = (at: number) => ({ v: 1, at, stage: 'policy', surface: 'sponsorBreak', endpoint: `/api/ad/${String(at)}`, session: 'default' });
    fs.writeFileSync(f + '.1', JSON.stringify(entry(1)) + '\n{"v":1,"at":2,"stage":"p\n');
    fs.writeFileSync(f, JSON.stringify(entry(3)) + '\n');
    const log = new BlockLog(f);
    expect(log.read().map((e) => e.at)).toEqual([1, 3]);
  });

  it('keeps appending past maxBytes instead of overwriting rotated blocks', () => {
    const f = tmpFile('block-rot-');
    const log = new BlockLog(f, 1);
    log.append({ v: 1, at: 1, stage: 'a', surface: 's', endpoint: '/1', session: 'd' });
    log.append({ v: 1, at: 2, stage: 'b', surface: 's', endpoint: '/2', session: 'd' });
    expect(fs.existsSync(f + '.1')).toBe(false);
    expect(log.read().map((e) => e.at)).toEqual([1, 2]);
  });

  it('does not drop older blocks after repeated size overflows', () => {
    const f = tmpFile('block-rot-loss-');
    const log = new BlockLog(f, 80);
    for (let at = 1; at <= 4; at++) {
      log.append({ v: 1, at, stage: 'a', surface: 's', endpoint: '/x', session: 'd' });
    }
    expect(log.read().map((e) => e.at)).toEqual([1, 2, 3, 4]);
  });

  it('reads rotated entries as well as the active file', () => {
    const f = tmpFile('block-rot-read-');
    const log = new BlockLog(f, 80);
    for (let at = 1; at <= 3; at++) {
      log.append({ v: 1, at, stage: 'a', surface: 's', endpoint: '/x', session: 'd' });
    }
    expect(log.read().map((e) => e.at)).toEqual([1, 2, 3]);
    expect(JSON.parse(log.toJson())).toHaveLength(3);
    expect(log.toCsv().split('\n')).toHaveLength(4);
  });

  it('merges a pre-existing rotated segment before the active file', () => {
    const f = tmpFile('block-merge-');
    const entry = (at: number) => ({ v: 1, at, stage: 'a', surface: 's', endpoint: '/x', session: 'd' });
    fs.writeFileSync(f + '.1', [entry(1), entry(2)].map((e) => JSON.stringify(e)).join('\n') + '\n');
    fs.writeFileSync(f, JSON.stringify(entry(3)) + '\n');
    const log = new BlockLog(f);
    expect(log.read().map((e) => e.at)).toEqual([1, 2, 3]);
    expect(log.read({ limit: 2 }).map((e) => e.at)).toEqual([2, 3]);
    expect(log.read({ since: 2 }).map((e) => e.at)).toEqual([2, 3]);
  });

  it('fails open when the path is unwritable', () => {
    const log = new BlockLog(path.join(os.tmpdir(), 'far-block-absent', 'log.jsonl'));
    expect(() => { log.append({ v: 1, at: 1, stage: 'a', surface: 's', endpoint: '/1', session: 'd' }); }).not.toThrow();
  });
});
