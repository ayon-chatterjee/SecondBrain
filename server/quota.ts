// QuotaGuard — a shared, gentle, quota-aware task runner for AI passes.
//
// The user's free Gemini tier can hit 429 RESOURCE_EXHAUSTED. Any background AI
// work (entity extraction today; more later) must:
//   1. run sequentially, throttled to a safe rate (~6 calls/min),
//   2. pause the WHOLE queue for a cooldown (15 min) the moment a 429 appears,
//   3. resume automatically when the cooldown lifts — no manual step,
//   4. never block request handling (it runs off to the side),
//   5. expose a status flag so the UI can say "paused, will resume".
//
// It is deliberately tiny and dependency-free. One guard instance per concern.

/** Detect a rate-limit / quota-exhaustion error from a provider. Extended in V5
 *  to also catch token-budget / context-length walls (413, context_length_
 *  exceeded, insufficient_quota, token limits) so the router fails a provider
 *  over to the next one instead of surfacing the raw error. */
export function isQuotaError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /\b429\b|\b413\b|resource_exhausted|insufficient_quota|quota|rate.?limit|too many requests|context.?length|context_length_exceeded|maximum context|token.?limit|payload too large|request too large/i.test(
    msg
  );
}

/** Detect a transient overload worth a short retry (not a quota wall). */
function isTransient(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /\b(500|503)\b|overload|unavailable|deadline|temporar/i.test(msg);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface QuotaGuardOptions {
  /** Minimum spacing between calls, ms. Default 10s → ~6/min. */
  minIntervalMs?: number;
  /** How long to pause the queue after a 429, ms. Default 15 min. */
  pauseMs?: number;
  /** Short retries for transient (non-quota) blips before giving up. */
  transientRetries?: number;
}

/**
 * A single-lane, self-pacing runner. Enqueue async jobs; they run one at a
 * time with a minimum interval. A quota error pauses everything for a cooldown,
 * then the loop picks up exactly where it left off. Jobs that fail for
 * non-quota reasons are dropped (their rejection is delivered to enqueue's
 * caller) so one bad note never wedges the lane.
 */
export class QuotaGuard {
  private queue: Array<() => Promise<void>> = [];
  private draining = false;
  private lastCallAt = 0;
  private pausedUntil = 0;
  private minInterval: number;
  private pauseFor: number;
  private transientRetries: number;

  /** Bumped whenever paused-state changes, for observers. */
  public onStateChange?: () => void;

  constructor(opts: QuotaGuardOptions = {}) {
    this.minInterval = opts.minIntervalMs ?? 10_000;
    this.pauseFor = opts.pauseMs ?? 15 * 60_000;
    this.transientRetries = opts.transientRetries ?? 2;
  }

  get isPaused(): boolean {
    return Date.now() < this.pausedUntil;
  }

  /** Epoch ms the pause lifts, or null if not paused. */
  get pausedUntilMs(): number | null {
    return this.isPaused ? this.pausedUntil : null;
  }

  get isRunning(): boolean {
    return this.draining || this.queue.length > 0;
  }

  get pending(): number {
    return this.queue.length;
  }

  /** Force a pause (e.g. a 429 seen elsewhere) so the next drain waits it out. */
  pause(ms = this.pauseFor): void {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
    this.onStateChange?.();
  }

  /** Clear the whole queue without running it (e.g. before a full rebuild). */
  clear(): void {
    this.queue = [];
  }

  /**
   * Run `job` on the lane. Resolves with its value, or rejects if the job
   * throws for a non-quota reason. Quota errors are NOT surfaced as rejections —
   * the job is re-queued and retried after the cooldown, so callers awaiting it
   * simply wait longer. (Background callers usually fire-and-forget.)
   */
  enqueue<T>(job: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const run = async () => {
        await this.respectPacing();
        try {
          const value = await job();
          this.lastCallAt = Date.now();
          resolve(value);
        } catch (e) {
          this.lastCallAt = Date.now();
          if (isQuotaError(e)) {
            // Pause the lane and put this job back at the FRONT to retry first.
            this.pause();
            this.queue.unshift(run);
            return; // do not resolve/reject — it will run again post-cooldown
          }
          if (isTransient(e)) {
            // A couple of short waits for a blip, then give up on this job.
            const attempts = (run as any)._t || 0;
            if (attempts < this.transientRetries) {
              (run as any)._t = attempts + 1;
              await sleep(2000 * (attempts + 1));
              this.queue.unshift(run);
              return;
            }
          }
          reject(e);
        }
      };
      this.queue.push(run);
      void this.drain();
    });
  }

  /** Wait out any active pause + the inter-call spacing. */
  private async respectPacing(): Promise<void> {
    // Sit out a quota cooldown fully (re-checking, since it can extend).
    while (this.isPaused) {
      const wait = this.pausedUntil - Date.now();
      if (wait > 0) await sleep(Math.min(wait, 30_000));
    }
    const since = Date.now() - this.lastCallAt;
    if (since < this.minInterval) await sleep(this.minInterval - since);
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length) {
        const next = this.queue.shift()!;
        await next();
      }
    } finally {
      this.draining = false;
      this.onStateChange?.();
    }
  }
}
