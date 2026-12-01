import { isAdContext, scrubPayload } from './identifier-scrubber.js';

export interface IpcMainLike {
  on(channel: string, listener: (...args: unknown[]) => void): void;
  handle(channel: string, handler: (...args: unknown[]) => unknown): void;
  removeListener?(channel: string, listener: (...args: unknown[]) => void): void;
}

const WRAPPED = Symbol('ghost-ipc-wrapped');

export interface GhostIpcRules { signatures: string[]; fields: string[] }

// Existing callers pass static arrays; the runtime passes a resolver so a
// preset change applies to listeners already registered with Electron (which
// cannot be unwrapped by uninstall()).
type RulesSource = string[] | (() => GhostIpcRules);

export function wrapIpcMain(ipc: IpcMainLike, source: RulesSource, staticFields: string[] = []): { uninstall: () => void } {
  const getRules: () => GhostIpcRules = typeof source === 'function'
    ? source
    : () => ({ signatures: source, fields: staticFields });
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const origOn = ipc.on;
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const origHandle = ipc.handle;
  if ((ipc as unknown as Record<symbol, boolean>)[WRAPPED]) {
    return { uninstall: () => {} };
  }
  const wrapListener = (listener: (...args: unknown[]) => void) => (...args: unknown[]) => {
    try {
      const rules = getRules();
      if (args.length > 1 && isAdContext(args[1], rules.signatures)) {
        args[1] = scrub(args[1], rules.fields);
      }
    } catch { /* fail open */ }
    listener(...args);
  };
  const wrapHandler = (handler: (...args: unknown[]) => unknown) => (...args: unknown[]) => {
    try {
      const rules = getRules();
      if (args.length > 1 && isAdContext(args[1], rules.signatures)) {
        args[1] = scrub(args[1], rules.fields);
      }
    } catch { /* fail open */ }
    return handler(...args);
  };
  ipc.on = (channel, listener) => { origOn.call(ipc, channel, wrapListener(listener)); };
  ipc.handle = (channel, handler) => { origHandle.call(ipc, channel, wrapHandler(handler)); };
  (ipc as unknown as Record<symbol, boolean>)[WRAPPED] = true;
  return {
    uninstall: () => {
      ipc.on = origOn;
      ipc.handle = origHandle;
      Reflect.deleteProperty(ipc, WRAPPED);
    },
  };
}

// Ad-context detection is deep (the whole payload is stringified), so the
// redactor must be deep too. Delegate to the shared scrubber: the previous
// local copy cloned the top level only, leaving `ctx.slotId` and friends in
// the payload that actually crosses the IPC boundary.
function scrub(payload: unknown, fields: string[]): unknown {
  if (!payload || typeof payload !== 'object') return payload;
  return scrubPayload(payload, fields);
}
