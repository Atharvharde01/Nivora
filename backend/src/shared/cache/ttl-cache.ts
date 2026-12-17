/**
 * NIVORA Backend — Short-Lived Bounded In-Memory TTL Cache
 *
 * Strictly reserved for shared, non-user-specific, read-only market data snapshots
 * (synthetic market indices, public quote snapshots, and historical candle responses).
 *
 * SECURITY RULE: NEVER cache user-specific data (portfolio, positions, holdings,
 * orders, trades, practice accounts, watchlists, or user profiles) in a shared cache.
 */

interface CacheEntry<T> {
  value: T;
  expiresAtMs: number;
}

export class ShortLivedTtlCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;

  constructor(options: { defaultTtlMs: number; maxEntries?: number }) {
    this.defaultTtlMs = Math.max(0, options.defaultTtlMs);
    this.maxEntries = Math.max(1, options.maxEntries ?? 250);
  }

  public get(key: string, nowMs: number = Date.now()): T | undefined {
    if (this.defaultTtlMs <= 0) {
      return undefined;
    }
    const entry = this.store.get(key);
    if (!entry) {
      return undefined;
    }
    if (nowMs >= entry.expiresAtMs) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh recency for simple LRU eviction
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  /**
   * Actively removes expired entries so stale items do not occupy capacity or displace fresh keys.
   */
  public pruneExpired(nowMs: number = Date.now()): number {
    let removed = 0;
    for (const [key, entry] of this.store.entries()) {
      if (nowMs >= entry.expiresAtMs) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public set(
    key: string,
    value: T,
    ttlMs: number = this.defaultTtlMs,
    nowMs: number = Date.now()
  ): void {
    const effectiveTtl = Math.max(0, ttlMs);
    if (effectiveTtl <= 0) {
      return;
    }
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      this.pruneExpired(nowMs);
      if (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey !== undefined) {
          this.store.delete(oldestKey);
        }
      }
    }
    this.store.set(key, {
      value,
      expiresAtMs: nowMs + effectiveTtl,
    });
  }

  public clear(): void {
    this.store.clear();
  }

  public get size(): number {
    return this.store.size;
  }
}
