// Multi-provider AI router with automatic, quiet failover (V5 Phase 1).
//
// One entry point — `runTask(cfg, task, fn)` — builds an ordered chain of
// enabled providers for the given task, then tries each in turn. When a
// provider hits a rate limit, quota/token/context wall, or simply can't do the
// task, the router transparently advances to the next provider and tags the
// result with the id of whichever one actually answered. The caller shows a
// subtle "via <provider>" badge; the user never has to think about it.
//
// Design notes:
//  - Ordering: manual `cfg.routing[task]` if the user set one, else the smart
//    defaults below (tuned per task from the plan's free-tier research).
//  - Cooldown: a provider that 429'd is skipped for COOLDOWN_MS so we don't
//    hammer a wall we already hit (mirrors the QuotaGuard idea, per-provider).
//  - Usage: per-provider rolling counters (calls today + last status/error),
//    exposed via `usageSnapshot()` for /api/status → Settings.
//  - Streaming (`ask`): failover only happens BEFORE the first token — once a
//    stream is flowing we can't silently swap mid-answer, so `pickForStream`
//    returns the first viable provider and the caller streams from it. If it
//    errors before yielding, the caller can retry via `pickForStream` again
//    with that provider excluded. (Documented; mid-stream failover is out of
//    scope for Phase 1.)

import type { ProviderId, RouterTask, Settings, ProviderUsage } from "../shared/types.ts";
import {
  buildProviderById,
  NoKeyError,
  RateLimitError,
  QuotaError,
  UnsupportedTaskError,
  type Provider,
} from "./providers.ts";
import { isQuotaError } from "./quota.ts";

// Smart default provider order per task (from the plan). Only providers that
// are enabled + keyed are actually tried; the rest are silently skipped.
const SMART_DEFAULTS: Record<RouterTask, ProviderId[]> = {
  summarize: ["cerebras", "gemini", "openrouter", "groq", "openai"],
  format: ["groq", "cerebras", "openrouter", "gemini", "openai"],
  "extract-entities": ["groq", "cerebras", "openrouter", "gemini", "openai"],
  "topic-extract": ["groq", "cerebras", "openrouter", "gemini", "openai"],
  // Capture structuring is a big-JSON, long-context pass → lead with Cerebras
  // (best long-context free tier), then the rest as failover.
  "capture-structure": ["cerebras", "gemini", "openrouter", "groq", "openai"],
  // Reconstructing a chat transcript from raw page text is another big-JSON,
  // long-context pass → same chain as capture-structure.
  "chat-reconstruct": ["cerebras", "gemini", "openrouter", "groq", "openai"],
  ask: ["cerebras", "gemini", "openrouter", "groq", "openai"],
  dictate: ["groq", "gemini", "openai"],
  embed: ["gemini", "openai"],
  video: ["gemini"],
  // V7 Intelligence. Reports/analysis/encyclopedia are long-context digests →
  // lead with Cerebras (best long-context free tier), then failover. Flashcards
  // are a smaller structured-JSON pass but still benefit from the same chain.
  report: ["cerebras", "gemini", "openrouter", "groq", "openai"],
  analyze: ["cerebras", "gemini", "openrouter", "groq", "openai"],
  flashcards: ["cerebras", "gemini", "openrouter", "groq", "openai"],
  encyclopedia: ["cerebras", "gemini", "openrouter", "groq", "openai"],
};

// How long to skip a provider after it rate-limits us. Short enough that a brief
// burst limit recovers within a session; long enough to stop hammering a wall.
const COOLDOWN_MS = 10 * 60_000; // 10 minutes

/** A router-injectable factory so tests can supply stub providers. Defaults to
 *  the real per-id builder. */
export type ProviderFactory = (id: ProviderId, cfg: Settings) => Provider;

interface UsageRecord {
  callsToday: number;
  day: string; // YYYY-MM-DD the counter is for (resets at local midnight)
  lastError: string | null;
  lastStatus: ProviderUsage["lastStatus"];
  cooldownUntil: number | null;
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export class ProviderRouter {
  private usage = new Map<ProviderId, UsageRecord>();

  constructor(private factory: ProviderFactory = buildProviderById) {}

  private rec(id: ProviderId): UsageRecord {
    let r = this.usage.get(id);
    if (!r) {
      r = { callsToday: 0, day: today(), lastError: null, lastStatus: "idle", cooldownUntil: null };
      this.usage.set(id, r);
    }
    // Roll the daily counter over at midnight.
    if (r.day !== today()) {
      r.callsToday = 0;
      r.day = today();
    }
    return r;
  }

  private inCooldown(id: ProviderId): boolean {
    const r = this.usage.get(id);
    return Boolean(r?.cooldownUntil && Date.now() < r.cooldownUntil);
  }

  private markSuccess(id: ProviderId) {
    const r = this.rec(id);
    r.callsToday++;
    r.lastStatus = "ok";
    r.lastError = null;
  }

  private markRateLimited(id: ProviderId, msg: string) {
    const r = this.rec(id);
    r.lastStatus = "rate-limited";
    r.lastError = msg;
    r.cooldownUntil = Date.now() + COOLDOWN_MS;
  }

  private markError(id: ProviderId, msg: string) {
    const r = this.rec(id);
    r.lastStatus = "error";
    r.lastError = msg;
  }

  /**
   * The ordered chain of usable providers for a task: enabled + keyed, in the
   * user's manual order (if set) or the smart default. Providers in cooldown
   * are moved to the BACK (still tried if everything else fails, since the
   * cooldown is heuristic). `embed`/`video` naturally exclude providers that
   * can't do them because they're not in those tasks' default order.
   */
  chainFor(cfg: Settings, task: RouterTask): ProviderId[] {
    const manual = cfg.routing?.[task];
    const order = manual && manual.length ? manual : SMART_DEFAULTS[task];
    const usable = order.filter(
      (id) => cfg.providers[id]?.enabled && cfg.providers[id]?.apiKey.trim()
    );
    // Stable partition: fresh providers first, cooled-down ones last.
    const fresh = usable.filter((id) => !this.inCooldown(id));
    const cooled = usable.filter((id) => this.inCooldown(id));
    return [...fresh, ...cooled];
  }

  /**
   * Run `fn` against the task's provider chain, failing over on rate/quota/
   * context/unsupported errors. Resolves `{ result, providerId }` tagging which
   * provider answered. Throws NoKeyError if the chain is empty (no usable
   * provider), or the LAST provider's real error if every provider failed.
   */
  async runTask<T>(
    cfg: Settings,
    task: RouterTask,
    fn: (p: Provider) => Promise<T>
  ): Promise<{ result: T; providerId: ProviderId }> {
    const chain = this.chainFor(cfg, task);
    if (!chain.length) throw new NoKeyError();

    // With autoRoute off, only try the first provider (manual, no failover).
    const toTry = cfg.autoRoute === false ? chain.slice(0, 1) : chain;

    let lastErr: unknown = new NoKeyError();
    for (const id of toTry) {
      let provider: Provider;
      try {
        provider = this.factory(id, cfg);
      } catch (e) {
        lastErr = e; // e.g. NoKeyError — shouldn't happen (chain is keyed) but be safe
        continue;
      }
      try {
        const result = await fn(provider);
        this.markSuccess(id);
        return { result, providerId: id };
      } catch (e) {
        lastErr = e;
        const msg = e instanceof Error ? e.message : String(e);
        if (e instanceof UnsupportedTaskError) {
          // Provider genuinely can't do this — skip quietly, don't cooldown.
          continue;
        }
        if (e instanceof RateLimitError || isRate(e)) {
          this.markRateLimited(id, msg);
          continue;
        }
        if (e instanceof QuotaError || isQuotaError(e)) {
          // Quota/token/context wall — fail over, and cooldown too (likely to
          // keep hitting it this session).
          this.markRateLimited(id, msg);
          continue;
        }
        // A non-failover error (bad request, network). Record it and try the
        // next provider anyway — better a working fallback than a hard failure.
        this.markError(id, msg);
        continue;
      }
    }
    throw lastErr;
  }

  /**
   * Pick the first viable provider for a streaming task (ask). Returns the
   * provider + its id, or throws NoKeyError if the chain is empty. `exclude`
   * lets a caller retry after a pre-first-token failure. Mid-stream failover is
   * intentionally NOT handled here.
   */
  pickForStream(
    cfg: Settings,
    task: RouterTask,
    exclude: ProviderId[] = []
  ): { provider: Provider; providerId: ProviderId } {
    const chain = this.chainFor(cfg, task).filter((id) => !exclude.includes(id));
    if (!chain.length) throw new NoKeyError();
    const id = chain[0];
    return { provider: this.factory(id, cfg), providerId: id };
  }

  /** Record the outcome of a streamed task so usage stays accurate. */
  noteStreamResult(id: ProviderId, ok: boolean, errMsg?: string) {
    if (ok) this.markSuccess(id);
    else if (errMsg && (isRate({ message: errMsg }) || isQuotaError({ message: errMsg } as any)))
      this.markRateLimited(id, errMsg);
    else if (errMsg) this.markError(id, errMsg);
  }

  /** Snapshot of every provider's usage, for /api/status → Settings. */
  usageSnapshot(): Record<ProviderId, ProviderUsage> {
    const ids: ProviderId[] = ["gemini", "openai", "groq", "cerebras", "openrouter"];
    const out = {} as Record<ProviderId, ProviderUsage>;
    for (const id of ids) {
      const r = this.rec(id);
      out[id] = {
        id,
        callsToday: r.callsToday,
        lastError: r.lastError,
        lastStatus: r.lastStatus,
        cooldownUntil: r.cooldownUntil && Date.now() < r.cooldownUntil ? r.cooldownUntil : null,
      };
    }
    return out;
  }
}

/** True for a pure rate-limit (429) without treating every quota wall the same,
 *  so callers can distinguish "burst limit" from "hard token wall" if needed.
 *  Here we accept anything the shared detector flags plus explicit 429s. */
function isRate(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : (e as any)?.message || String(e);
  return /\b429\b|too many requests|rate.?limit/i.test(String(msg));
}
