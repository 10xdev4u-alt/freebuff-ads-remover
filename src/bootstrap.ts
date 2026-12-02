import path from 'node:path';
import { mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { loadConfig, watchConfig, getConfigDir, type Config } from './config.js';
import { Logger } from './logger.js';
import { AdInterceptor } from './interceptor.js';
import { CssInjector } from './css-injector.js';
import { Dashboard, loadPackageVersion } from './dashboard.js';
import { StatsStore } from './stats-store.js';
import { ElectronHook } from './electron-hook.js';
import { RuntimeVerifier } from './runtime-verifier.js';
import { startVerifyService } from './verify-service.js';
import type { VerifyServiceHandle } from './verify-service.js';
import type { ElectronApi } from './electron-hook.js';
import type { StatsSnapshot } from './types.js';
import { getElectron } from './electron-bridge.js';
import { createCrashGuard } from './crash-guard.js';
import { ShadowCapture } from './shadow-capture.js';
import { BlockLog } from './block-log.js';
import { MissLog } from './miss-log.js';
import { OutcomeLog } from './outcome-log.js';
import { loadEffectiveRegistry } from './rule-registry.js';
import { PromotionEngine } from './promotion.js';
import { GhostRuntime } from './ghost/runtime.js';

export { AD_SURFACES, AD_ENDPOINTS, AD_STAGES, PLACEMENT_IDS, DEFAULT_CONFIG, PIPELINE_STAGES, STAGE_LABELS, stageForEndpoint } from './types.js';
export type { AdSurface, AdEndpoint, AdStage, ExtensionConfig, InterceptResult, AdPattern, BlockEvent, StatsSnapshot, FarBuffShieldApi } from './types.js';
export { loadConfig, saveConfig, getConfigPath, getConfigDir, watchConfig, PRESETS } from './config.js';
export type { Preset } from './config.js';
export type { Config } from './config.js';
export { Logger } from './logger.js';
export { AdInterceptor } from './interceptor.js';
export { CssInjector } from './css-injector.js';
export type { CssInjectionTarget } from './css-injector.js';
export { Dashboard, HIDE_SELECTORS, loadClientSource, loadPackageVersion } from './dashboard.js';
export { StatsStore } from './stats-store.js';
export { ElectronHook } from './electron-hook.js';
export type { ElectronApi } from './electron-hook.js';
export { WebContentsCssTarget } from './web-contents-css.js';
export { WebContentsScriptTarget } from './web-contents-script.js';
export { buildDomRemoverScript, buildDomRemoverFromSelectors } from './dom-remover.js';
export { buildDomProbeScript } from './dom-probe.js';
export { createCrashGuard } from './crash-guard.js';
export { RuleRegistry, baseRuleSet } from './rule-registry.js';
export { synthesizeDelta } from './rule-synthesis.js';
export { verifyDelta } from './delta-gate.js';
export { PromotionEngine } from './promotion.js';
export { buildTrustReport } from './trust-report.js';
export { rulesForPreset, loadRules } from './ghost/rules.js';
export { installScrubber, isAdContext, scrubPayload } from './ghost/identifier-scrubber.js';
export { neutralizeMarkers, DEFAULT_MARKERS } from './ghost/dom-marker-neutralizer.js';
export { eraseContext } from './ghost/context-eraser.js';
export { verifyStealth } from './ghost/stealth-verifier.js';
export { runCli } from './cli.js';
export { runGate } from './gate.js';
export { loadCorpus, verifyCorpus } from './corpus.js';
export { RuntimeVerifier } from './runtime-verifier.js';
export type { VerificationReport, ProbeResult, RuntimeVerifierConfig } from './runtime-verifier.js';

let logger: Logger | null = null;
let interceptor: AdInterceptor | null = null;
let cssInjector: CssInjector | null = null;
let statsStore: StatsStore | null = null;
let dashboard: Dashboard | null = null;
let electronHook: ElectronHook | null = null;
let unwatchConfig: (() => void) | null = null;
let runtimeVerifier: RuntimeVerifier | null = null;
let ghostRuntime: GhostRuntime | null = null;
let verifyService: VerifyServiceHandle | null = null;
let verifyServiceStarting = false;
let verifyServiceWanted = false;
let verifyTimer: ReturnType<typeof setTimeout> | null = null;
let promotionEngine: PromotionEngine | null = null;
const crashGuard = createCrashGuard();

// Boot and live reload both route through here. `verify.enabled` used to be
// read once at construction, so disabling left the loopback server (and its
// token) serving /report and /export until quit, and enabling started nothing
// until restart.
function syncVerifyService(config: Config, blockLog: BlockLog): void {
  verifyServiceWanted = config.verify.enabled;
  if (!config.verify.enabled) {
    const svc = verifyService;
    verifyService = null;
    if (svc) void svc.close().catch(() => {});
    return;
  }
  if (verifyService || verifyServiceStarting) return;
  const verifier = runtimeVerifier;
  const log = logger;
  if (!verifier || !log) return;
  verifyServiceStarting = true;
  void startVerifyService(
    { enabled: true, port: config.verify.port, tokenPath: (getConfigDir() + '/verify.json') },
    verifier,
    log,
    loadPackageVersion(),
    blockLog,
  ).then((h) => {
    verifyServiceStarting = false;
    if (!h) return;
    // A reload may have disabled verification while the socket was binding.
    if (!verifyServiceWanted) { void h.close().catch(() => {}); return; }
    verifyService = h;
  }).catch((e: unknown) => {
    verifyServiceStarting = false;
    log.warn('Verify service failed', e);
  });
}

// Machine-readable proof that activate() reached its success path. The load
// marker in app.asar only shows the loader was present; the launcher's
// pre-exec check cannot see a boot it has not started yet. This receipt is
// written by bootstrap itself and consumed by scripts/check-runtime-load.mjs
// (and by the headless E2E). It is a diagnostic claim, never an ad-blocking
// gate: PID reuse and clock skew mean freshness + liveness reduce false
// positives rather than eliminate them.
function loadReceiptPath(): string {
  return path.join(getConfigDir(), 'load-receipt.json');
}

function clearLoadReceipt(): void {
  try {
    rmSync(loadReceiptPath(), { force: true });
  } catch { /* diagnostic file only */ }
}

function writeLoadReceipt(): void {
  try {
    const dir = getConfigDir();
    mkdirSync(dir, { recursive: true });
    const target = loadReceiptPath();
    const tmp = `${target}.tmp-${String(process.pid)}`;
    writeFileSync(tmp, JSON.stringify({ status: 'loaded', at: new Date().toISOString(), pid: process.pid, version: loadPackageVersion() }), 'utf8');
    renameSync(tmp, target);
  } catch { /* never fail activation over a receipt */ }
}


export function activate(session?: unknown, electronApi?: ElectronApi): boolean {
  try {
    // A refused or failed activation must not leave a receipt that claims the
    // previous launch succeeded.
    clearLoadReceipt();
    if (!crashGuard.shouldActivate()) {
      console.warn('[freebuff-ads-remover] Crash loop detected; extension disabled. Reset crash count to retry.');
      return false;
    }
    crashGuard.markRunning();
    const config = loadConfig();
    logger = new Logger(config.logLevel, config.logToFile);
    logger.info('Freebuff Ads Remover activating...');
    statsStore = new StatsStore();
    const shadowCapture = new ShadowCapture(config.shadow);
    const blockLog = new BlockLog(getConfigDir() + '/block-log.jsonl');
    const missLog = new MissLog(getConfigDir() + '/miss-log.jsonl');
    const outcomeLog = new OutcomeLog(getConfigDir() + '/outcomes.jsonl');
    const registry = loadEffectiveRegistry(getConfigDir());
    const engine = new PromotionEngine({ promoteAfter: config.shield.promoteAfter, enabled: config.shield.autoHeal, registry, statePath: getConfigDir() + '/shield-state.json', maxPromotedRules: config.shield.maxPromotedRules, rollbackOnFailure: config.shield.rollbackOnFailure, corpusDir: path.join(__dirname, '..', 'corpus'), configDir: getConfigDir() });
    promotionEngine = engine;
    engine.beginLaunch();
    // Promotion engine (opt-in via shield.autoHeal).
    interceptor = new AdInterceptor(config, logger, statsStore, shadowCapture, registry, blockLog, missLog, (route) => { engine.observe('route:' + route); }, outcomeLog, () => { void engine.tick(); });
    engine.setInterceptor(interceptor);
    cssInjector = new CssInjector(config, logger, registry);
    dashboard = new Dashboard(statsStore, logger, { enabled: config.dashboard, blockLog });
    electronHook = new ElectronHook(interceptor, cssInjector, logger, dashboard, config.domRemoval, config);
    if (session) {
      electronHook.activate(session, electronApi);
      if (!electronHook.isActive()) {
        // No interception listeners were installed; a "loaded" receipt would
        // certify an inert extension to the E2E gate and launcher diagnostics.
        logger.error('Electron hook did not activate; refusing to certify load');
        return false;
      }
    }
    // Clear the crash sentinel on a graceful quit. Without this the sentinel
    // survives every ordinary exit and the guard eventually disables the
    // extension after a few launches (fail-open for the host, but the user
    // loses ad blocking). Tests and non-Electron hosts pass no app object.
    if (electronApi?.app.on) {
      try {
        electronApi.app.on('will-quit', () => { deactivate(); });
      } catch (err) {
        logger.warn('will-quit hook failed', err);
      }
    }
    // Ghost Mode runtime (default off). The module tail prearms the IPC guard
    // so host handlers registered by main.cjs are covered; apply the loaded
    // config to that instance instead of wrapping a second time.
    if (ghostRuntime) ghostRuntime.updateConfig(config.ghost);
    else ghostRuntime = new GhostRuntime(config.ghost);
    ghostRuntime.activate(electronApi?.ipcMain);
    // Verification subsystem (fail-open).
    try {
      runtimeVerifier = new RuntimeVerifier(logger, {
        timeoutMs: config.verify.timeoutMs,
        probeRoutes: config.verify.probeRoutes,
        controlRoutes: config.verify.controlRoutes,
        concurrency: config.verify.concurrency,
        orchestratorOrigin: config.verify.orchestratorOrigin,
      });
      promotionEngine.setRuntimeVerifier(runtimeVerifier);
      const attachAll = (): void => {
        try {
          const ec = getElectron();
          const all = ec?.webContents?.getAllWebContents() ?? [];
          runtimeVerifier?.watch(ec?.app, () => (ec?.webContents?.getAllWebContents() ?? []) as unknown as Parameters<RuntimeVerifier['attachAll']>[0]);
          runtimeVerifier?.attachAll(all as unknown as Parameters<RuntimeVerifier['attachAll']>[0]);
        } catch (e) {
          logger?.warn('Verifier attach failed', e);
        }
      };
      attachAll();
      syncVerifyService(config, blockLog);
      if (config.verify.runOnBoot) {
        verifyTimer = setTimeout(() => {
          if (!runtimeVerifier) return;
          void runtimeVerifier.run().then((report) => {
            if (report.reason === 'control-not-reached') {
              const rolled = registry.rollbackFromDisk(getConfigDir());
              if (rolled) {
                // The interceptor snapshots patterns at construction; without
                // this the rolled-back rules keep blocking for this session.
                interceptor?.syncPatterns();
                logger?.warn('shield: rolled back promoted rules due to control-not-reached');
              }
            }
          }).catch((e: unknown) => logger?.warn('Verify run failed', e));
        }, config.verify.settleMs);
      }
    } catch (e) {
      logger.warn('Verification subsystem failed to start', e);
    }
    unwatchConfig = watchConfig((newConfig) => {
      logger?.info('Config changed, reloading...');
      interceptor?.updateConfig(newConfig);
      void cssInjector?.updateConfig(newConfig);
      electronHook?.updateConfig(newConfig);
      promotionEngine?.updateConfig({
        enabled: newConfig.shield.autoHeal,
        promoteAfter: newConfig.shield.promoteAfter,
        maxPromotedRules: newConfig.shield.maxPromotedRules,
        rollbackOnFailure: newConfig.shield.rollbackOnFailure,
      });
      ghostRuntime?.updateConfig(newConfig.ghost);
      dashboard?.setEnabled(newConfig.dashboard);
      syncVerifyService(newConfig, blockLog);
      runtimeVerifier?.updateConfig({
        timeoutMs: newConfig.verify.timeoutMs,
        probeRoutes: newConfig.verify.probeRoutes,
        controlRoutes: newConfig.verify.controlRoutes,
        concurrency: newConfig.verify.concurrency,
        orchestratorOrigin: newConfig.verify.orchestratorOrigin,
      });
      logger?.setLevel(newConfig.logLevel);
      logger?.setLogToFile(newConfig.logToFile);
    });
    logger.info('Freebuff Ads Remover activated successfully');
    writeLoadReceipt();
    return true;
  } catch (err) {
    console.error('[freebuff-ads-remover] Activation failed:', err);
    return false;
  }
}

export function deactivate(): void {
  try {
    clearLoadReceipt();
    crashGuard.markCleanExit();
    if (verifyTimer) clearTimeout(verifyTimer);
    verifyService?.close().catch(() => {});
    runtimeVerifier?.detachAll();
    // detachAll only detaches debuggers; the web-contents-created listener
    // installed by watch() needs dispose() or new windows keep re-attaching.
    runtimeVerifier?.dispose();
    electronHook?.deactivate();
    ghostRuntime?.deactivate();
    unwatchConfig?.();
    // Observations are debounced; flush them before quit so this launch counts
    // and the next boot can meet promoteAfter without an extra launch.
    promotionEngine?.stateStore().flush();
    logger?.info('Freebuff Ads Remover deactivated');
  } catch (err) {
    console.error('[freebuff-ads-remover] Deactivation failed:', err);
  } finally {
    electronHook = null;
    runtimeVerifier = null;
    verifyService = null;
    verifyServiceStarting = false;
    verifyServiceWanted = false;
    verifyTimer = null;
    interceptor = null;
    cssInjector = null;
    statsStore = null;
    dashboard = null;
    ghostRuntime = null;
    unwatchConfig = null;
    promotionEngine = null;
  }
}

export function getStats(): { requestCount: number; blockCount: number; patterns: number } | null {
  return interceptor?.getStats() ?? null;
}

export function getShieldSnapshot(): StatsSnapshot | null {
  return statsStore?.snapshot() ?? null;
}

export function getGhostReport() { return ghostRuntime ? ghostRuntime.report() : null; }

export function isElectronAvailable(): boolean {
  try {
    return typeof process !== 'undefined' && !!process.versions.electron;
  } catch {
    return false;
  }
}

if (isElectronAvailable()) {
  const electron = getElectron();
  if (electron) {
    // Arm Ghost Mode's IPC guard synchronously. The loader requires this
    // module before main.cjs registers its handlers, and whenReady resolves
    // only after that; arming here is the only point that can still wrap them.
    if (electron.ipcMain) {
      ghostRuntime = new GhostRuntime(loadConfig().ghost);
      ghostRuntime.prearm(electron.ipcMain);
    }
    void electron.app
      .whenReady()
      .then(() => {
        activate(electron.session, electron);
      })
      .catch((err: unknown) => {
        console.error('[freebuff-ads-remover] app.whenReady failed:', err);
      });
  }
}
