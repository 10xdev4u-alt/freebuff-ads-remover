import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { RuleRegistry } from '../src/rule-registry.js';
import { PromotionEngine } from '../src/promotion.js';
import { ShieldStateStore } from '../src/shield-state.js';
import type { AdInterceptor } from '../src/interceptor.js';
import type { RuntimeVerifier, VerificationReport } from '../src/runtime-verifier.js';

const repo = path.resolve(__dirname, '..');
const corpusDir = path.join(repo, 'corpus');

describe('runtime promotion', () => {
  beforeAll(() => {
    if (!fs.existsSync(path.join(repo, 'dist', 'interceptor.js'))) {
      // build not required for these unit tests
    }
  });

  it('observes and becomes eligible after promoteAfter launches', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const statePath = path.join(tmp, 'shield-state.json');
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry: new RuleRegistry(),
      statePath,
      corpusDir,
      configDir: tmp,
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave29-proof');
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave29-proof');
    expect(engine.eligible()).toContain('route:/api/ad/wave29-proof');
  });

  it('quarantines a candidate that fails the static gate', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const statePath = path.join(tmp, 'shield-state.json');
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry: new RuleRegistry(),
      statePath,
      corpusDir,
      configDir: tmp,
    });
    engine.beginLaunch();
    engine.observe('route:/healthz');
    const results = await engine.tick();
    expect(results[0]?.status).toBe('quarantined');
    expect(engine.isQuarantined('route:/healthz')).toBe(true);
  });

  it('promotes a valid candidate, rebuilds patterns, and persists', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const statePath = path.join(tmp, 'shield-state.json');
    const registry = new RuleRegistry();
    const syncPatterns = vi.fn();
    const interceptor = { syncPatterns } as unknown as AdInterceptor;
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry,
      statePath,
      corpusDir,
      configDir: tmp,
      interceptor,
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave29-proof');
    const results = await engine.tick();
    expect(results[0]?.status).toBe('promoted');
    expect(syncPatterns).toHaveBeenCalled();
    expect(fs.existsSync(path.join(tmp, 'rules.json'))).toBe(true);
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'rules.json'), 'utf8')) as { endpoints: string[] };
    expect(saved.endpoints).toContain('/api/ad/wave29-proof');
  });

  it('rolls back and quarantines when the live gate fails', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const statePath = path.join(tmp, 'shield-state.json');
    const registry = new RuleRegistry();
    const syncPatterns = vi.fn();
    const interceptor = { syncPatterns } as unknown as AdInterceptor;
    const verifier = {
      run: async (): Promise<VerificationReport> => ({ pass: false, reason: 'control-not-reached', targets: 1, probes: [], at: Date.now() }),
    } as unknown as RuntimeVerifier;
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry,
      statePath,
      corpusDir,
      configDir: tmp,
      interceptor,
      runtimeVerifier: verifier,
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave29-proof');
    const results = await engine.tick();
    expect(results[0]?.status).toBe('rolled-back');
    expect(engine.isQuarantined('route:/api/ad/wave29-proof')).toBe(true);
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'rules.json'), 'utf8')) as { endpoints: string[] };
    expect(saved.endpoints).not.toContain('/api/ad/wave29-proof');
  });

  it('keeps an earlier promotion when a no-op candidate fails the live gate', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const statePath = path.join(tmp, 'shield-state.json');
    const registry = new RuleRegistry();
    registry.apply({
      addEndpoints: ['/api/ad/wave224-seed'], addSelectors: {}, source: 'seed',
    });
    const verifier = {
      run: async (): Promise<VerificationReport> => ({
        pass: false, reason: 'ad-not-blocked', targets: 1, probes: [], at: Date.now(),
      }),
    } as unknown as RuntimeVerifier;
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry,
      statePath,
      corpusDir,
      configDir: tmp,
      runtimeVerifier: verifier,
    });
    engine.beginLaunch();
    // The delta re-adds an endpoint that is already present, so apply() is a
    // no-op and pushes no history entry.
    engine.observe('route:/api/ad/wave224-seed');
    const results = await engine.tick();

    expect(results[0]?.status).toBe('rolled-back');
    expect(registry.current().endpoints).toContain('/api/ad/wave224-seed');
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'rules.json'), 'utf8')) as { endpoints: string[] };
    expect(saved.endpoints).toContain('/api/ad/wave224-seed');
  });

  it('respects maxPromotedRules', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const statePath = path.join(tmp, 'shield-state.json');
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry: new RuleRegistry(),
      statePath,
      maxPromotedRules: 0,
      corpusDir,
      configDir: tmp,
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave29-proof');
    const results = await engine.tick();
    expect(results).toHaveLength(0);
  });

  it('N concurrent ticks promote once', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const statePath = path.join(tmp, 'shield-state.json');
    const registry = new RuleRegistry();
    const syncPatterns = vi.fn();
    const interceptor = { syncPatterns } as unknown as AdInterceptor;
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry,
      statePath,
      corpusDir,
      configDir: tmp,
      interceptor,
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave29-proof');
    const results = await Promise.all([engine.tick(), engine.tick(), engine.tick()]);
    for (const r of results) {
      expect(r).toHaveLength(1);
      expect(r[0]?.status).toBe('promoted');
    }
    expect(syncPatterns).toHaveBeenCalledTimes(1);
  });

});

describe('runtime promotion branches', () => {
  it('tick is a no-op when disabled', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: false,
      registry: new RuleRegistry(),
      statePath: path.join(tmp, 'shield-state.json'),
      corpusDir,
      configDir: tmp,
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave29-proof');
    expect(await engine.tick()).toEqual([]);
    expect(engine.eligible()).toEqual([]);
  });

  it('promote() honors its guards', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const statePath = path.join(tmp, 'shield-state.json');
    const store = new ShieldStateStore(statePath);
    store.quarantine('route:x', 'nope');
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry: new RuleRegistry(),
      statePath,
      maxPromotedRules: 0,
      corpusDir,
      configDir: tmp,
    });
    expect(engine.promote('route:x', { addEndpoints: [], addSelectors: {}, source: 't' })).toBe(false);
  });

  it('does not roll back when rollbackOnFailure is false', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const registry = new RuleRegistry();
    const interceptor = { syncPatterns: vi.fn() } as unknown as AdInterceptor;
    const verifier = {
      run: async (): Promise<VerificationReport> => ({ pass: false, reason: 'control-not-reached', targets: 1, probes: [], at: Date.now() }),
    } as unknown as RuntimeVerifier;
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry,
      statePath: path.join(tmp, 'shield-state.json'),
      corpusDir,
      configDir: tmp,
      interceptor,
      runtimeVerifier: verifier,
      rollbackOnFailure: false,
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave29-proof');
    await engine.tick();
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'rules.json'), 'utf8')) as { endpoints: string[] };
    expect(saved.endpoints).toContain('/api/ad/wave29-proof');
  });

  it('the live gate receives the promoted route', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const seen: string[] = [];
    const verifier = {
      run: async (extra: string[] = []) => {
        seen.push(...extra);
        return { pass: true, targets: 1, probes: [], at: Date.now() } as unknown as VerificationReport;
      },
    } as unknown as RuntimeVerifier;
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry: new RuleRegistry(),
      statePath: path.join(tmp, 'shield-state.json'),
      corpusDir,
      configDir: tmp,
      runtimeVerifier: verifier,
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave29-proof');
    await engine.tick();
    expect(seen).toContain('/api/ad/wave29-proof');
  });

  it('promotes without a verifier and uses setLiveGate', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry: new RuleRegistry(),
      statePath: path.join(tmp, 'shield-state.json'),
      corpusDir,
      configDir: tmp,
    });
    engine.setLiveGate(async () => ({ pass: true, targets: 1, probes: [], at: Date.now() }));
    // no verifier attached, so live gate is skipped and static gate alone promotes
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave29-proof');
    const results = await engine.tick();
    expect(results[0]?.status).toBe('promoted');
  });

  it('does not re-promote an already-promoted route on a later tick', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-dedupe-'));
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry: new RuleRegistry(),
      statePath: path.join(tmp, 'shield-state.json'),
      corpusDir,
      configDir: tmp,
      maxPromotedRules: 2,
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/alpha');
    const first = await engine.tick();
    expect(first.map((r) => r.id)).toEqual(['route:/api/ad/alpha']);

    engine.beginLaunch();
    engine.observe('route:/api/ad/beta');
    const second = await engine.tick();
    expect(second.map((r) => r.id)).toEqual(['route:/api/ad/beta']);
    expect(second[0]?.status).toBe('promoted');
    expect(engine.stateStore().promotedCount()).toBe(2);
  });

  it('loads corrupted state as empty', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-'));
    const statePath = path.join(tmp, 'shield-state.json');
    fs.writeFileSync(statePath, '{not json');
    const store = new ShieldStateStore(statePath);
    expect(store.launches('x')).toBe(0);
  });

  it('forgets a promotion the registry no longer contains', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-drift-'));
    const engine = new PromotionEngine({
      promoteAfter: 99,
      enabled: true,
      registry: new RuleRegistry(),
      statePath: path.join(tmp, 'shield-state.json'),
      corpusDir,
      configDir: tmp,
      maxPromotedRules: 1,
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/alpha');
    engine.stateStore().promote('route:/api/ad/alpha');
    expect(engine.canPromote()).toBe(false);

    await engine.tick();

    expect(engine.stateStore().promotedCount()).toBe(0);
    expect(engine.canPromote()).toBe(true);
  });

  it('keeps a promotion whose endpoint is still live', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-live-'));
    const registry = new RuleRegistry();
    registry.apply({ addEndpoints: ['/api/ad/live'], addSelectors: {}, source: 'test' });
    const engine = new PromotionEngine({
      promoteAfter: 99,
      enabled: true,
      registry,
      statePath: path.join(tmp, 'shield-state.json'),
      corpusDir,
      configDir: tmp,
      maxPromotedRules: 1,
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/live');
    engine.stateStore().promote('route:/api/ad/live');

    await engine.tick();

    expect(engine.stateStore().promotedCount()).toBe(1);
    expect(engine.stateStore().isPromoted('route:/api/ad/live')).toBe(true);
  });

  it('keeps a promotion whose encoded id matches a decoded endpoint', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-encoded-'));
    const registry = new RuleRegistry();
    registry.apply({ addEndpoints: ['/api/ad/Alpha'], addSelectors: {}, source: 'test' });
    const engine = new PromotionEngine({
      promoteAfter: 99,
      enabled: true,
      registry,
      statePath: path.join(tmp, 'shield-state.json'),
      corpusDir,
      configDir: tmp,
      maxPromotedRules: 1,
    });
    engine.beginLaunch();
    engine.observe('route:/api/ad/%41lpha');
    engine.stateStore().promote('route:/api/ad/%41lpha');

    await engine.tick();

    expect(engine.stateStore().isPromoted('route:/api/ad/%41lpha')).toBe(true);
    expect(engine.canPromote()).toBe(false);
  });

  it('does not promote when autoHeal is disabled during the live gate', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-disable-'));
    const registry = new RuleRegistry();
    const syncPatterns = vi.fn();
    const interceptor = { syncPatterns } as unknown as AdInterceptor;
    let release!: (report: VerificationReport) => void;
    const gate = new Promise<VerificationReport>((resolve) => { release = resolve; });
    const verifier = { run: () => gate } as unknown as RuntimeVerifier;
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry,
      statePath: path.join(tmp, 'shield-state.json'),
      corpusDir,
      configDir: tmp,
      interceptor,
      runtimeVerifier: verifier,
    });
    engine.setLiveGate(() => gate);
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave29-proof');

    const pending = engine.tick();
    // A config reload lands while the awaited verification is in flight.
    engine.updateConfig({ enabled: false });
    release({ pass: true, targets: 1, probes: [], at: Date.now() });
    const results = await pending;

    expect(results[0]?.status).not.toBe('promoted');
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'rules.json'), 'utf8')) as { endpoints: string[] };
    expect(saved.endpoints).not.toContain('/api/ad/wave29-proof');
  });

  it('does not persist a promotion before the live gate passes', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'far-promo-pending-'));
    const registry = new RuleRegistry();
    let release!: (report: VerificationReport) => void;
    const gate = new Promise<VerificationReport>((resolve) => { release = resolve; });
    const engine = new PromotionEngine({
      promoteAfter: 1,
      enabled: true,
      registry,
      statePath: path.join(tmp, 'shield-state.json'),
      corpusDir,
      configDir: tmp,
      runtimeVerifier: { run: () => gate } as unknown as RuntimeVerifier,
    });
    engine.setLiveGate(() => gate);
    engine.beginLaunch();
    engine.observe('route:/api/ad/wave279-pending');

    const pending = engine.tick();
    // The app quits (or crashes) while the awaited live gate is still in
    // flight; the next launch reads rules.json. An unverified rule must not
    // be there yet.
    const onDisk = RuleRegistry.load(tmp);
    expect(onDisk?.current().endpoints ?? []).not.toContain('/api/ad/wave279-pending');

    release({ pass: true, targets: 1, probes: [], at: Date.now() });
    const results = await pending;
    expect(results[0]?.status).toBe('promoted');
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'rules.json'), 'utf8')) as { endpoints: string[] };
    expect(saved.endpoints).toContain('/api/ad/wave279-pending');
  });
});
