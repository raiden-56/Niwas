import { Injectable } from '@nestjs/common';
import { AppError } from './errors.js';

/**
 * Fixed-window counters held in memory. Enough for one process; with several API processes the
 * counters belong in Redis (see README, "Not built yet").
 */
@Injectable()
export class RateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();
  private lastSweep = Date.now();

  /** Counts one hit against `key`; throws 429 once `limit` hits were seen within `windowMs`. */
  hit(key: string, limit: number, windowMs: number, message?: string): void {
    const now = Date.now();
    if (now - this.lastSweep > 60_000) this.sweep(now);
    const current = this.windows.get(key);
    if (!current || current.resetAt <= now) {
      this.windows.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }
    if (current.count >= limit) throw AppError.rateLimited(message);
    current.count += 1;
  }

  private sweep(now: number): void {
    for (const [key, value] of this.windows) if (value.resetAt <= now) this.windows.delete(key);
    this.lastSweep = now;
  }
}
