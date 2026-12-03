import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Verifying the tarball before upload proves the local bytes are good. It does
// not prove the release serves them: an upload can drop or truncate an asset.
// The publish job must therefore read the release back and verify what a user
// would actually download.
const workflow = readFileSync(join(process.cwd(), '.github', 'workflows', 'release.yml'), 'utf8');

describe('published release verification', () => {
  it('runs after the release is created', () => {
    const created = workflow.indexOf('Create GitHub Release');
    const verified = workflow.indexOf('Verify published release assets');
    expect(created).toBeGreaterThan(-1);
    expect(verified).toBeGreaterThan(created);
  });

  it('downloads the release it just published', () => {
    const step = workflow.slice(workflow.indexOf('Verify published release assets'));
    expect(step).toMatch(/gh release download "\$TAG"/);
    expect(step).toContain('SHA256SUMS');
    expect(step).toMatch(/sbom\.spdx\.json/);
  });

  it('checks the checksum and the cosign signature of the download', () => {
    const step = workflow.slice(workflow.indexOf('Verify published release assets'));
    expect(step).toMatch(/sha256sum -c SHA256SUMS/);
    expect(step).toMatch(/cosign verify-blob/);
    expect(step).toMatch(/--certificate-identity[\s\S]*release\.yml@refs\/tags/);
  });
});
