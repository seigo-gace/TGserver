import { config } from "../config";

interface TgError {
  response?: {
    body?: { error_code?: number; parameters?: { retry_after?: number } };
    statusCode?: number;
  };
  code?: number | string;
}

export class TelegramRateLimiter {
  private tokens: number;
  private lastRefill = Date.now();
  private queue: Array<() => void> = [];

  constructor(
    private maxTokens = config.rate.maxTokens,    // 20
    private refillMs = config.rate.refillMs,       // 3000 → 20通/分
    private maxRetries = config.rate.maxRetries,   // 3
  ) {
    this.tokens = maxTokens;
    const timer = setInterval(() => this.refill(), this.refillMs);
    timer.unref();
  }

  private refill(): void {
    const elapsed = Date.now() - this.lastRefill;
    const add = Math.floor(elapsed / this.refillMs);
    if (add > 0) {
      this.tokens = Math.min(this.maxTokens, this.tokens + add);
      this.lastRefill = Date.now();
      while (this.tokens > 0 && this.queue.length > 0) {
        this.tokens--; this.queue.shift()!();
      }
    }
  }
  private acquire(): Promise<void> {
    if (this.tokens > 0) { this.tokens--; return Promise.resolve(); }
    return new Promise((res) => this.queue.push(res));
  }
  private sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

  // 全Telegram API呼び出しはこれを経由する（KB-0003, KB-0005）
  async wrap<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      await this.acquire();
      try {
        return await fn();
      } catch (err) {
        const e = err as TgError;
        const code = e.response?.body?.error_code ?? e.response?.statusCode ?? e.code;
        const retryAfter = e.response?.body?.parameters?.retry_after;
        if (code === 429 && retryAfter != null && attempt < this.maxRetries) {
          await this.sleep(retryAfter * 1000 + 100); // Telegram指定を最優先
          continue;
        }
        throw err; // 400等は即throw（呼び出し元のロールバックへ）
      }
    }
    throw new Error("ratelimiter: maxRetries exceeded");
  }
}
