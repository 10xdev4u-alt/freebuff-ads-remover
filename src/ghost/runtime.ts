import { wrapIpcMain } from './ipc-guard.js';
import { rulesForPreset } from './rules.js';

export interface GhostRuntimeConfig { enabled: boolean; preset: 'standard' | 'aggressive' | 'paranoid' }

type GhostIpc = {
  on: (c: string, l: (...a: unknown[]) => void) => void;
  handle: (c: string, h: (...a: unknown[]) => unknown) => void;
};

export class GhostRuntime {
  private config: GhostRuntimeConfig;
  private ipc: GhostIpc | null = null;
  private ipcHandle: { uninstall: () => void } | null = null;
  private active = false;

  constructor(config: GhostRuntimeConfig) {
    this.config = { ...config };
  }

  /**
   * Install the guard before the host app registers its ipcMain handlers.
   * The packaged loader requires this module at the top of electron/main.cjs,
   * but activation waits for app.whenReady() — by then main.cjs has registered
   * every handler, and wrapIpcMain cannot reach listeners Electron already
   * holds. The resolver returns no rules while disabled, so prearming an
   * opt-out install behaves as a pass-through.
   */
  prearm(ipc: GhostIpc): void {
    this.ipc = ipc;
    this.installGuard();
  }

  activate(ipc?: GhostIpc): void {
    // Remember the binding even while disabled: the config watcher can enable
    // Ghost Mode later without passing IPC again.
    if (ipc) this.ipc = ipc;
    if (!this.config.enabled) return;
    this.installGuard();
    this.active = true;
  }

  private installGuard(): void {
    if (this.ipcHandle || !this.ipc) return;
    // Resolve the preset on every invocation: uninstall() cannot unwrap
    // listeners already registered with Electron, so capturing rules here
    // would keep an old opt-out/in in force after a config change.
    this.ipcHandle = wrapIpcMain(this.ipc, () => {
      if (!this.config.enabled) return { signatures: [], fields: [] };
      const rules = rulesForPreset(this.config.preset);
      return {
        signatures: rules.filter((r) => r.context === 'postMessage').map((r) => r.match.signature),
        fields: rules.flatMap((r) => r.fields ?? []),
      };
    });
  }

  deactivate(): void {
    if (this.ipcHandle) { this.ipcHandle.uninstall(); this.ipcHandle = null; }
    this.active = false;
  }

  updateConfig(config: GhostRuntimeConfig): void {
    this.config = { ...config };
    // Never uninstall on disable. The guard stays installed so a later enable
    // covers handlers Electron registered while Ghost Mode was off; while
    // disabled the resolver yields no rules, which is a pass-through.
    if (this.config.enabled) {
      this.installGuard();
      this.active = true;
    } else {
      this.active = false;
    }
  }

  report(): { enabled: boolean; preset: string; active: boolean } {
    return { enabled: this.config.enabled, preset: this.config.preset, active: this.active };
  }
}
