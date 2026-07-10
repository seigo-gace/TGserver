// LRU / BloomFilter / AsyncBatcher（全Module共通の土台）

export class LRU<K, V> {
  private map = new Map<K, V>();
  constructor(private capacity: number) {}

  get(key: K): V | undefined {
    if (!this.map.has(key)) return undefined;
    const val = this.map.get(key)!;
    this.map.delete(key);     // 末尾に再挿入＝最近使用
    this.map.set(key, val);
    return val;
  }
  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    else if (this.map.size >= this.capacity) {
      this.map.delete(this.map.keys().next().value as K); // 先頭=最古を退避
    }
    this.map.set(key, value);
  }
  has(key: K): boolean { return this.map.has(key); }
  delete(key: K): boolean { return this.map.delete(key); }
  get size(): number { return this.map.size; }
  keys(): IterableIterator<K> { return this.map.keys(); }
}

export class BloomFilter {
  private bits: Uint8Array;
  constructor(private size: number, private k: number) {
    this.bits = new Uint8Array(Math.ceil(size / 8));
  }
  private hashes(item: string): number[] {
    // FNV-1a を2本作り、ダブルハッシュでk本生成
    let h1 = 0x811c9dc5, h2 = 0x811c9dc5;
    for (let i = 0; i < item.length; i++) {
      h1 ^= item.charCodeAt(i); h1 = Math.imul(h1, 0x01000193) >>> 0;
    }
    for (let i = item.length - 1; i >= 0; i--) {
      h2 ^= item.charCodeAt(i); h2 = Math.imul(h2, 0x01000193) >>> 0;
    }
    const out: number[] = [];
    for (let i = 0; i < this.k; i++) out.push((h1 + i * h2) % this.size);
    return out;
  }
  add(item: string): void {
    for (const p of this.hashes(item)) this.bits[p >> 3] |= 1 << (p & 7);
  }
  mightContain(item: string): boolean {
    return this.hashes(item).every((p) => (this.bits[p >> 3] & (1 << (p & 7))) !== 0);
  }
}

export class AsyncBatcher<T> {
  private buf: T[] = [];
  private timer: NodeJS.Timeout | null = null;
  private waiters: Array<{
    resolve: () => void;
    reject: (error: unknown) => void;
  }> = [];
  constructor(
    private maxSize: number,
    private maxWaitMs: number,
    private flushFn: (batch: T[]) => Promise<void>,
  ) {}

  add(item: T): Promise<void> {
    this.buf.push(item);
    const p = new Promise<void>((resolve, reject) => this.waiters.push({ resolve, reject }));
    if (this.buf.length >= this.maxSize) void this.flush().catch(() => {});
    else if (!this.timer) {
      this.timer = setTimeout(() => void this.flush().catch(() => {}), this.maxWaitMs);
      this.timer.unref();
    }
    return p;
  }
  async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.buf.length === 0) return;
    const batch = this.buf; this.buf = [];
    const waiters = this.waiters; this.waiters = [];
    try {
      await this.flushFn(batch);
      waiters.forEach(({ resolve }) => resolve());
    } catch (error) {
      waiters.forEach(({ reject }) => reject(error));
      throw error;
    }
  }
}
