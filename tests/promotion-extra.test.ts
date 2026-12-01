import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { RuleRegistry } from '../src/rule-registry.js';
import { PromotionEngine } from '../src/promotion.js';
import type { AdInterceptor } from '../src/interceptor.js';
import type { RuntimeVerifier, VerificationReport } from '../src/runtime-verifier.js';

const repo = path.resolve(__dirname, '..');
const corpusDir = path.join(repo, 'corpus');

function makeEngine(tmp: string, opts: Partial<ConstructorParameters<typeof PromotionEngine>[0]> = {}): PromotionEngine {
  return new PromotionEngine({
    promoteAfter: 1,
    enabled: true,
    registry: new RuleRegistry(),
    statePath: path.join(tmp, 'shield-state.json'),
    corpusDir,
    configDir: tmp,
    ...opts,
  });
}

function verifier(report: VerificationReport): RuntimeVerifier {
  return { run: vi.fn(async () => report) } as unknown as RuntimeVerifier;
}

describe('promotion engine extra branches', () => {
  it('applies a live config update to the engine settings', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const engine = makeEngine(tmp);
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave233-live');
    engine.updateConfig({ enabled: false, promoteAfter: 99 });
    expect(engine.eligible()).toEqual([]);
    expect(await engine.tick()).toEqual([]);
    engine.updateConfig({ enabled: true, promoteAfter: 1, maxPromotedRules: 1 });
    expect(engine.eligible()).toEqual(['route:/api/ad/wave233-live']);
    expect(engine.canPromote()).toBe(true);
    // An empty patch leaves every setting untouched.
    engine.updateConfig({});
    expect(engine.eligible()).toEqual(['route:/api/ad/wave233-live']);
    expect(engine.canPromote()).toBe(true);
  });

  it('uses the injected live gate when one is set', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const seen: string[] = [];
    const engine = makeEngine(tmp, {
      runtimeVerifier: verifier({ pass: true, targets: 1, probes: [], at: Date.now() }),
    });
    engine.setLiveGate(async (_v, route) => {
      seen.push(route);
      return { pass: true, targets: 1, probes: [], at: Date.now() };
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave29-proof');
    const results = await engine.tick();
    expect(results[0]?.status).toBe('promoted');
    expect(seen).toEqual(['/api/ad/wave29-proof']);
  });

  it('rolls back without a reason when the live report has none', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const syncPatterns = vi.fn();
    const engine = makeEngine(tmp, {
      registry: new RuleRegistry(),
      interceptor: { syncPatterns } as unknown as AdInterceptor,
      runtimeVerifier: verifier({ pass: false, targets: 1, probes: [], at: Date.now() }),
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave29-proof');
    const results = await engine.tick();
    expect(results[0]?.status).toBe('rolled-back');
    expect(results[0]?.reason).toBeUndefined();
    expect(engine.isQuarantined('route:/api/ad/wave29-proof')).toBe(true);
  });

  it('retries a route after a transient live-gate failure', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-transient-'));
    const id = 'route:/api/ad/transient-proof';
    let attached = false;
    const runtimeVerifier = {
      run: vi.fn(async () => attached
        ? { pass: true, targets: 1, probes: [], at: Date.now() }
        : { pass: false, reason: 'no-attached-targets', targets: 0, probes: [], at: Date.now() }),
    } as unknown as RuntimeVerifier;
    const engine = makeEngine(tmp, { runtimeVerifier });

    engine.beginLaunch();
    engine.observe(id);
    const first = await engine.tick();
    expect(first[0]?.status).toBe('rolled-back');
    expect(engine.isQuarantined(id)).toBe(false);

    attached = true;
    engine.beginLaunch();
    engine.observe(id);
    const second = await engine.tick();
    expect(second[0]?.status).toBe('promoted');
    expect(engine.isQuarantined(id)).toBe(false);
  });

  it('does not poison the recovery snapshot on a rejected promotion', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-prev-'));
    const route = '/api/ad/promotion-rejected-route';
    const engine = makeEngine(tmp, {
      runtimeVerifier: verifier({
        pass: false, reason: 'control-not-reached', targets: 1, probes: [], at: Date.now(),
      }),
    });
    engine.beginLaunch();
    engine.observe(`route:${route}`);
    const results = await engine.tick();
    expect(results[0]?.status).toBe('rolled-back');

    const prevPath = path.join(tmp, 'rules.prev.json');
    if (fs.existsSync(prevPath)) {
      const prev = JSON.parse(fs.readFileSync(prevPath, 'utf8')) as { endpoints: string[] };
      expect(prev.endpoints).not.toContain(route);
    }
    const healed = RuleRegistry.load(tmp)?.rollbackFromDisk(tmp);
    expect(healed?.endpoints ?? []).not.toContain(route);
  });

  it('promote() refuses when the engine is disabled', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const engine = makeEngine(tmp, { enabled: false });
    expect(engine.promote('route:/api/ad/x', { addEndpoints: ['/api/ad/x'], addSelectors: {}, source: 't' })).toBe(false);
  });

  it('promote() refuses when the promotion quota is exhausted', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const engine = makeEngine(tmp, { maxPromotedRules: 0 });
    expect(engine.promote('route:/api/ad/x', { addEndpoints: ['/api/ad/x'], addSelectors: {}, source: 't' })).toBe(false);
  });

  it('rollback() is a no-op when rollbackOnFailure is false', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const registry = new RuleRegistry();
    const engine = makeEngine(tmp, { registry, rollbackOnFailure: false });
    registry.apply({ addEndpoints: ['/api/ad/x'], addSelectors: {}, source: 't' });
    expect(() => { engine.rollback(); }).not.toThrow();
    expect(registry.current().endpoints).toContain('/api/ad/x');
  });
});
