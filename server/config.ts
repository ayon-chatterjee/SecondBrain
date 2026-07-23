import fs from "node:fs";
import crypto from "node:crypto";
import type {
  Settings,
  SafeSettings,
  ProviderId,
  ProviderConfig,
} from "../shared/types.ts";
import { CONFIG_PATH, DEFAULT_VAULT_DIR } from "./paths.ts";

// Sane default model IDs (verified live during the V5 build, July 2026):
//   Gemini    gemini-3.5-flash            + gemini-embedding-001
//   OpenAI    gpt-4o-mini                 + text-embedding-3-small
//   Groq      llama-3.3-70b-versatile     (+ whisper-large-v3 for audio)
//   Cerebras  gpt-oss-120b                (best for long-context summaries)
//   OpenRouter meta-llama/llama-3.3-70b-instruct:free (current free model)
function defaultProviders(): Record<ProviderId, ProviderConfig> {
  return {
    gemini: {
      apiKey: "",
      chatModel: "gemini-3.5-flash",
      embeddingModel: "gemini-embedding-001",
      enabled: true,
    },
    openai: {
      apiKey: "",
      chatModel: "gpt-4o-mini",
      embeddingModel: "text-embedding-3-small",
      enabled: false,
    },
    groq: {
      apiKey: "",
      chatModel: "llama-3.3-70b-versatile",
      enabled: false,
    },
    cerebras: {
      apiKey: "",
      chatModel: "gpt-oss-120b",
      enabled: false,
    },
    openrouter: {
      apiKey: "",
      chatModel: "meta-llama/llama-3.3-70b-instruct:free",
      enabled: false,
    },
  };
}

const DEFAULTS: Settings = {
  provider: "gemini",
  displayName: "",
  gemini: {
    apiKey: "",
    chatModel: "gemini-3.5-flash",
    embeddingModel: "gemini-embedding-001",
  },
  openai: {
    apiKey: "",
    chatModel: "gpt-4o-mini",
    embeddingModel: "text-embedding-3-small",
  },
  providers: defaultProviders(),
  routing: {},
  autoRoute: true,
  similarityThreshold: 0.75,
  vaultPath: "",
  notebooklm: { maxSources: 50, maxWordsPerSource: 500000 },
  includeTemplatesInResults: false,
  phoneAccess: false,
  captureToken: "",
};

/** A URL-safe pairing token for the browser extension (generated on first run). */
function newCaptureToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

function deepMerge<T>(base: T, override: Partial<T>): T {
  const out: any = Array.isArray(base) ? [...(base as any)] : { ...base };
  for (const key of Object.keys(override || {})) {
    const ov = (override as any)[key];
    const bv = (base as any)[key];
    if (ov && typeof ov === "object" && !Array.isArray(ov) && bv && typeof bv === "object") {
      out[key] = deepMerge(bv, ov);
    } else if (ov !== undefined) {
      out[key] = ov;
    }
  }
  return out;
}

/**
 * Bring a loaded config up to the current shape WITHOUT losing the user's real,
 * working keys. Old configs only had `provider` + `gemini` + `openai` at the top
 * level (that's where the user's live Gemini key lives). We copy those into the
 * new `providers` block, and keep the two blocks in sync going forward.
 */
function migrate(cfg: Settings): Settings {
  const c = cfg as any;
  if (!c.providers) c.providers = defaultProviders();
  if (!c.routing) c.routing = {};
  if (typeof c.autoRoute !== "boolean") c.autoRoute = true;
  // V6: pairing token for the browser extension — generate once, then persist.
  if (typeof c.captureToken !== "string" || !c.captureToken.trim()) {
    c.captureToken = newCaptureToken();
  }

  // Fill any missing provider entry from defaults (forward-compat if a new
  // provider is added later).
  const defs = defaultProviders();
  for (const id of Object.keys(defs) as ProviderId[]) {
    if (!c.providers[id]) c.providers[id] = { ...defs[id] };
  }

  // --- Back-compat bridge: legacy top-level gemini/openai → providers block ---
  // The legacy blocks are authoritative for the KEY when the new block has none,
  // so an existing config.json (Gemini key at top level) keeps AI working with
  // zero user action. If a provider had no explicit enabled flag but has a key,
  // treat it as enabled so failover has something to fall through to.
  const bridge = (id: "gemini" | "openai", legacy: any) => {
    if (!legacy) return;
    const p = c.providers[id] as ProviderConfig;
    if (!p.apiKey?.trim() && legacy.apiKey?.trim()) p.apiKey = legacy.apiKey;
    if (legacy.chatModel) p.chatModel = p.chatModel || legacy.chatModel;
    if (legacy.embeddingModel) p.embeddingModel = p.embeddingModel || legacy.embeddingModel;
  };
  bridge("gemini", c.gemini);
  bridge("openai", c.openai);

  // A provider that has a key should be enabled by default (first migration),
  // so the user's existing Gemini key is immediately live. We only auto-enable
  // gemini/openai here (the OpenAI-compat ones are opt-in per the spec).
  if (c.providers.gemini.apiKey?.trim() && c._migratedProviders !== true) {
    c.providers.gemini.enabled = true;
  }
  if (c.providers.openai.apiKey?.trim() && c._migratedProviders !== true) {
    c.providers.openai.enabled = true;
  }
  c._migratedProviders = true;

  // Keep the legacy blocks mirrored from the new block so a downgraded build or
  // manual edit still finds the keys where it expects them.
  syncLegacyBlocks(c);
  delete c._migratedProviders; // internal-only flag; don't persist it
  return c as Settings;
}

/** Mirror the (authoritative) providers block back into the legacy top-level
 *  gemini/openai fields so old code paths + downgrades keep working. */
function syncLegacyBlocks(c: any): void {
  const g = c.providers.gemini as ProviderConfig;
  const o = c.providers.openai as ProviderConfig;
  c.gemini = {
    apiKey: g.apiKey || "",
    chatModel: g.chatModel,
    embeddingModel: g.embeddingModel || "gemini-embedding-001",
  };
  c.openai = {
    apiKey: o.apiKey || "",
    chatModel: o.chatModel,
    embeddingModel: o.embeddingModel || "text-embedding-3-small",
  };
}

export function loadConfig(): Settings {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw);
    const merged = deepMerge(DEFAULTS, parsed);
    const cfg = migrate(merged);
    // Persist a freshly-generated capture token so it's stable across restarts.
    if ((parsed as any).captureToken !== cfg.captureToken) saveConfig(cfg);
    return cfg;
  } catch {
    // First run or corrupt config: write fresh defaults.
    const fresh = migrate({ ...DEFAULTS });
    saveConfig(fresh);
    return fresh;
  }
}

export function saveConfig(cfg: Settings): void {
  // Always keep the legacy mirror current on save so round-trips are safe.
  syncLegacyBlocks(cfg as any);
  const c = cfg as any;
  delete c._migratedProviders;
  fs.mkdirSync(CONFIG_PATH.replace(/\/[^/]+$/, ""), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n", "utf8");
}

/** The vault directory currently in use (config override or default). */
export function vaultDir(cfg = loadConfig()): string {
  const p = (cfg.vaultPath || "").trim();
  return p ? p : DEFAULT_VAULT_DIR;
}

/** Provider ids that are enabled AND have a key — i.e. usable right now. */
export function usableProviders(cfg = loadConfig()): ProviderId[] {
  return (Object.keys(cfg.providers) as ProviderId[]).filter(
    (id) => cfg.providers[id].enabled && cfg.providers[id].apiKey.trim()
  );
}

/** Which provider is active AND has a key — i.e. can AI features actually run?
 *  Kept for back-compat (test-connection uses the legacy `provider`). */
export function activeProviderKey(cfg = loadConfig()): string {
  return cfg.provider === "openai" ? cfg.openai.apiKey : cfg.gemini.apiKey;
}

/** AI is on if ANY provider is enabled with a key (multi-provider), OR — as a
 *  safety net for legacy configs — the active legacy provider has a key. */
export function aiEnabled(cfg = loadConfig()): boolean {
  if (usableProviders(cfg).length > 0) return true;
  return Boolean((activeProviderKey(cfg) || "").trim());
}

function safeProvider(p: ProviderConfig) {
  return {
    hasKey: Boolean(p.apiKey.trim()),
    chatModel: p.chatModel,
    embeddingModel: p.embeddingModel,
    enabled: p.enabled,
  };
}

/** Config with keys masked, for sending to the browser. */
export function toSafeSettings(cfg: Settings): SafeSettings {
  const providers = {} as SafeSettings["providers"];
  for (const id of Object.keys(cfg.providers) as ProviderId[]) {
    providers[id] = safeProvider(cfg.providers[id]);
  }
  return {
    provider: cfg.provider,
    displayName: cfg.displayName,
    similarityThreshold: cfg.similarityThreshold,
    vaultPath: cfg.vaultPath,
    notebooklm: cfg.notebooklm,
    includeTemplatesInResults: cfg.includeTemplatesInResults,
    phoneAccess: cfg.phoneAccess,
    captureToken: cfg.captureToken,
    routing: cfg.routing,
    autoRoute: cfg.autoRoute,
    providers,
    gemini: {
      hasKey: Boolean(cfg.gemini.apiKey.trim()),
      chatModel: cfg.gemini.chatModel,
      embeddingModel: cfg.gemini.embeddingModel,
    },
    openai: {
      hasKey: Boolean(cfg.openai.apiKey.trim()),
      chatModel: cfg.openai.chatModel,
      embeddingModel: cfg.openai.embeddingModel,
    },
    aiEnabled: aiEnabled(cfg),
  };
}
