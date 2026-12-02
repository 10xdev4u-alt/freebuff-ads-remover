import { readFileSync, writeFileSync, existsSync, mkdirSync, watch, realpathSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { z } from 'zod';
import { DEFAULT_CONFIG } from './types.js';
import type { ExtensionConfig } from './types.js';

const configSchema = z.object({
  enabled: z.boolean().default(true),
  preset: z.enum(['strict','balanced','minimal']).nullable().default(null),
  blockTracking: z.boolean().default(true),
  blockUpdates: z.boolean().default(false),
  adHosts: z.array(z.string()).default([]),
  network: z.object({ partitionPattern: z.string().default('^freebuff-') }).default(() => ({ partitionPattern: '^freebuff-' })),
  cssFallback: z.boolean().default(true),
  cssFallbackHosted: z.boolean().default(false),
  dashboard: z.boolean().default(true),
  domRemoval: z.boolean().default(false),
  verify: z
    .object({
      enabled: z.boolean().default(false),
      port: z.number().int().min(0).max(65535).default(0),
      runOnBoot: z.boolean().default(false),
      settleMs: z.number().int().positive().default(8000),
      timeoutMs: z.number().int().positive().default(30000),
      probeRoutes: z.array(z.string()).default(['/api/ad/policy', '/api/ad/break', '/api/ad/billboard', '/api/ad/intent', '/api/telemetry/ad-density']),
      controlRoutes: z.array(z.string()).default(['/healthz', '/api/account/usage']),
      concurrency: z.number().int().min(1).max(16).default(8),
      orchestratorOrigin: z.url().default('http://127.0.0.1:5174'),
    })
    .default(() => ({
      enabled: false,
      port: 0,
      runOnBoot: false,
      settleMs: 8000,
      timeoutMs: 30000,
      probeRoutes: ['/api/ad/policy', '/api/ad/break', '/api/ad/billboard', '/api/ad/intent', '/api/telemetry/ad-density'],
      controlRoutes: ['/healthz', '/api/account/usage'],
      concurrency: 8,
      orchestratorOrigin: 'http://127.0.0.1:5174',
    })),
  shadow: z
    .object({
      enabled: z.boolean().default(false),
      dryRun: z.boolean().default(false),
      captureDir: z.string().default(''),
      maxFileBytes: z.number().int().positive().default(8388608),
      maxFiles: z.number().int().min(1).max(20).default(5),
      sampleRate: z.number().min(0).max(1).default(1.0),
      scrubQuery: z.boolean().default(true),
      captureControls: z.boolean().default(true),
      recallFloor: z.number().min(0).max(1).default(0.99),
      precisionFloor: z.number().min(0).max(1).default(1.0),
    })
    .default(() => ({
      enabled: false,
      dryRun: false,
      captureDir: '',
      maxFileBytes: 8388608,
      maxFiles: 5,
      sampleRate: 1.0,
      scrubQuery: true,
      captureControls: true,
      recallFloor: 0.99,
      precisionFloor: 1.0,
    })),
  shield: z
    .object({
      autoHeal: z.boolean().default(false),
      promoteAfter: z.number().default(5),
      rollbackOnFailure: z.boolean().default(true),
      maxPromotedRules: z.number().default(10),
    })
    .default(() => ({ autoHeal: false, promoteAfter: 5, rollbackOnFailure: true, maxPromotedRules: 10 })),
  feed: z
    .object({
      enabled: z.boolean().default(true),
      url: z.string().default('https://10xdev4u-alt.github.io/freebuff-ads-remover/feed/manifest.json'),
      publicKey: z.string().default('-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAXPPjDp264OD7EOmZY7//cV2rXyP1rNbWnJvHu2I34EI=\n-----END PUBLIC KEY-----'),
      previousPublicKey: z.string().default('-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAV9Zst2Z+TZ0UjmZgUhacxR2+gaIUyh3JozsNNNb/0CI=\n-----END PUBLIC KEY-----'),
      killSwitch: z.boolean().default(false),
      maxRules: z.number().int().positive().default(25),
    })
    .default(() => ({ enabled: true, url: 'https://10xdev4u-alt.github.io/freebuff-ads-remover/feed/manifest.json', publicKey: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAXPPjDp264OD7EOmZY7//cV2rXyP1rNbWnJvHu2I34EI=\n-----END PUBLIC KEY-----', previousPublicKey: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAV9Zst2Z+TZ0UjmZgUhacxR2+gaIUyh3JozsNNNb/0CI=\n-----END PUBLIC KEY-----', killSwitch: false, maxRules: 25 })),
  inbound: z
    .object({
      enabled: z.boolean().default(false),
      submitUrl: z.string().default(''),
      maxBatch: z.number().int().positive().default(100),
      retentionDays: z.number().int().positive().default(7),
    })
    .default(() => ({ enabled: false, submitUrl: '', maxBatch: 100, retentionDays: 7 })),
  outbound: z
    .object({
      enabled: z.boolean().default(false),
      submitUrl: z.string().default(''),
      maxBatch: z.number().int().positive().default(100),
    })
    .default(() => ({ ...DEFAULT_CONFIG.outbound })),
  ghost: z
    .object({
      enabled: z.boolean().default(false),
      preset: z.enum(['standard','aggressive','paranoid']).default('standard'),
    })
    .default(() => ({ enabled: false, preset: 'standard' as const })),
  surfaces: z
    .object({
      sponsorBreak: z.boolean().default(true),
      billboard: z.boolean().default(true),
      intermission: z.boolean().default(true),
      spotlight: z.boolean().default(true),
      showcase: z.boolean().default(true),
      sponsoredTask: z.boolean().default(true),
      sponsoredRun: z.boolean().default(true),
      partner: z.boolean().default(true),
      invitation: z.boolean().default(true),
      sponsoredCard: z.boolean().default(true),
    })
    .default(() => ({ ...DEFAULT_CONFIG.surfaces })),
  logLevel: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  logToFile: z.boolean().default(true),
});

export type Config = z.infer<typeof configSchema>;

export function getConfigDir(profileId?: string): string {
  const base = process.env.FREEBUFF_CONFIG_DIR || join(homedir(), '.config', 'freebuff-ads-remover');
  const profile = profileId || process.env.FREEBUFF_PROFILE;
  if (profile && profile !== 'default') return join(base, 'profiles', profile);
  return base;
}

export function getConfigPath(profileId?: string): string {
  return join(getConfigDir(profileId), 'config.json');
}

export type Preset = 'strict' | 'balanced' | 'minimal';

export const PRESETS: Record<Preset, Partial<ExtensionConfig>> = {
  strict: {
    blockTracking: true,
    cssFallback: true,
    cssFallbackHosted: false,
    domRemoval: true,
    surfaces: {
      sponsorBreak: true, billboard: true, intermission: true, spotlight: true,
      showcase: true, sponsoredTask: true, sponsoredRun: true, partner: true, invitation: true, sponsoredCard: true,
    },
  },
  balanced: {},
  minimal: {
    blockTracking: false,
    cssFallback: false,
    cssFallbackHosted: false,
    domRemoval: false,
    surfaces: {
      sponsorBreak: true, billboard: true, intermission: false, spotlight: false,
      showcase: false, sponsoredTask: false, sponsoredRun: false, partner: false, invitation: false, sponsoredCard: false,
    },
  },
};

export function resolveConfigValues(raw: Partial<Config>): Config {
  const merged: Config = {
    ...DEFAULT_CONFIG,
    ...raw,
    surfaces: { ...DEFAULT_CONFIG.surfaces, ...raw.surfaces },
  };
  if (merged.preset !== null) {
    const preset = PRESETS[merged.preset];
    // Precedence is DEFAULT < preset < explicit user config. Re-applying the
    // parsed values here prevents the preset from clobbering user overrides.
    Object.assign(merged, preset, raw);
    if (preset.surfaces) {
      merged.surfaces = { ...preset.surfaces, ...raw.surfaces };
    }
  }
  return configSchema.parse(merged);
}

export function loadConfig(profileId?: string): Config {
  const configPath = getConfigPath(profileId);

  if (!existsSync(configPath)) {
    // Persist only the preset latch. Writing the fully resolved config stores
    // every DEFAULT_CONFIG value as if the user chose it, and
    // resolveConfigValues cannot tell those apart from real overrides — so a
    // preset added to this file later is silently ignored.
    try {
      mkdirSync(getConfigDir(profileId), { recursive: true });
      writeFileSync(configPath, JSON.stringify({ preset: null }, null, 2), 'utf-8');
    } catch {
      // Fail open: a read-only, full, or otherwise unwritable config dir must
      // not take activation down. This run uses schema defaults; the next load
      // retries the write.
    }
    return { ...DEFAULT_CONFIG };
  }

  try {
    return resolveConfigValues(JSON.parse(readFileSync(configPath, 'utf-8')) as Partial<Config>);
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(config: Config, profileId?: string): void {
  const configDir = getConfigDir(profileId);
  if (!existsSync(configDir)) {
    mkdirSync(configDir, { recursive: true });
  }
  writeFileSync(getConfigPath(profileId), JSON.stringify(config, null, 2), 'utf-8');
}

export function watchConfig(onChange: (config: Config) => void, profileId?: string): () => void {
  const configDir = getConfigDir(profileId);
  const configPath = getConfigPath(profileId);
  const watchers: Array<ReturnType<typeof watch>> = [];
  let realName = 'config.json';
  try {
    if (!existsSync(configDir)) {
      mkdirSync(configDir, { recursive: true });
    }
    // Inotify reports edits through the path that was written, so a config.json
    // symlink (e.g. managed by a dotfiles repo) is invisible to a watch on
    // configDir. Watch the link target's real directory as well.
    const watchDirs = new Set([configDir]);
    try {
      const real = realpathSync(configPath);
      watchDirs.add(dirname(real));
      realName = basename(real);
    } catch {
      // Missing config: loadConfig materializes it under configDir.
    }
    for (const dir of watchDirs) {
      watchers.push(
        watch(dir, (_eventType, filename) => {
          // Editors and atomic savers replace config.json via rename, which fs.watch
          // reports as 'rename'. Only the delete-away case must be ignored: loadConfig
          // materializes a default config when the file is missing.
          if ((filename === 'config.json' || filename === realName) && existsSync(configPath)) {
            onChange(loadConfig(profileId));
          }
        }),
      );
    }
  } catch {
    // Fail open: a read-only/full config dir or an exhausted inotify watch
    // limit must not abort activation. The extension runs with the config it
    // loaded at startup; live reload is unavailable for this session.
    for (const w of watchers) w.close();
    return () => {};
  }

  return () => {
    for (const w of watchers) w.close();
  };
}
