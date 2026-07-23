import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { SafeSettings, ProviderId, RouterTask } from "../../shared/types";
import { Button, Card, Spinner, useToast } from "../components/ui";
import { SparkIcon, CheckIcon, SettingsIcon, PlayIcon, PhoneIcon, GlobeIcon, LinkIcon } from "../components/Icons";
import {
  PROVIDERS,
  providerLabel,
  TASK_LABELS,
  ROUTABLE_TASKS,
  SMART_DEFAULTS,
  type ProviderMeta,
} from "../lib/providers";

export default function SettingsPage() {
  const toast = useToast();
  const [s, setS] = useState<SafeSettings | null>(null);
  const [reindexing, setReindexing] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [status, setStatus] = useState<any>(null);
  const [saving, setSaving] = useState(false);

  const load = () => api.settings().then(setS).catch(() => {});
  const loadStatus = () => api.status().then(setStatus).catch(() => {});
  useEffect(() => {
    load();
    loadStatus();
  }, []);

  // While the knowledge index is building (or paused for quota), poll status so
  // the progress line stays live and the pause auto-resume is visible.
  useEffect(() => {
    const ent = status?.entities;
    const active = ent && (ent.running || ent.pausedForQuota || ent.indexed < ent.total);
    if (!active) return;
    const t = setInterval(loadStatus, 4000);
    return () => clearInterval(t);
  }, [status]);

  if (!s) {
    return (
      <div className="max-w-2xl mx-auto px-8 py-16 flex items-center gap-3 text-ink-soft">
        <Spinner /> Loading settings…
      </div>
    );
  }

  const patch = async (body: any, msg?: string) => {
    setSaving(true);
    try {
      const next = await api.saveSettings(body);
      setS(next);
      if (msg) toast.push(msg, "ok");
    } catch {
      toast.push("Couldn't save that.", "err");
    } finally {
      setSaving(false);
    }
  };

  // Patch a single provider's block (key / model / enabled).
  const patchProvider = async (id: ProviderId, changes: any, msg?: string) => {
    await patch({ providers: { [id]: changes } }, msg);
  };

  const reindex = async () => {
    setReindexing(true);
    try {
      const r = await api.reindex();
      if (r.ok) toast.push(`Indexed ${r.notes} notes (${r.embedded} new, ${r.reused} reused)`, "ok");
      else toast.push(r.message || "Couldn't re-index.", "info");
      load();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Re-index failed.", "err");
    } finally {
      setReindexing(false);
    }
  };

  const rebuildKnowledge = async () => {
    setRebuilding(true);
    try {
      const r = await api.reindexKnowledge();
      if (r.ok) toast.push(r.message || "Knowledge index building.", "ok");
      else toast.push(r.message || "Couldn't rebuild the knowledge index.", "info");
      loadStatus();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Rebuild failed.", "err");
    } finally {
      setRebuilding(false);
    }
  };

  // AI is "on" if any provider is enabled + keyed.
  const hasKey = (Object.keys(s.providers) as ProviderId[]).some(
    (id) => s.providers[id].enabled && s.providers[id].hasKey
  );

  return (
    <div className="h-full overflow-y-auto">
    <div className="max-w-2xl mx-auto px-8 py-10 animate-fade-up">
      <div className="flex items-center gap-3 mb-8">
        <SettingsIcon className="text-accent" size={26} />
        <h1 className="font-serif text-[2rem] font-semibold text-ink tracking-tight">Settings</h1>
      </div>

      {/* Your name */}
      <Section title="What should we call you?" hint="Used for the greeting on your Home page.">
        <input
          defaultValue={s.displayName}
          onBlur={(e) => e.target.value !== s.displayName && patch({ displayName: e.target.value }, "Saved")}
          placeholder="Your first name"
          className="w-full bg-paper-100 rounded-xl border border-line px-4 py-2.5 text-ink outline-none focus:border-accent-soft"
        />
      </Section>

      {/* AI providers (V5 multi-provider with automatic failover) */}
      <Section
        title="AI providers"
        hint="Add one or more keys. When a provider hits its free limit, Second Brain quietly switches to the next one you've turned on — so AI keeps working. Every key stays on this computer."
      >
        {/* Overall status line */}
        <div className="flex items-center gap-2 mb-5 text-sm">
          <span className={`h-2.5 w-2.5 rounded-full ${hasKey ? "bg-[#3f8a56]" : "bg-ink-faint"}`} />
          <span className="text-ink-soft">
            {hasKey ? (
              <span className="flex items-center gap-1.5">
                <CheckIcon size={15} className="text-[#3f8a56]" />
                AI is on — {chainSummary(s)}
              </span>
            ) : (
              "No provider turned on yet — everything except AI features still works"
            )}
          </span>
        </div>

        <div className="space-y-3">
          {PROVIDERS.map((meta) => (
            <ProviderCard
              key={meta.id}
              meta={meta}
              conf={s.providers[meta.id]}
              usage={status?.ai?.usage?.[meta.id]}
              busy={saving}
              onToggle={(on) =>
                patchProvider(meta.id, { enabled: on }, on ? `${meta.label} turned on` : `${meta.label} turned off`)
              }
              onSaveKey={(key) => patchProvider(meta.id, { apiKey: key, enabled: true }, `${meta.label} key saved`)}
              onSaveModel={(model) => patchProvider(meta.id, { chatModel: model }, "Model updated")}
            />
          ))}
        </div>

        <p className="mt-4 text-[0.78rem] text-ink-faint leading-snug">
          Meaning-based search (embeddings) works only on <strong>Gemini</strong> and{" "}
          <strong>OpenAI</strong> — the other providers don't offer it, so they're skipped for that one
          job automatically.
        </p>

        {/* Advanced routing (collapsible) */}
        <AdvancedRouting s={s} patch={patch} />
      </Section>

      {/* Video transcripts — read-only status of the transcript ladder (V3.1) */}
      <Section
        title="Video transcripts"
        hint="How the app pulls the words out of a YouTube video. It grabs the transcript as text first, so videos save even with the daily AI limit reached — the AI just adds a summary on top when it's available."
      >
        <TranscriptsStatus t={status?.transcripts} />
      </Section>

      {/* Similarity threshold */}
      <Section
        title="How closely related?"
        hint="Controls how similar two notes must be before the AI draws a dashed 'related' link between them. Higher = stricter."
      >
        <div className="flex items-center gap-4">
          <input
            type="range"
            min={0.5}
            max={0.9}
            step={0.01}
            defaultValue={s.similarityThreshold}
            onMouseUp={(e) => patch({ similarityThreshold: parseFloat((e.target as HTMLInputElement).value) })}
            onTouchEnd={(e) => patch({ similarityThreshold: parseFloat((e.target as HTMLInputElement).value) })}
            className="flex-1 accent-accent"
          />
          <span className="text-sm font-mono text-ink w-14 text-right tabular-nums">
            {Math.round(s.similarityThreshold * 100)}%
          </span>
        </div>
        <div className="flex justify-between text-[0.72rem] text-ink-faint mt-1">
          <span>Looser (more links)</span>
          <span>Stricter (fewer links)</span>
        </div>
      </Section>

      {/* Vault path */}
      <Section
        title="Where your notes live"
        hint="By default, notes are saved in the app's own vault folder. Point this at an existing Obsidian vault to use those notes instead. Leave blank for the default."
      >
        <input
          defaultValue={s.vaultPath}
          onBlur={(e) => e.target.value !== s.vaultPath && patch({ vaultPath: e.target.value }, "Vault path saved — restart the app to load it")}
          placeholder="/Users/you/Documents/My Obsidian Vault"
          className="w-full bg-paper-100 rounded-xl border border-line px-4 py-2.5 text-ink outline-none focus:border-accent-soft font-mono text-sm"
        />
        <p className="text-[0.78rem] text-ink-faint mt-2">Changing this takes effect after you restart the app.</p>
      </Section>

      {/* Templates in search */}
      <Section
        title="Show templates in search & graph"
        hint="Your note templates (Daily, Meeting, Idea…) live in a Templates folder. By default they're kept out of search results and the graph so they don't clutter things. Turn this on to include them."
      >
        <Toggle
          on={Boolean(s.includeTemplatesInResults)}
          onChange={(v) => patch({ includeTemplatesInResults: v }, v ? "Templates will show in results" : "Templates hidden from results")}
          label={s.includeTemplatesInResults ? "Templates are included" : "Templates are hidden"}
        />
      </Section>

      {/* Phone access (same wifi) */}
      <PhoneSection s={s} patch={patch} />

      {/* Browser extension pairing (V6 Phase 3) */}
      <BrowserExtensionSection s={s} />

      {/* Re-index */}
      <Section
        title="Re-index for AI"
        hint="Rebuilds the AI's understanding of your notes. Run this after adding a key, or if AI search seems out of date. Only changed notes are re-processed, so it's fast."
      >
        <div className="flex items-center gap-3">
          <Button onClick={reindex} disabled={reindexing || !hasKey}>
            {reindexing ? <Spinner size={16} /> : <SparkIcon size={16} />}
            {reindexing ? "Indexing…" : "Re-index now"}
          </Button>
          {!hasKey && <span className="text-sm text-ink-faint">Add a key first</span>}
        </div>
      </Section>

      {/* Knowledge index (V3): entity extraction that powers richer Explore. */}
      <Section
        title="Rebuild knowledge index"
        hint="Reads your notes to pull out the people, ideas, and topics they mention, so Search can connect and rediscover them. This runs quietly in the background and picks itself back up if the AI's daily limit is hit — no need to babysit it."
      >
        <div className="flex items-center gap-3 flex-wrap">
          <Button onClick={rebuildKnowledge} disabled={rebuilding || !hasKey}>
            {rebuilding ? <Spinner size={16} /> : <SparkIcon size={16} />}
            {rebuilding ? "Starting…" : "Rebuild knowledge index"}
          </Button>
          {!hasKey && <span className="text-sm text-ink-faint">Add a key first</span>}
        </div>
        {hasKey && status?.entities && <KnowledgeProgress ent={status.entities} />}
        <p className="mt-3 text-[0.8rem] text-ink-faint">
          Auto-syncs every {status?.autoSync?.intervalHours ?? 3} hours
          {status?.autoSync?.lastSync
            ? ` · last synced ${relativeTime(status.autoSync.lastSync)}`
            : " · first sync runs shortly after launch"}
          .
        </p>
      </Section>

      <p className="text-center text-[0.78rem] text-ink-faint mt-10">
        Your notes are plain Markdown files on your computer. You can open them in Obsidian or any
        editor at any time — nothing is locked in.
      </p>
    </div>
    </div>
  );
}

/** Human relative time for a past ISO timestamp, e.g. "3 minutes ago". */
function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "just now";
  const secs = Math.round((Date.now() - then) / 1000);
  if (secs < 45) return "just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"} ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? "" : "s"} ago`;
  const days = Math.round(hrs / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function KnowledgeProgress({ ent }: { ent: any }) {
  const { indexed = 0, total = 0, running, pausedForQuota, pausedUntil, entityCount = 0 } = ent;
  const pct = total > 0 ? Math.round((indexed / total) * 100) : 0;
  const done = total > 0 && indexed >= total && !running;

  let resumeIn = "";
  if (pausedForQuota && pausedUntil) {
    const mins = Math.max(1, Math.round((pausedUntil - Date.now()) / 60000));
    resumeIn = ` — picks back up in about ${mins} min`;
  }

  return (
    <div className="mt-4">
      <div className="h-2 rounded-full bg-paper-200 overflow-hidden">
        <div
          className="h-full bg-accent rounded-full transition-all duration-500"
          style={{ width: `${Math.max(pct, done ? 100 : 4)}%` }}
        />
      </div>
      <div className="mt-2 flex items-center justify-between text-[0.82rem]">
        <span className="text-ink-soft">
          {done
            ? `All caught up — ${entityCount} ${entityCount === 1 ? "idea" : "ideas"} mapped across ${total} notes.`
            : `Mapped ${indexed} of ${total} notes${entityCount ? ` · ${entityCount} ideas so far` : ""}.`}
        </span>
        {done ? (
          <span className="flex items-center gap-1 text-[#3f8a56] font-medium">
            <CheckIcon size={14} /> Ready
          </span>
        ) : (
          <span className="text-ink-faint">{running ? "Working…" : "Idle"}</span>
        )}
      </div>
      {pausedForQuota && (
        <p className="mt-1.5 text-[0.78rem] text-ink-faint leading-snug">
          Paused because today's free AI limit was reached{resumeIn}. It resumes on its own when the
          limit refreshes — nothing for you to do.
        </p>
      )}
    </div>
  );
}

function TranscriptsStatus({ t }: { t?: { ytDlp: string | null; provider: string } }) {
  if (!t) {
    return <p className="text-sm text-ink-faint">Checking…</p>;
  }
  const geminiVideo = t.provider === "gemini";
  const rows: { on: boolean; label: React.ReactNode; note: string }[] = [
    {
      on: Boolean(t.ytDlp),
      label: t.ytDlp ? (
        <>
          yt-dlp <span className="font-mono text-[0.82rem] text-ink-soft">v{t.ytDlp}</span>{" "}
          <span className="text-ink-faint">(bundled)</span>
        </>
      ) : (
        <>yt-dlp <span className="text-ink-faint">(not found)</span></>
      ),
      note: "Downloads the video's own captions as text — free and unlimited, no AI needed.",
    },
    {
      on: true,
      label: <>Built-in captions</>,
      note: "A quick first try straight from YouTube when it's available.",
    },
    {
      on: geminiVideo,
      label: <>Gemini video</>,
      note: geminiVideo
        ? "Fallback for videos with no captions — Google's AI watches the video (uses your daily AI limit)."
        : "Available on the Gemini provider — reads videos that have no captions at all.",
    },
  ];
  return (
    <div className="space-y-2.5">
      {rows.map((r, i) => (
        <div key={i} className="flex items-start gap-2.5 text-sm">
          <span className={`mt-0.5 shrink-0 ${r.on ? "text-[#3f8a56]" : "text-ink-faint"}`}>
            {r.on ? <CheckIcon size={16} /> : <PlayIcon size={16} />}
          </span>
          <span>
            <span className={r.on ? "text-ink font-medium" : "text-ink-soft"}>{r.label}</span>
            <span className="text-ink-faint"> — {r.note}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

/** One-line summary of the active provider chain, e.g. "Gemini + 2 backups". */
function chainSummary(s: SafeSettings): string {
  const on = PROVIDERS.filter((p) => s.providers[p.id].enabled && s.providers[p.id].hasKey);
  if (!on.length) return "no providers on";
  const primary = on[0].label;
  const backups = on.length - 1;
  return backups > 0 ? `${primary} + ${backups} backup${backups === 1 ? "" : "s"}` : primary;
}

/** A single provider card: enable toggle, key field, model, Test + usage. */
function ProviderCard({
  meta,
  conf,
  usage,
  busy,
  onToggle,
  onSaveKey,
  onSaveModel,
}: {
  meta: ProviderMeta;
  conf: { hasKey: boolean; chatModel: string; embeddingModel?: string; enabled: boolean };
  usage?: { callsToday: number; lastError: string | null; lastStatus: string; cooldownUntil: number | null };
  busy: boolean;
  onToggle: (on: boolean) => void;
  onSaveKey: (key: string) => void;
  onSaveModel: (model: string) => void;
}) {
  const [key, setKey] = useState("");
  const [testing, setTesting] = useState(false);
  const [open, setOpen] = useState(false);
  const toast = useToast();

  const test = async () => {
    setTesting(true);
    try {
      const r = await api.testConnection({ provider: meta.id, apiKey: key.trim() || undefined });
      toast.push(r.message, r.ok ? "ok" : "err");
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Test failed.", "err");
    } finally {
      setTesting(false);
    }
  };

  const live = conf.enabled && conf.hasKey;
  const statusDot =
    usage?.lastStatus === "rate-limited"
      ? "bg-[#c8892b]"
      : usage?.lastStatus === "error"
        ? "bg-[#b4443a]"
        : live
          ? "bg-[#3f8a56]"
          : "bg-ink-faint";

  return (
    <div className={`rounded-xl border p-4 transition-colors ${live ? "border-accent-soft bg-accent-faint/30" : "border-line bg-paper-100"}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className={`h-2 w-2 rounded-full ${statusDot}`} />
            <span className="font-semibold text-ink">{meta.label}</span>
            {meta.free && <span className="text-[0.62rem] text-accent font-semibold tracking-wide">FREE</span>}
            {conf.hasKey && (
              <span className="text-[0.68rem] text-[#3f8a56] font-medium inline-flex items-center gap-0.5">
                <CheckIcon size={11} /> key saved
              </span>
            )}
          </div>
          <p className="text-[0.8rem] text-ink-soft mt-0.5 leading-snug">{meta.tagline}</p>
        </div>
        <Toggle on={conf.enabled} onChange={onToggle} label={conf.enabled ? "On" : "Off"} />
      </div>

      {/* Key row */}
      <div className="mt-3 flex flex-col sm:flex-row gap-2">
        <input
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={conf.hasKey ? "•••••••• (saved — paste a new one to replace)" : "Paste your key here"}
          className="flex-1 bg-card rounded-lg border border-line px-3 py-2 text-ink outline-none focus:border-accent-soft font-mono text-[0.82rem]"
        />
        <div className="flex gap-2">
          <Button onClick={() => { onSaveKey(key.trim()); setKey(""); }} disabled={busy || !key.trim()}>
            Save
          </Button>
          <Button variant="soft" onClick={test} disabled={testing || (!key.trim() && !conf.hasKey)}>
            {testing ? <Spinner size={14} /> : null}
            Test
          </Button>
        </div>
      </div>

      {/* Links + usage row */}
      <div className="mt-2.5 flex items-center justify-between gap-3 flex-wrap">
        <a
          href={meta.keyUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[0.8rem] text-accent font-medium hover:text-accent-hover inline-flex items-center gap-1"
        >
          <SparkIcon size={13} /> {meta.keyLabel}
        </a>
        <span className="text-[0.74rem] text-ink-faint">
          {usage
            ? usage.lastStatus === "rate-limited"
              ? "Rate-limited — resting, will retry soon"
              : `${usage.callsToday} call${usage.callsToday === 1 ? "" : "s"} today`
            : conf.hasKey
              ? "No calls yet today"
              : ""}
        </span>
      </div>

      {/* Advanced: model name */}
      <button
        onClick={() => setOpen((o) => !o)}
        className="mt-2 text-[0.74rem] text-ink-faint hover:text-ink-soft select-none"
      >
        {open ? "Hide" : "Advanced: model name"}
      </button>
      {open && (
        <div className="mt-2 max-w-xs">
          <ModelField label="Chat model" value={conf.chatModel} onSave={onSaveModel} />
          {!meta.embeds && (
            <p className="text-[0.7rem] text-ink-faint mt-1.5">This provider doesn't do embeddings.</p>
          )}
        </div>
      )}
    </div>
  );
}

/** Collapsible per-task routing order. Shows the effective order (manual or the
 *  smart default) and lets the user reorder with up/down + reset. */
function AdvancedRouting({ s, patch }: { s: SafeSettings; patch: (body: any, msg?: string) => Promise<void> }) {
  const enabledIds = (Object.keys(s.providers) as ProviderId[]).filter(
    (id) => s.providers[id].enabled && s.providers[id].hasKey
  );

  // Effective order for a task: manual override (kept to enabled ids) else the
  // smart default, filtered to what's actually usable.
  const orderFor = (task: RouterTask): ProviderId[] => {
    const manual = (s.routing?.[task] as ProviderId[] | undefined)?.filter((id) => enabledIds.includes(id));
    if (manual && manual.length) return manual;
    return SMART_DEFAULTS[task].filter((id) => enabledIds.includes(id));
  };

  const move = (task: RouterTask, idx: number, dir: -1 | 1) => {
    const order = orderFor(task).slice();
    const j = idx + dir;
    if (j < 0 || j >= order.length) return;
    [order[idx], order[j]] = [order[j], order[idx]];
    patch({ routing: { [task]: order } }, "Order updated");
  };

  const reset = (task: RouterTask) => patch({ routing: { [task]: [] } }, "Reset to smart default");

  const toggleAuto = (on: boolean) =>
    patch({ autoRoute: on }, on ? "Automatic switching on" : "Automatic switching off (uses your first choice only)");

  return (
    <details className="mt-6 group">
      <summary className="text-sm font-medium text-ink-soft cursor-pointer hover:text-ink select-none">
        Advanced routing — choose which provider handles what
      </summary>

      <div className="mt-4">
        <div className="mb-4">
          <Toggle
            on={s.autoRoute !== false}
            onChange={toggleAuto}
            label={s.autoRoute !== false ? "Automatic switching is on" : "Automatic switching is off"}
          />
          <p className="text-[0.76rem] text-ink-faint mt-1.5 leading-snug">
            When on, Second Brain tries each provider in order and moves to the next if one is busy or
            out of quota. When off, it only ever uses your first choice for each task.
          </p>
        </div>

        {enabledIds.length === 0 ? (
          <p className="text-[0.82rem] text-ink-faint">Turn on at least one provider above to set routing.</p>
        ) : (
          <div className="space-y-3">
            {ROUTABLE_TASKS.map((task) => {
              const order = orderFor(task);
              const isManual = Boolean((s.routing?.[task] as any)?.length);
              return (
                <div key={task} className="rounded-lg border border-line bg-paper-100 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[0.85rem] font-medium text-ink">{TASK_LABELS[task]}</span>
                    {isManual && (
                      <button onClick={() => reset(task)} className="text-[0.72rem] text-accent hover:text-accent-hover">
                        Reset
                      </button>
                    )}
                  </div>
                  {order.length === 0 ? (
                    <p className="text-[0.76rem] text-ink-faint mt-1.5">No enabled provider can do this task.</p>
                  ) : (
                    <ol className="mt-2 space-y-1">
                      {order.map((id, idx) => (
                        <li key={id} className="flex items-center gap-2 text-[0.8rem]">
                          <span className="text-ink-faint w-4 tabular-nums">{idx + 1}.</span>
                          <span className="text-ink font-medium flex-1">{providerLabel(id)}</span>
                          <div className="flex gap-1">
                            <button
                              onClick={() => move(task, idx, -1)}
                              disabled={idx === 0}
                              className="text-ink-faint hover:text-ink disabled:opacity-30 px-1"
                              aria-label="Move up"
                            >
                              ↑
                            </button>
                            <button
                              onClick={() => move(task, idx, 1)}
                              disabled={idx === order.length - 1}
                              className="text-ink-faint hover:text-ink disabled:opacity-30 px-1"
                              aria-label="Move down"
                            >
                              ↓
                            </button>
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </details>
  );
}

// A plain on/off switch with an accessible label.
function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className="inline-flex items-center gap-3 group"
    >
      <span
        className={`relative h-6 w-11 rounded-full transition-colors ${on ? "bg-accent" : "bg-paper-300"}`}
      >
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
            on ? "translate-x-[22px]" : "translate-x-0.5"
          }`}
        />
      </span>
      <span className="text-sm font-medium text-ink-soft group-hover:text-ink transition-colors">{label}</span>
    </button>
  );
}

// Phone access on the same wifi — opt-in, local-only, with LAN address + QR.
function PhoneSection({ s, patch }: { s: SafeSettings; patch: (body: any, msg?: string) => Promise<void> }) {
  const [lan, setLan] = useState<{ ip: string | null; url: string | null; port: number } | null>(null);
  const [qrError, setQrError] = useState(false);
  const on = Boolean(s.phoneAccess);

  useEffect(() => {
    // /api/phone-status reflects the *live* bound host, so the URL we show is
    // only advertised when the server is genuinely reachable from other devices.
    const refresh = () =>
      api
        .phoneStatus()
        .then((r) => setLan({ ip: r.lanIp, url: r.url, port: r.port }))
        .catch(() => {});
    refresh();
    // Re-bind takes a moment after the toggle; re-check shortly after.
    if (on) {
      const t = setTimeout(refresh, 600);
      return () => clearTimeout(t);
    }
  }, [on]);

  return (
    <Section
      title="Let my phone open Second Brain on this wifi"
      hint="Off by default. When on, any device on the same wifi network — including your phone — can open Second Brain using the address below. Only turn this on at home or somewhere you trust; while it's on, anyone on the same wifi can reach your notes."
    >
      <Toggle
        on={on}
        onChange={(v) => patch({ phoneAccess: v }, v ? "Phone access is on for this wifi" : "Phone access is off — back to this Mac only")}
        label={on ? "On — reachable on this wifi" : "Off — this Mac only"}
      />

      {on && (
        <div className="mt-5 flex flex-col sm:flex-row items-start gap-5 bg-paper-100 rounded-xl border border-line p-4 animate-fade-in">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1.5">
              <PhoneIcon className="text-accent" size={18} />
              <span className="text-sm font-semibold text-ink">Open this on your phone</span>
            </div>
            {lan?.url ? (
              <>
                <p className="text-[0.82rem] text-ink-soft mb-2 leading-snug">
                  On your phone's browser (same wifi), go to:
                </p>
                <a
                  href={lan.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-block font-mono text-[0.95rem] font-semibold text-accent bg-accent-faint rounded-lg px-3 py-1.5 break-all hover:bg-accent-soft transition-colors"
                >
                  {lan.url}
                </a>
                <p className="text-[0.76rem] text-ink-faint mt-2.5 leading-snug">
                  Or scan the code. This stays on your local wifi — nothing goes to the internet.
                </p>
                <p className="text-[0.76rem] text-ink-faint mt-2 leading-snug">
                  Not loading? Make sure your phone is on the <strong>same wifi</strong> as this Mac.
                  The first time, macOS may ask whether to “allow incoming connections” — click{" "}
                  <strong>Allow</strong>.
                </p>
              </>
            ) : (
              <p className="text-[0.82rem] text-ink-faint leading-snug">
                Couldn't find a local network address. Make sure this Mac is connected to wifi (not just
                a cable), then reopen Settings.
              </p>
            )}
          </div>
          {lan?.url && !qrError && (
            <div className="shrink-0 bg-white rounded-xl border border-line p-2">
              <img
                src="/api/lan-qr"
                alt="QR code to open Second Brain on your phone"
                width={150}
                height={150}
                onError={() => setQrError(true)}
              />
            </div>
          )}
        </div>
      )}

      <p className="text-[0.76rem] text-ink-faint mt-3 leading-snug">
        This flips the app between “this Mac only” and “this wifi” instantly — no restart needed. For
        using your notes across devices when you're <em>not</em> on the same wifi, see the README note
        about putting your vault in iCloud, Dropbox, or Syncthing.
      </p>
    </Section>
  );
}

// Browser extension pairing — the token that lets the user's Chrome extension
// post captures to this app. Copy-button + 3-step load-unpacked instructions.
function BrowserExtensionSection({ s }: { s: SafeSettings }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const token = s.captureToken || "";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      toast.push("Token copied — paste it into the extension.", "ok");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.push("Couldn't copy — select the token and copy it manually.", "info");
    }
  };

  return (
    <Section
      title="Browser extension"
      hint="Clip any page — articles, AI chats, threads, docs — straight into your vault with one click. Because the extension runs inside the live page, it can capture logged-in AI conversations and paywalled articles that a plain link can't reach."
    >
      <ol className="space-y-3 mb-4">
        <li className="flex gap-3">
          <span className="shrink-0 h-6 w-6 rounded-full bg-accent text-white text-[0.8rem] font-semibold grid place-items-center">1</span>
          <span className="text-[0.9rem] text-ink-soft leading-snug pt-0.5">
            Open <span className="font-mono text-ink bg-paper-200 rounded px-1.5 py-0.5">chrome://extensions</span>,
            turn on <strong>Developer mode</strong> (top-right).
          </span>
        </li>
        <li className="flex gap-3">
          <span className="shrink-0 h-6 w-6 rounded-full bg-accent text-white text-[0.8rem] font-semibold grid place-items-center">2</span>
          <span className="text-[0.9rem] text-ink-soft leading-snug pt-0.5">
            Click <strong>Load unpacked</strong> and choose the{" "}
            <span className="font-mono text-ink bg-paper-200 rounded px-1.5 py-0.5">extension/</span> folder
            in your Second Brain download.
          </span>
        </li>
        <li className="flex gap-3">
          <span className="shrink-0 h-6 w-6 rounded-full bg-accent text-white text-[0.8rem] font-semibold grid place-items-center">3</span>
          <span className="text-[0.9rem] text-ink-soft leading-snug pt-0.5">
            Open the extension, click <strong>“Open Settings → Browser extension”</strong>, and paste the
            pairing token below. That's it.
          </span>
        </li>
      </ol>

      <div className="bg-paper-100 rounded-xl border border-line p-4">
        <div className="flex items-center gap-2 mb-2">
          <GlobeIcon className="text-accent" size={16} />
          <span className="text-sm font-semibold text-ink">Pairing token</span>
        </div>
        <p className="text-[0.8rem] text-ink-soft mb-2.5 leading-snug">
          This token keeps your capture endpoint private — only a browser you paste it into can save to
          your notes.
        </p>
        <div className="flex items-center gap-2">
          <code className="flex-1 min-w-0 font-mono text-[0.82rem] text-ink bg-card border border-line rounded-lg px-3 py-2 truncate select-all">
            {token || "—"}
          </code>
          <Button variant={copied ? "soft" : undefined} onClick={copy} className="shrink-0" disabled={!token}>
            {copied ? <CheckIcon size={16} /> : <LinkIcon size={16} />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>

      <p className="text-[0.76rem] text-ink-faint mt-3 leading-snug">
        The extension only ever talks to <span className="font-mono">localhost:4747</span> — nothing leaves
        your Mac. See <span className="font-mono">extension/README.md</span> for details.
      </p>
    </Section>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <Card className="p-6 mb-5">
      <h2 className="font-semibold text-ink text-[1.05rem] mb-1">{title}</h2>
      {hint && <p className="text-sm text-ink-soft mb-4 leading-relaxed">{hint}</p>}
      {children}
    </Card>
  );
}

function ModelField({ label, value, onSave }: { label: string; value: string; onSave: (v: string) => void }) {
  return (
    <div>
      <label className="block text-[0.78rem] font-medium text-ink-soft mb-1">{label}</label>
      <input
        defaultValue={value}
        onBlur={(e) => e.target.value !== value && e.target.value.trim() && onSave(e.target.value.trim())}
        className="w-full bg-paper-100 rounded-lg border border-line px-3 py-2 text-ink outline-none focus:border-accent-soft font-mono text-[0.82rem]"
      />
    </div>
  );
}
