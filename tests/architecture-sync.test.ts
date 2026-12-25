import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  architectureModuleFindings,
  listSourceModules,
} from '../scripts/docs-check.mjs';

// docs/ARCHITECTURE.md's module map is the one place a contributor looks to
// learn what lives in src/. It drifted to nine modules (and a phantom
// src/index.ts) while src/ grew to 49. The docs gate now fails when the map
// and the directory disagree, so this test breaks each half of that rule.
describe('ARCHITECTURE module map', () => {
  const root = process.cwd();
  const architecture = readFileSync(join(root, 'docs', 'ARCHITECTURE.md'), 'utf8');
  const modules = listSourceModules(root);

  it('is current for this checkout', () => {
    expect(architectureModuleFindings(architecture, modules)).toEqual([]);
  });

  it('names every module on disk', () => {
    const withoutLogger = architecture.replaceAll('src/logger.ts', 'src/logger');
    expect(architectureModuleFindings(withoutLogger, modules)).toContain(
      'ARCHITECTURE.md module map missing src/logger.ts',
    );
  });

  it('rejects a module that no longer exists', () => {
    const doc = `${architecture}\n- \`src/ghost-module.ts\`\n`;
    expect(architectureModuleFindings(doc, modules)).toContain(
      'ARCHITECTURE.md references missing src/ghost-module.ts',
    );
  });

  it('reads the real src directory', () => {
    expect(modules).toContain('bootstrap.ts');
    expect(modules).toContain('types.ts');
    expect(modules.length).toBeGreaterThan(40);
  });
});
