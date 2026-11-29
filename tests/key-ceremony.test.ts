import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('key ceremony', () => {
  it('writes private signing keys with owner-only permissions', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'key-ceremony-'));
    try {
      execFileSync(process.execPath, [
        path.join(process.cwd(), 'scripts', 'key-ceremony.mjs'), dir,
      ], { encoding: 'utf8' });
      for (const file of ['root-private.pem', 'intermediate-private.pem']) {
        expect(fs.statSync(path.join(dir, file)).mode & 0o777).toBe(0o600);
      }
      for (const file of ['root-public.pem', 'intermediate-public.pem', 'intermediate.sig']) {
        expect(fs.existsSync(path.join(dir, file))).toBe(true);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
