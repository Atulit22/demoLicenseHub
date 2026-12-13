// A small in-process cache with a time-to-live and a size cap. No framework imports, so it is unit-tested (ttlCache.test.ts).
//
// Why it exists: the proxy asks the database whether a product slug exists on EVERY product-page request (two indexed queries). On a serverless host
// every instance has its own small connection pool, so those per-request queries are what spends the database's connection budget first. A short
// per-instance cache keeps a popular page from costing a query per visit while a hidden or removed product still disappears within the TTL.
// Entries are never shared between instances and never outlive the process.

export class TtlCache<V> {
  private readonly entries = new Map<string, { value: V; expires: number }>();

  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(ttlMs: number, maxEntries: number, now: () => number = Date.now) {
    if (!(ttlMs > 0) || !(maxEntries >= 1)) throw new Error("TtlCache needs a positive ttl and size");
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.now = now;
  }

  get(key: string): V | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (hit.expires <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key: string, value: V): void {
    this.entries.delete(key); // re-insert so the oldest insertion is the first key
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { value, expires: this.now() + this.ttlMs });
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}
