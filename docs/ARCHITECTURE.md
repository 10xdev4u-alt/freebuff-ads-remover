# Architecture

## Overview

Freebuff Ads Remover is a **pluggable Electron extension** that removes all ads from Freebuff Desktop by intercepting network requests at the session level and injecting CSS as a fallback.

## Design Principles

1. **Pluggable** — Loaded through a tiny injected loader in the app's main
   process entry. Electron provides no preload flag for packaged apps
   (`--require`, `NODE_OPTIONS` and `--app` are all ignored), so the launcher
   unpacks `resources/app.asar` to a staging dir, prepends an idempotent
   `require()` block to `electron/main.cjs`, and repacks the archive in place.
   The original archive is kept as `app.asar.orig`, so the install can be
   restored at any time by moving it back.

   The repack is mandatory on Freebuff `>= 0.0.186`: that build enables the
   Electron `OnlyLoadAppFromAsar` fuse, so leaving an unpacked `app/`
   directory makes Electron exit before `main.cjs` runs (silent failure — no
   window, no log line).
2. **Non-destructive** — App functionality is never affected. Only ad requests are blocked.
3. **Configurable** — Every ad surface can be toggled individually.
4. **Safe** — Errors are caught and logged. The app never crashes due to the extension.
5. **Performant** — < 1ms overhead per request. < 10MB memory footprint.

## Components

```
┌─────────────────────────────────────────────────────┐
│                  Freebuff Desktop                   │
│                                                     │
│  ┌─────────────┐    ┌──────────────────────────┐   │
│  │  Renderer   │───▶│  Orchestrator (Bun)       │   │
│  │  (React)    │    │  127.0.0.1:5174          │   │
│  └─────────────┘    └──────────────────────────┘   │
│         │                       │                   │
│         │              ┌────────▼────────┐          │
│         │              │  Ad API         │          │
│         │              │  /api/ad/*      │          │
│         │              └────────┬────────┘          │
│         │                       │                   │
│  ┌──────▼───────────────────────▼──────────────┐   │
│  │           Electron Session                  │   │
│  │  ┌─────────────────────────────────────┐    │   │
│  │  │  Ad Interceptor (webRequest)        │    │   │
│  │  │  Blocks: /api/ad/*, /api/ads/*      │    │   │
│  │  │  Blocks: /api/v1/ads/agentic/offer │    │   │
│  │  └─────────────────────────────────────┘    │   │
│  │  ┌─────────────────────────────────────┐    │   │
│  │  │  CSS Injector (fallback)            │    │   │
│  │  │  Hides: all ad containers           │    │   │
│  │  └─────────────────────────────────────┘    │   │
│  │  ┌─────────────────────────────────────┐    │   │
│  │  │  Shield Dashboard (page script)     │    │   │
│  │  │  StatsStore → 1s push → badge/panel │    │   │
│  │  └─────────────────────────────────────┘    │   │
│  └─────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────┘
```

### Updater survival

Freebuff's in-app updater restarts the app from a temp download, bypassing
the launcher (and the patch). The launcher self-heals on the next start:

```
1. Scan /tmp/.mount_* FUSE payloads behind running processes
2. Read each payload's name+version (scripts/payload-version.mjs)
3. If a Freebuff payload is newer than the extract → copy it over,
   stamp .adopted-version, drop .appimage-sha
4. While the AppImage on disk is older than the adopted stamp, launch
   from the adopted payload (re-patched); a newer AppImage file
   re-arms the normal extract flow
```

## Data Flow

```
1. Launcher extracts the AppImage and patches resources/app.asar: unpacks it
   to a staging dir, prepends the loader to electron/main.cjs, repacks the
   archive, and keeps the untouched original as app.asar.orig
2. Electron boots resources/app/ and the loader requires the extension
3. Extension reads config from ~/.config/freebuff-ads-remover/config.json
4. Extension hooks Electron session.webRequest.onBeforeRequest — the default
   session for the locally served UI, plus every other session discovered from
   a webContents (0.0.196 opens threads in a hosted workspace running in its
   own `persist:freebuff-hosted-v1-*` partition)
5. For each request, extension checks URL against ad patterns
6. If ad request → cancel request (return empty)
7. If non-ad request → allow (pass through)
8. CSS fallback (webContents.insertCSS) hides any ad containers
   that render before the network block. It is injected into both app
   surfaces: the local orchestrator origin and the hosted `freebuff.com`
   workspace. Previewed third-party sites are never touched.
```

## Extension API

```typescript
// Activate the extension
activate(session?: Electron.Session): boolean

// Deactivate and clean up
deactivate(): void

// Get blocking statistics
getStats(): { requestCount: number; blockCount: number; patterns: number } | null
```

## Configuration

```json
{
  "enabled": true,
  "blockTracking": true,
  "cssFallback": true,
  "surfaces": {
    "sponsorBreak": true,
    "billboard": true,
    "intermission": true,
    "spotlight": true,
    "showcase": true,
    "sponsoredTask": true,
    "sponsoredRun": true,
    "partner": true,
    "invitation": true,
    "sponsoredCard": true
  },
  "logLevel": "info",
  "logToFile": true
}
```

## Limitations

- **Orchestrator-side fetches.** The extension hooks Electron's `session.webRequest`, so only renderer and hosted-page traffic is covered. The Bun orchestrator process can call ad endpoints directly; those are not interceptable and rely on the CSS fallback plus the hosted page's own ad container classes.
- **Session-scoped stats.** The shield's counters reset on every launch; there is no persistent lifetime store by design.
- **Hosted workspace coverage.** 0.0.196+ opens threads on `https://freebuff.com` in a `persist:freebuff-hosted-v1-*` partition; the extension hooks that session via its `webContents`. Previewed third-party sites are never touched.

## Module map

The entry point is `src/bootstrap.ts` (`package.json` `main` resolves to
`dist/bootstrap.js`). Every `src/*.ts` file appears below, and
`scripts/docs-check.mjs` fails when one is missing or a listed file no longer
exists.

### Entry, runtime and Electron integration

| Module | Role |
| --- | --- |
| `src/bootstrap.ts` | `activate` / `deactivate` / `getStats` / `getShieldSnapshot`; wires every subsystem into the running app. |
| `src/electron-bridge.ts` | Structural types for the Electron session and `webRequest` surface; no runtime import. |
| `src/electron-hook.ts` | Owns the session hook and re-arms it when config changes. |
| `src/partition-scanner.ts` | Discovers Electron session partitions from live webContents. |
| `src/web-contents-css.ts` | Injects the hide-all-ad CSS into the app and hosted surfaces. |
| `src/web-contents-script.ts` | Executes the page script with retry/backoff and target tracking. |
| `src/crash-guard.ts` | Sentinel-based crash-loop protection for the launcher. |

### Network interception and classification

| Module | Role |
| --- | --- |
| `src/interceptor.ts` | The `session.webRequest` engine that decides block or allow per request. |
| `src/ad-heuristics.ts` | Shared ad-route heuristics (`isAdRoute`, `isControlRoute`, `normalizeRoute`). |
| `src/candidates.ts` | Multi-signal classifier for ad-shaped upstream routes. |
| `src/surface.ts` | Reduces a URL to the part classification may look at (the pathname). |
| `src/url-match.ts` | Canonicalizes routes and matches them against registered patterns. |
| `src/protected-routes.ts` | Refuses to block a known first-party route. |
| `src/redirect-chain.ts` | Tracks redirect chains so only ad hops are cancelled. |
| `src/wall-detector.ts` | Detects the anti-ad-block wall Freebuff serves. |

### Rules, evidence and replay

| Module | Role |
| --- | --- |
| `src/generated-rules.ts` | Loads the generated rule artifact. |
| `src/rule-registry.ts` | Rule sets, deltas and content hashing. |
| `src/rule-synthesis.ts` | Mints a rule from an audit gap, aware of the decoded pathname. |
| `src/corpus.ts` | Loads and verifies the golden corpus. |
| `src/delta-gate.ts` | Evidence thresholds a promoted delta must clear. |
| `src/gate.ts` | Replay gate that admits evidence-driven blocking. |
| `src/replay.ts` | Offline replay engine for Shadow Replay. |
| `src/shadow-capture.ts` | Passive, privacy-scrubbed capture that feeds replay. |
| `src/discovery.ts` | Proposes new ad-endpoint candidates from a capture. |

### Runtime verification and observability

| Module | Role |
| --- | --- |
| `src/runtime-verifier.ts` | Boots a real app and probes the ad routes. |
| `src/verify-service.ts` | Loopback HTTP service exposing the runtime verifier. |
| `src/trust-report.ts` | Builds the trust report from verification evidence. |
| `src/shield-state.ts` | Persisted shield and promotion state. |
| `src/performance.ts` | Per-request performance counters. |

### DOM and CSS

| Module | Role |
| --- | --- |
| `src/css-injector.ts` | CSS fallback injection engine, scoped per enabled surface. |
| `src/dom-remover.ts` | Shadow-piercing DOM removal with a MutationObserver sweep. |
| `src/dom-probe.ts` | Builds the in-page probe script used by audits. |

### Dashboard and stats

| Module | Role |
| --- | --- |
| `src/dashboard.ts` | Injects the page client and pushes snapshots once per second. |
| `src/dashboard-client.ts` | Page-side panel; a classic script with type-only imports. |
| `src/stats-store.ts` | Session counters, per-minute buckets and snapshots. |
| `src/block-log.ts` | Bounded block log plus JSON and CSV export. |
| `src/update-checker.ts` | GitHub release update check. |

### Feedback and telemetry

| Module | Role |
| --- | --- |
| `src/miss-log.ts` | Local record of routes that slipped past the shield. |
| `src/miss-report.ts` | Submits scrubbed miss records. |
| `src/outcome-log.ts` | Local record of promotion outcomes. |
| `src/outcome-report.ts` | Submits scrubbed outcome records. |
| `src/install-id.ts` | Stable hashed install id used by reports. |

### Feed and autopilot

| Module | Role |
| --- | --- |
| `src/feed.ts` | Signed remote block-list feed: parsing and merging. |
| `src/autopilot.ts` | Autonomous heal and promote loop. |
| `src/promotion.ts` | Promotion engine and rollback policy. |

### Configuration, CLI and shared types

| Module | Role |
| --- | --- |
| `src/config.ts` | Config schema, presets, profile paths and hot reload. |
| `src/cli.ts` | The `farbuff` CLI. |
| `src/logger.ts` | Structured logger. |
| `src/types.ts` | Constants, surfaces, stages and shared types. |

### Supporting trees

```
config/
├── default.json            # Default user config
├── endpoint-baseline.json  # Payload-drift baseline
└── generated-rules.json    # Generated rule artifact
scripts/                    # Launcher, audits, e2e, release gates
docs/                       # This file and the user guides
```
