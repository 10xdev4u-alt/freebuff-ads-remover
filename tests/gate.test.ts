import { describe, it, expect } from 'vitest';
import { runGate } from '../src/gate.js';
import { RuleRegistry } from '../src/rule-registry.js';
import path from 'node:path';

describe('gate', () => {
  it('rejects a saved rule set that collides with a protected route', () => {
    const registry = new RuleRegistry();
    registry.apply({ addEndpoints: ['/api/user'], addSelectors: {}, source: 'test' });
    const report = runGate(path.join(process.cwd(), 'corpus'), registry);
    expect(report.pass).toBe(false);
    expect(report.reason).toBe('protected-route-collision');
  });

  it('passes on main corpus', () => {
    const r = runGate(path.join(process.cwd(), 'corpus'));
    expect(r.pass).toBe(true);
    expect(r.missedAds).toHaveLength(0);
    expect(r.falsePositives).toHaveLength(0);
    expect(r.recall).toBe(1);
    expect(r.precision).toBe(1);
  });
});
