import type { AdStage, AdSurface, BlockEvent, StatsSnapshot } from './types.js';
import { AD_STAGES, AD_SURFACES } from './types.js';

const MAX_RECENT = 20;
const MINUTE_WINDOW = 30;

function zeroRecord<T extends string>(keys: readonly T[]): Record<T, number> {
  const record = {} as Record<T, number>;
  for (const key of keys) {
    record[key] = 0;
  }
  return record;
}

/**
 * In-memory session statistics for blocked ad requests. Pure and
 * clock-injected so the dashboard pipeline is testable without timers.
 */
export class StatsStore {
  private readonly now: () => number;
  private startedAt: number;
  private lastAt: number;
  private total: number;
  private byStage: Record<AdStage, number>;
  private bySurface: Record<AdSurface, number>;
  private byEndpoint: Record<string, number>;
  private recent: BlockEvent[];
  private perMinute: { minute: number; count: number }[];
  private perSurfaceMinute: Record<AdSurface, { minute: number; count: number }[]>;

  constructor(now: () => number = Date.now) {
    this.now = now;
    this.startedAt = now();
    this.lastAt = this.startedAt;
    this.total = 0;
    this.byStage = zeroRecord(AD_STAGES);
    this.bySurface = zeroRecord(AD_SURFACES);
    this.byEndpoint = {};
    this.recent = [];
    this.perMinute = [];
    this.perSurfaceMinute = {} as Record<AdSurface, { minute: number; count: number }[]>;
    for (const s of AD_SURFACES) this.perSurfaceMinute[s] = [];
  }

  record(entry: { stage: AdStage; surface: AdSurface; endpoint: string }): BlockEvent {
    // Keep a logical high-water mark: a backwards wall-clock step must not
    // re-open an already published minute or break newest-first ordering.
    const at = Math.max(this.now(), this.lastAt);
    this.lastAt = at;
    const event: BlockEvent = { ...entry, at };
    this.total += 1;
    this.byStage[event.stage] += 1;
    this.bySurface[event.surface] += 1;
    this.byEndpoint[event.endpoint] = (this.byEndpoint[event.endpoint] ?? 0) + 1;

    this.recent.unshift(event);
    if (this.recent.length > MAX_RECENT) {
      this.recent.length = MAX_RECENT;
    }

    this.bucketMinute(Math.floor(event.at / 60_000));
    this.bucketSurface(event.surface, Math.floor(event.at / 60_000));
    return event;
  }

  snapshot(): StatsSnapshot {
    const at = Math.max(this.now(), this.lastAt);
    // Buckets are pruned on record, so an idle surface (or an idle store)
    // keeps stale minutes. Apply the rolling window to what we publish too,
    // matching the ledger's clock-anchored axis.
    const cutoff = Math.floor(at / 60_000) - (MINUTE_WINDOW - 1);
    return {
      total: this.total,
      at,
      startedAt: this.startedAt,
      byStage: { ...this.byStage },
      bySurface: { ...this.bySurface },
      byEndpoint: { ...this.byEndpoint },
      recent: this.recent.map((event) => ({ ...event })),
      perMinute: this.perMinute.filter((bucket) => bucket.minute >= cutoff).map((bucket) => ({ ...bucket })),
      perSurfaceMinute: Object.fromEntries(
        Object.entries(this.perSurfaceMinute).map(([k, v]) => [k, v.filter((b) => b.minute >= cutoff).map((b) => ({ ...b }))]),
      ) as Record<AdSurface, { minute: number; count: number }[]>,
    };
  }

  reset(): void {
    this.startedAt = this.now();
    this.lastAt = this.startedAt;
    this.total = 0;
    this.byStage = zeroRecord(AD_STAGES);
    this.bySurface = zeroRecord(AD_SURFACES);
    this.byEndpoint = {};
    this.recent = [];
    this.perMinute = [];
    this.perSurfaceMinute = {} as Record<AdSurface, { minute: number; count: number }[]>;
    for (const s of AD_SURFACES) this.perSurfaceMinute[s] = [];
  }

  private bucketMinute(minute: number): void {
    const last = this.perMinute[this.perMinute.length - 1];
    if (last && last.minute === minute) {
      last.count += 1;
    } else {
      this.perMinute.push({ minute, count: 1 });
    }
    const cutoff = minute - (MINUTE_WINDOW - 1);
    while (this.perMinute.length > 0 && (this.perMinute[0]?.minute ?? 0) < cutoff) {
      this.perMinute.shift();
    }
  }

  private bucketSurface(surface: AdSurface, minute: number): void {
    const arr = this.perSurfaceMinute[surface];
    const last = arr[arr.length - 1];
    if (last && last.minute === minute) last.count += 1;
    else arr.push({ minute, count: 1 });
    const cutoff = minute - (MINUTE_WINDOW - 1);
    while (arr.length > 0 && (arr[0]?.minute ?? 0) < cutoff) arr.shift();
  }
}
