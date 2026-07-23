import express from "express";
import cors from "cors";
import fs from "node:fs";
import path from "node:path";
import { exec } from "node:child_process";
import matter from "gray-matter";
import {
  PORT,
  DIST_DIR,
  ensureDirs,
  EXPORTS_DIR,
} from "./paths.ts";
import { loadConfig, saveConfig, vaultDir, toSafeSettings, aiEnabled, usableProviders } from "./config.ts";
import { VaultStore, sanitizeFilename } from "./vault.ts";
import { EmbeddingEngine } from "./embeddings.ts";
import { EntityEngine } from "./entities.ts";
import { ProviderRouter } from "./router.ts";
import { providerLabel } from "./providerMeta.ts";
import { explore, expandNode, type ExploreDeps } from "./explore.ts";
import { seedIfEmpty } from "./seed.ts";
import {
  getProvider,
  buildProviderById,
  NoKeyError,
  ProviderError,
  friendlyNoKeyMessage,
  type ChatMessage,
} from "./providers.ts";
import { ingestYouTube, isYouTube } from "./ingest.ts";
import { capture, captureChat, applyLinks, sourceFromUrl } from "./capture/index.ts";
import { isChatShareUrl } from "./capture/chat.ts";
import type { CaptureType } from "./capture/types.ts";
import { formatText, type FormatKind } from "./format.ts";
import { buildNotebookLMExport } from "./notebooklm.ts";
import { ytDlpVersion } from "./transcripts.ts";
import {
  saveAttachment,
  resolveAttachment,
  decodeBase64Image,
  attachmentsDir,
  MAX_BYTES,
} from "./attachments.ts";
import {
  listHistory,
  restoreHistory,
  readHistoryEntry,
} from "./history.ts";
import { unlinkedMentions, linkMention } from "./mentions.ts";
import {
  openOrCreateDaily,
  existingDailyDates,
  todayString,
  isDateString,
  DAILY_DIR,
} from "./daily.ts";
import { seedTemplates, fillTemplate } from "./templates.ts";
import { lanIPv4, lanUrl } from "./lan.ts";
import { qrSvg } from "./qr.ts";
import {
  generateReport,
  listReports,
  reportExists,
  reportTimestamps,
} from "./intelligence/reports.ts";
import { onThisDay, resurface } from "./intelligence/memories.ts";
import { analyze, type AnalysisKind } from "./intelligence/analysis.ts";
import {
  generateFlashcards,
  generateQuiz,
  dueCards,
  gradeCard,
  cardsForNote,
  studyStats,
  type Grade,
} from "./intelligence/study.ts";
import { EncyclopediaEngine } from "./intelligence/encyclopedia.ts";
import { DatabaseEngine } from "./db.ts";
import type { ReportPeriod } from "./intelligence/shared.ts";
import type { Settings, SearchResult } from "../shared/types.ts";

const cfg0 = loadConfig();
const VAULT = vaultDir(cfg0);
ensureDirs(VAULT);
// Attachments live inside the vault but are never indexed as notes.
fs.mkdirSync(attachmentsDir(VAULT), { recursive: true });
const seeded = seedIfEmpty(VAULT);
if (seeded) console.log("[seed] Created 3 starter notes in", VAULT);
// Seed the Daily/Meeting/Idea templates (idempotent — never clobbers edits).
const seededTemplates = seedTemplates(VAULT);
if (seededTemplates.length) console.log("[seed] Templates:", seededTemplates.join(", "));

const store = new VaultStore(VAULT);
// Templates/ folder is hidden from search & graph unless the user opts in.
store.setIncludeTemplates(cfg0.includeTemplatesInResults);
store.rebuild();
// One shared router drives failover + per-provider usage across every AI task.
const router = new ProviderRouter();
const engine = new EmbeddingEngine(store, router);
const entityEngine = new EntityEngine(store, router);
// V7-P4: the self-maintaining personal encyclopedia. Reads the entity index,
// generates a page per major entity through the "encyclopedia" router task,
// incremental + quota-guarded (own QuotaGuard lane).
const encyclopedia = new EncyclopediaEngine(store, entityEngine, router);
const exploreDeps: ExploreDeps = { store, embeddings: engine, entities: entityEngine };
// V8-P1: deterministic, keyless database layer — property index + Markdown-native
// views (Bases/*.base.md) + query engine + surgical single-property writes.
const db = new DatabaseEngine(store);

// Bundled yt-dlp version, resolved once at boot (the binary can't change while
// we run). Surfaced in /api/status so Settings can show the transcript engine.
let ytDlpVer: string | null = null;
void ytDlpVersion().then((v) => {
  ytDlpVer = v;
  console.log(v ? `[transcripts] yt-dlp ${v} bundled` : "[transcripts] yt-dlp binary not found in app/bin");
});

/** Kick off (or continue) the background entity extraction pass if AI is on.
 *  Cache-first + quota-guarded, so this is cheap and safe to call repeatedly;
 *  a 429 just pauses the QuotaGuard, which resumes on its own. */
function maybeStartEntities(reason: string) {
  const cfg = loadConfig();
  if (!aiEnabled(cfg)) return;
  try {
    const { queued } = entityEngine.startExtraction(cfg);
    if (queued) console.log(`[entities] ${reason}: queued ${queued} note(s) for extraction`);
  } catch {
    /* NoKeyError etc. — ignore, extraction simply won't run */
  }
}

/** Queue (re)generation of any encyclopedia pages that are stale after an
 *  entity-extraction pass. Cheap + idempotent (source-hash skip), quota-guarded,
 *  and never blocks. No-op keyless. */
function maybeRefreshEncyclopedia(reason: string) {
  const cfg = loadConfig();
  if (!aiEnabled(cfg)) return;
  try {
    const { queued } = encyclopedia.rebuild(cfg);
    if (queued) console.log(`[encyclopedia] ${reason}: queued ${queued} page(s) for (re)generation`);
  } catch {
    /* NoKeyError etc. — ignore, generation simply won't run */
  }
}

// ---- Knowledge sync (shared by /api/reindex-knowledge + the 3h auto-sync) ----
//
// Runs the embeddings pass then queues entity extraction — the exact path the
// "Rebuild knowledge index" button uses. Guarded so it no-ops while a reindex
// or entity run is already in progress or the entity pass is quota-paused.
type KnowledgeSyncResult = {
  ok: boolean;
  aiEnabled: boolean;
  skipped?: string;
  embeddings?: { embedded: number; reused: number; notes: number } | null;
  entities?: { queued: number; status: ReturnType<EntityEngine["status"]> };
  message: string;
};

// Sync-status tracking, surfaced in /api/status so Settings can show
// "Auto-syncs every 3 hours · last synced <relative time>".
let lastSync: string | null = null; // ISO timestamp of the last auto-sync tick
let nextSync: string | null = null; // ISO timestamp of the next scheduled tick
let autoSyncTimer: ReturnType<typeof setInterval> | null = null;

// The host the HTTP server is currently bound to ("0.0.0.0" when phone access
// is ON, "127.0.0.1" otherwise). Kept in sync by listenOn() so /api/phone-status
// can report whether the app is actually reachable from other devices.
let boundHost = "127.0.0.1";

async function runKnowledgeSync(opts: { force?: boolean } = {}): Promise<KnowledgeSyncResult> {
  const cfg = loadConfig();
  if (!aiEnabled(cfg)) {
    return { ok: false, aiEnabled: false, message: friendlyNoKeyMessage() };
  }
  // No-op if a pass is already running or the entity pass is quota-paused, so
  // overlapping triggers (manual click + auto tick) never pile up.
  if (engine.reindexing || entityEngine.running || entityEngine.pausedForQuota) {
    const why = engine.reindexing
      ? "embeddings already rebuilding"
      : entityEngine.running
        ? "entity extraction already running"
        : "entity extraction paused for quota (will resume on its own)";
    return {
      ok: true,
      aiEnabled: true,
      skipped: why,
      entities: { queued: 0, status: entityEngine.status(cfg) },
      message: `Knowledge sync already in progress — ${why}.`,
    };
  }
  // Embeddings first (query-time ranking depends on them). Best-effort: if
  // embeddings are quota-blocked we still queue entities.
  let embedResult: { embedded: number; reused: number; notes: number } | null = null;
  try {
    embedResult = await engine.reindex(cfg);
  } catch (e) {
    if (e instanceof NoKeyError) {
      return { ok: false, aiEnabled: false, message: friendlyNoKeyMessage() };
    }
    // otherwise continue to entities
  }
  const { queued } = entityEngine.startExtraction(cfg, { force: opts.force === true });
  return {
    ok: true,
    aiEnabled: true,
    embeddings: embedResult,
    entities: { queued, status: entityEngine.status(cfg) },
    message: queued
      ? `Building knowledge index — extracting entities from ${queued} note(s) in the background.`
      : "Knowledge index is already up to date.",
  };
}

// Keep index live as files change on disk (Obsidian, editors, our own writes).
store.watch(() => {
  // Index rebuilt inside store; embeddings refresh on demand. Entities backfill
  // any changed/new notes automatically (skips unchanged ones via hash cache).
  maybeStartEntities("file change");
});

// Warm the entity index on boot (no-op if AI off or everything already cached).
maybeStartEntities("startup");

const app = express();
// Same-origin app (localhost) + LAN phone access are unauthenticated by design.
// The browser extension posts from a `chrome-extension://…` origin, which CORS
// blocks by default; allow it (with the pairing-token gate below) on the capture
// routes only — everything else stays on the default same-origin policy.
app.use(cors());
app.use(express.json({ limit: "8mb" }));

// ---- Browser-extension pairing (Phase 3) ------------------------------------
// A capture request that comes from OUTSIDE the local app (a chrome-extension
// origin, or any non-localhost host) must carry the pairing token from Settings.
// Local app + LAN phone calls (no cross-origin Origin header, or a localhost
// one) stay tokenless so nothing about the existing flow changes.

/** True if the request originates from the local app itself (same machine). */
function isLocalOrigin(req: express.Request): boolean {
  const origin = String(req.headers.origin || "").trim();
  if (!origin) return true; // same-origin fetch / curl / phone — no Origin header
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin);
}

/** CORS for the capture routes: reflect chrome-extension + localhost origins and
 *  allow the token header. Applied per-route so the rest of the API is untouched. */
const captureCors = cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true);
    if (/^chrome-extension:\/\//i.test(origin)) return cb(null, true);
    if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin)) return cb(null, true);
    // Not an allowed origin — don't reflect it (browser will block), but don't
    // throw either (keeps non-browser callers working).
    return cb(null, false);
  },
  methods: ["POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "X-Capture-Token"],
});

/** Reject a cross-origin (extension) capture that lacks a matching token.
 *  Returns true when the request should be BLOCKED (response already sent). */
function rejectIfBadToken(req: express.Request, res: express.Response): boolean {
  if (isLocalOrigin(req)) return false; // local app / phone — no token needed
  const cfg = loadConfig();
  const expected = (cfg.captureToken || "").trim();
  const got = String(req.headers["x-capture-token"] || req.body?.pairingToken || "").trim();
  if (expected && got && got === expected) return false;
  res.status(401).json({
    ok: false,
    message:
      "This capture wasn't paired with the app. Open Settings → Browser extension, copy the token, and paste it into the extension.",
  });
  return true;
}

// ---- helpers ----

// Express 4 types wildcard params loosely; this reads the "*" segment safely.
function wildcard(req: express.Request): string {
  const p = (req.params as Record<string, string>)[0];
  return decodeURIComponent(String(p || ""));
}

function sendFriendlyAiError(res: express.Response, e: unknown) {
  if (e instanceof NoKeyError) {
    return res.status(200).json({ aiEnabled: false, notice: friendlyNoKeyMessage() });
  }
  const msg = e instanceof Error ? e.message : String(e);
  return res.status(200).json({ aiEnabled: true, notice: `The AI service ran into a problem: ${msg}` });
}

function attachRelated(cfg: Settings, id: string) {
  if (!aiEnabled(cfg) || !engine.hasEmbeddings) return [];
  return engine.relatedFor(id, cfg.similarityThreshold, 5);
}

// ---- Notes CRUD ----

app.get("/api/notes", (_req, res) => {
  res.json({ notes: store.list(), count: store.count() });
});

// ---- Specific note sub-routes (registered BEFORE the greedy /api/notes/* ) ----
// The wildcard param [0] captures the note id, which itself may contain "/".
// We anchor on the trailing segment so ids with slashes still resolve.

// File history: list snapshots (newest first).
app.get(/^\/api\/notes\/(.+)\/history$/, (req, res) => {
  const id = decodeURIComponent(String((req.params as any)[0] || ""));
  if (!store.has(id)) return res.status(404).json({ error: "Note not found." });
  res.json({ entries: listHistory(id) });
});

// File history: read one snapshot's full content (modal preview).
app.get(/^\/api\/notes\/(.+)\/history\/(\d+)$/, (req, res) => {
  const id = decodeURIComponent(String((req.params as any)[0] || ""));
  const ts = Number((req.params as any)[1]);
  const content = readHistoryEntry(id, ts);
  if (content == null) return res.status(404).json({ error: "Snapshot not found." });
  res.json({ ts, content });
});

// File history: restore a snapshot (non-destructive — snapshots current first).
app.post(/^\/api\/notes\/(.+)\/history\/restore$/, (req, res) => {
  const id = decodeURIComponent(String((req.params as any)[0] || ""));
  if (!store.has(id)) return res.status(404).json({ error: "Note not found." });
  const ts = Number(req.body?.ts);
  if (!ts) return res.status(400).json({ error: "Which version? (ts required)" });
  const content = restoreHistory(id, ts);
  if (content == null) return res.status(404).json({ error: "That version is no longer available." });
  const meta = store.write(id, content);
  res.json({ note: meta });
});

// Unlinked mentions: other notes naming this title in plain text (no [[link]]).
app.get(/^\/api\/notes\/(.+)\/unlinked-mentions$/, (req, res) => {
  const id = decodeURIComponent(String((req.params as any)[0] || ""));
  if (!store.has(id)) return res.status(404).json({ error: "Note not found." });
  res.json({ mentions: unlinkedMentions(store, id) });
});

// "Link it" — wrap the first unlinked occurrence of this title inside sourceId.
app.post(/^\/api\/notes\/(.+)\/link-mention$/, (req, res) => {
  const id = decodeURIComponent(String((req.params as any)[0] || ""));
  const meta = store.getMeta(id);
  if (!meta) return res.status(404).json({ error: "Note not found." });
  const sourceId = String(req.body?.sourceId || "");
  if (!store.has(sourceId)) return res.status(404).json({ error: "That note couldn't be found." });
  const result = linkMention(store, sourceId, meta.title);
  if (!result.linked)
    return res.status(409).json({ ok: false, error: "Couldn't find an unlinked mention to link." });
  res.json({ ok: true });
});

app.get("/api/notes/*", (req, res) => {
  const id = wildcard(req);
  const note = store.get(id);
  if (!note) return res.status(404).json({ error: "Note not found." });
  const cfg = loadConfig();
  note.related = attachRelated(cfg, id);
  res.json(note);
});

// Create a note. Body: { title, body?, folder? }  OR  { raw }
app.post("/api/notes", (req, res) => {
  const { title, body, folder, raw } = req.body || {};
  if (raw && typeof raw === "string") {
    const parsed = matter(raw);
    const t = (parsed.data?.title as string) || title || "Untitled";
    const id = store.uniqueId(String(t), typeof folder === "string" ? folder : "");
    const meta = store.write(id, raw);
    return res.json({ note: meta });
  }
  if (!title || typeof title !== "string") {
    return res.status(400).json({ error: "A title is required." });
  }
  const today = new Date().toISOString().slice(0, 10);
  const content =
    `---\ntitle: ${title.replace(/"/g, '\\"')}\ncreated: ${today}\n---\n\n# ${title}\n\n${body || ""}\n`;
  const id = store.uniqueId(title, typeof folder === "string" ? folder : "");
  const meta = store.write(id, content);
  res.json({ note: meta });
});

// Update a note's raw contents. Body: { raw }  or  { body } (body-only patch)
app.put("/api/notes/*", (req, res) => {
  const id = wildcard(req);
  if (!store.has(id)) return res.status(404).json({ error: "Note not found." });
  const { raw, body } = req.body || {};
  let content: string;
  if (typeof raw === "string") {
    content = raw;
  } else if (typeof body === "string") {
    const existing = store.get(id)!;
    const fm = existing.raw.match(/^---\n[\s\S]*?\n---\n/);
    content = (fm ? fm[0] + "\n" : "") + body;
  } else {
    return res.status(400).json({ error: "Provide raw or body." });
  }
  const meta = store.write(id, content);
  res.json({ note: meta });
});

// Rename a note (title change → filename change). Body: { title }
app.post("/api/notes/*/rename", (req, res) => {
  const id = wildcard(req);
  const existing = store.get(id);
  if (!existing) return res.status(404).json({ error: "Note not found." });
  const { title } = req.body || {};
  if (!title || typeof title !== "string") return res.status(400).json({ error: "A title is required." });

  const parsed = matter(existing.raw);
  parsed.data.title = title;
  const newRaw = matter.stringify(parsed.content, parsed.data);
  const newId = store.uniqueId(title, existing.folder);
  store.delete(id);
  const meta = store.write(newId, newRaw);
  res.json({ note: meta });
});

// Move a note into a project folder (or Inbox). Body: { folder }
app.post("/api/notes/*/move", (req, res) => {
  const id = wildcard(req);
  if (!store.has(id)) return res.status(404).json({ error: "Note not found." });
  const folder = String(req.body?.folder ?? "");
  const meta = store.move(id, folder);
  if (!meta) return res.status(500).json({ error: "Couldn't move that note." });
  // Re-embed so the note keeps its place in semantic search/graph.
  const cfg = loadConfig();
  if (aiEnabled(cfg)) engine.reindex(cfg).catch(() => {});
  res.json({ note: meta });
});

// Append a fragment to an existing note (Quick Capture "add to an existing
// note" for text/image). Body: { body }. Separated by a horizontal rule, saved
// via the normal write path so history/index/graph update.
app.post("/api/notes/*/append", (req, res) => {
  const id = wildcard(req);
  const note = store.get(id);
  if (!note) return res.status(404).json({ error: "Note not found." });
  const fragment = String(req.body?.body ?? "").trim();
  if (!fragment) return res.status(400).json({ error: "There's nothing to add." });
  const base = note.raw.replace(/\s+$/g, "");
  const merged = `${base}\n\n---\n\n${fragment}\n`;
  const meta = store.write(id, merged);
  const cfg = loadConfig();
  if (aiEnabled(cfg)) engine.reindex(cfg).catch(() => {});
  res.json({ note: meta });
});

app.delete("/api/notes/*", (req, res) => {
  const id = wildcard(req);
  const ok = store.delete(id);
  if (!ok) return res.status(404).json({ error: "Note not found." });
  res.json({ ok: true });
});

// Bulk-delete: remove many notes at once. Each goes through the SAME single
// delete path (store.delete → rebuild), so the search index + graph stay
// correct. Returns how many were removed vs. skipped (already gone / not found).
app.post("/api/notes/bulk-delete", (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  if (!ids.length) return res.status(400).json({ error: "No notes selected." });
  const deleted: string[] = [];
  const failed: string[] = [];
  for (const raw of ids) {
    const id = String(raw || "");
    if (!id) {
      failed.push(String(raw));
      continue;
    }
    if (store.delete(id)) deleted.push(id);
    else failed.push(id);
  }
  // A batch delete can move a lot; keep the knowledge index in step when AI is on.
  const cfg = loadConfig();
  if (deleted.length && aiEnabled(cfg)) engine.reindex(cfg).catch(() => {});
  res.json({ ok: true, deleted: deleted.length, failed: failed.length, failedIds: failed });
});

// ---- Attachments (images & files pasted/dropped into the editor) ----

// Save an attachment. Two shapes:
//  • JSON  { dataBase64 | data, mime?, name? }   (paste / programmatic)
//  • raw binary body with Content-Type: image/* and optional X-Filename header
// Returns { ok, markdown, path, isImage } — client inserts markdown at cursor.
app.post(
  "/api/attachments",
  express.json({ limit: "20mb" }),
  express.raw({ type: () => true, limit: "20mb" }),
  (req, res) => {
    try {
      let buffer: Buffer;
      let mime: string | undefined;
      let name: string | undefined;
      const body: any = req.body;
      if (body && !Buffer.isBuffer(body) && (body.dataBase64 || body.data)) {
        const decoded = decodeBase64Image(String(body.dataBase64 || body.data));
        buffer = decoded.buffer;
        mime = body.mime || decoded.mime;
        name = typeof body.name === "string" ? body.name : undefined;
      } else if (Buffer.isBuffer(body) && body.length) {
        buffer = body;
        mime = req.headers["content-type"];
        const fn = req.headers["x-filename"];
        name = typeof fn === "string" ? fn : undefined;
      } else {
        return res.status(400).json({ ok: false, error: "No file data received." });
      }
      if (!buffer.length) return res.status(400).json({ ok: false, error: "Empty file." });
      const saved = saveAttachment(VAULT, buffer, { mime, name });
      res.json({ ok: true, ...saved });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      res.status(400).json({ ok: false, error: msg });
    }
  }
);

// Serve an attachment file (path-sanitized; no traversal outside the dir).
app.get("/attachments/*", (req, res) => {
  const requested = (req.params as Record<string, string>)[0] || "";
  const abs = resolveAttachment(VAULT, requested);
  if (!abs) return res.status(404).end();
  res.sendFile(abs);
});

// ---- Projects (top-level folders) ----

app.get("/api/projects", (_req, res) => {
  res.json({ projects: store.projects() });
});

app.post("/api/projects", (req, res) => {
  const name = String(req.body?.name || "").trim();
  if (!name) return res.status(400).json({ error: "Give your project a name." });
  try {
    const safe = store.createProject(name);
    res.json({ ok: true, name: safe });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Couldn't create the project." });
  }
});

// Autocomplete for [[ links.
app.get("/api/link-suggest", (req, res) => {
  const q = String(req.query.q || "").toLowerCase();
  const notes = store.list();
  const filtered = (q ? notes.filter((n) => n.title.toLowerCase().includes(q)) : notes).slice(0, 12);
  res.json({ suggestions: filtered.map((n) => ({ id: n.id, title: n.title, type: n.type })) });
});

// ---- Daily notes ----

// Open (or create) a day's note. ?date=YYYY-MM-DD (defaults to today).
// Idempotent: the same date always maps to the same file.
app.get("/api/daily", (req, res) => {
  const date = String(req.query.date || "").trim() || todayString();
  if (!isDateString(date)) return res.status(400).json({ error: "Use a date like 2026-07-13." });
  const { id, created } = openOrCreateDaily(store, date);
  if (created && aiEnabled(loadConfig())) engine.reindex(loadConfig()).catch(() => {});
  res.json({ id, date, created });
});
// Explicit POST alias (some flows prefer POST for a create).
app.post("/api/daily", (req, res) => {
  const date = String(req.body?.date || "").trim() || todayString();
  if (!isDateString(date)) return res.status(400).json({ error: "Use a date like 2026-07-13." });
  const { id, created } = openOrCreateDaily(store, date);
  if (created && aiEnabled(loadConfig())) engine.reindex(loadConfig()).catch(() => {});
  res.json({ id, date, created });
});

// Which days already have a daily note (for calendar dots).
app.get("/api/daily/dates", (_req, res) => {
  res.json({ dates: existingDailyDates(VAULT), today: todayString() });
});

// ---- Templates ----

// List available note templates (id + title).
app.get("/api/templates", (_req, res) => {
  res.json({ templates: store.templates().map((t) => ({ id: t.id, title: t.title })) });
});

// Create a note from a template, expanding {{date}}/{{time}}/{{title}}.
// Body: { templateId, title?, folder? }
app.post("/api/notes/from-template", (req, res) => {
  const templateId = String(req.body?.templateId || "");
  const title = typeof req.body?.title === "string" ? req.body.title : "";
  const folder = typeof req.body?.folder === "string" ? req.body.folder : "";
  const tpl = store.get(templateId);
  if (!tpl) return res.status(404).json({ error: "That template couldn't be found." });
  const noteTitle = (title.trim() || tpl.title || "Untitled note").trim();
  const filled = fillTemplate(tpl.raw, { title: noteTitle });
  const id = store.uniqueId(noteTitle, folder);
  const meta = store.write(id, filled);
  if (aiEnabled(loadConfig())) engine.reindex(loadConfig()).catch(() => {});
  res.json({ note: meta });
});

// ---- Phone access (LAN) ----

// LAN address + whether phone access is on right now.
app.get("/api/lan-info", (_req, res) => {
  const cfg = loadConfig();
  const ip = lanIPv4();
  res.json({
    enabled: cfg.phoneAccess,
    ip,
    url: ip ? `http://${ip}:${PORT}` : null,
    port: PORT,
  });
});

// Live phone-access status: is it enabled, what host is the server actually
// bound to right now, the detected LAN IP, and the reachable URL. Lets the UI
// show a truthful "reachable at http://<lan-ip>:4747" line + troubleshooting.
app.get("/api/phone-status", (_req, res) => {
  const cfg = loadConfig();
  const lanIp = lanIPv4();
  // Only advertise a reachable URL when we're genuinely bound to 0.0.0.0 AND we
  // found a LAN address — otherwise a phone can't actually reach it.
  const reachable = boundHost === "0.0.0.0" && Boolean(lanIp);
  res.json({
    enabled: cfg.phoneAccess,
    boundHost,
    lanIp,
    url: reachable ? `http://${lanIp}:${PORT}` : null,
    port: PORT,
  });
});

// Scannable QR (SVG) for the LAN URL. 404 if no LAN IP is detectable.
app.get("/api/lan-qr", async (_req, res) => {
  const url = lanUrl(PORT);
  if (!url) return res.status(404).json({ error: "No local network address found." });
  try {
    const svg = await qrSvg(url, { size: 220 });
    res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(svg);
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Couldn't draw the QR code." });
  }
});

// ---- Graph ----

app.get("/api/graph", (_req, res) => {
  const cfg = loadConfig();
  const graph = store.buildGraph();
  if (aiEnabled(cfg) && engine.hasEmbeddings) {
    const semantic = engine.semanticEdges(cfg.similarityThreshold, 5);
    // recompute degree including semantic edges for node sizing
    const degree = new Map<string, number>();
    for (const n of graph.nodes) degree.set(n.id, 0);
    for (const e of [...graph.edges, ...semantic]) {
      degree.set(e.source, (degree.get(e.source) || 0) + 1);
      degree.set(e.target, (degree.get(e.target) || 0) + 1);
    }
    for (const n of graph.nodes) n.degree = degree.get(n.id) || 0;
    graph.edges.push(...semantic);
    graph.aiEnabled = true;
  }
  res.json(graph);
});

// ---- Search (lexical always; semantic when AI on) ----

app.get("/api/search", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const cfg = loadConfig();
  if (!q) return res.json({ query: q, results: [], aiEnabled: aiEnabled(cfg) });

  const lexical = store.lexicalSearch(q, 20);
  const results: SearchResult[] = lexical.map((r) => ({
    id: r.id,
    title: r.title,
    type: r.type,
    snippet: r.snippet,
    matchKind: "exact",
    score: r.score,
  }));

  let notice: string | undefined;
  let ai = aiEnabled(cfg);
  if (ai && engine.hasEmbeddings) {
    try {
      const qv = await engine.embedQuery(cfg, q);
      const sem = engine.semanticSearch(qv, 10, 0.55);
      const seen = new Set(results.map((r) => r.id));
      for (const s of sem) {
        if (seen.has(s.id)) continue; // already an exact match
        seen.add(s.id);
        const note = store.get(s.id);
        results.push({
          id: s.id,
          title: s.title,
          type: s.type,
          snippet: note ? note.body.replace(/\s+/g, " ").slice(0, 160) + "…" : "",
          matchKind: "semantic",
          score: s.score,
        });
      }
    } catch (e) {
      if (e instanceof NoKeyError) ai = false;
      else notice = `Word search worked; the AI 'related concepts' step hit a snag: ${(e as Error).message}`;
    }
  } else if (ai && !engine.hasEmbeddings) {
    notice = "Tip: run 'Re-index' in Settings to switch on meaning-based search across your notes.";
  } else if (!ai) {
    notice =
      "Showing exact word matches. Add a free AI key in Settings to also find notes by meaning (e.g. 'money' finding a note about 'finances').";
  }

  // exact matches first (by score), then semantic (by similarity)
  results.sort((a, b) => {
    if (a.matchKind !== b.matchKind) return a.matchKind === "exact" ? -1 : 1;
    return b.score - a.score;
  });
  res.json({ query: q, results, aiEnabled: ai, notice });
});

// ---- Explore (V3 Knowledge Engine — unified search) ----

app.get("/api/explore", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const cfg = loadConfig();
  try {
    const response = await explore(q, cfg, exploreDeps);
    // A search may be the first thing to reveal new notes need entities.
    maybeStartEntities("explore");
    res.json(response);
  } catch (e) {
    // Explore is designed to never hard-fail: even AI errors degrade inside
    // explore(). This catch is a last resort.
    const msg = e instanceof Error ? e.message : String(e);
    res.status(200).json({
      query: q,
      results: [],
      blocks: [],
      entities: [],
      relatedConcepts: [],
      backlinksOfTop: [],
      graph: { nodes: [], edges: [] },
      aiEnabled: aiEnabled(cfg),
      signals: { lexical: true, links: true, semantic: false, entities: false },
      notice: `Search ran into a problem: ${msg}`,
    });
  }
});

// Expand a single node → its neighbourhood subgraph (infinite click-expansion).
app.get("/api/explore/expand", async (req, res) => {
  const id = String(req.query.id || "").trim();
  const depthRaw = Number(req.query.depth);
  const depth = Number.isFinite(depthRaw) ? Math.max(1, Math.min(3, Math.round(depthRaw))) : 1;
  const cfg = loadConfig();
  if (!id) return res.status(400).json({ error: "Which node should I expand?" });
  try {
    const graph = await expandNode(id, cfg, exploreDeps, { depth });
    res.json({ graph, aiEnabled: aiEnabled(cfg) });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    res.status(200).json({ graph: { nodes: [], edges: [] }, aiEnabled: aiEnabled(cfg), notice: msg });
  }
});

// ---- Ask (SSE RAG) ----

app.get("/api/ask", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const cfg = loadConfig();

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  if (!q) {
    send("error", { message: "Ask me something about your notes." });
    return res.end();
  }
  if (!aiEnabled(cfg)) {
    send("notice", { message: friendlyNoKeyMessage() });
    return res.end();
  }
  if (!engine.hasEmbeddings) {
    send("notice", {
      message:
        "Your notes aren't indexed for AI yet. Open Settings and click 'Re-index now', then ask again.",
    });
    return res.end();
  }

  try {
    const qv = await engine.embedQuery(cfg, q);
    const chunks = engine.topChunks(qv, 8);
    const sources = dedupeSources(chunks);
    send("sources", { sources });

    const context = chunks
      .map((c, i) => `[${i + 1}] From "${c.title}"${c.heading ? ` (section: ${c.heading})` : ""}:\n${c.text}`)
      .join("\n\n");

    const messages: ChatMessage[] = [
      {
        role: "system",
        content:
          "You are the user's Second Brain. Answer using ONLY the provided notes. " +
          "Cite sources inline with bracketed numbers like [1], [2] that match the context. " +
          "If the notes don't contain the answer, say so plainly and suggest what to write or capture. " +
          "Be warm, concise, and plain-spoken.",
      },
      { role: "user", content: `My notes:\n\n${context}\n\n---\n\nQuestion: ${q}` },
    ];

    // Pick the first viable provider for streaming. Mid-stream failover is out
    // of scope; but if a provider errors BEFORE its first token we transparently
    // fall to the next one (common when the primary is rate-limited).
    const excluded: import("../shared/types.ts").ProviderId[] = [];
    let streamedAny = false;
    let usedProvider: import("../shared/types.ts").ProviderId | null = null;
    while (true) {
      const { provider, providerId } = router.pickForStream(cfg, "ask", excluded);
      try {
        for await (const chunk of provider.stream(messages)) {
          if (!streamedAny) {
            streamedAny = true;
            usedProvider = providerId;
            // Announce which provider answered as soon as tokens flow.
            send("via", { provider: providerId, label: providerLabel(providerId) });
          }
          send("token", { text: chunk });
        }
        router.noteStreamResult(providerId, true);
        break; // finished cleanly
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        router.noteStreamResult(providerId, false, msg);
        // Only fail over if nothing was sent yet AND another provider remains.
        if (!streamedAny) {
          excluded.push(providerId);
          try {
            router.pickForStream(cfg, "ask", excluded); // probe for a next one
            continue; // retry with the next provider
          } catch {
            throw e; // no provider left → surface the error
          }
        }
        throw e; // already mid-answer — can't silently swap
      }
    }
    send("done", { provider: usedProvider });
    res.end();
  } catch (e) {
    if (e instanceof NoKeyError) send("notice", { message: friendlyNoKeyMessage() });
    else send("error", { message: e instanceof Error ? e.message : String(e) });
    res.end();
  }
});

function dedupeSources(chunks: { id: string; title: string }[]) {
  const seen = new Set<string>();
  const out: { n: number; id: string; title: string }[] = [];
  let n = 1;
  for (const c of chunks) {
    out.push({ n, id: c.id, title: c.title }); // n aligns with [n] in context order
    n++;
    seen.add(c.id);
  }
  return out;
}

// ---- Capture (V6): the Knowledge Object pipeline ----

const captureEngines = { store, engine, entities: entityEngine, router };

/**
 * Resolve the Quick-Capture "Save to project" value into a vault folder.
 *  • undefined      → the default capture space ("Clippings") — for link captures
 *    with no explicit project chosen.
 *  • "" / "Inbox"   → the vault root (Inbox).
 *  • "Clippings"    → the shared Clippings space.
 *  • any project    → that top-level folder (sanitized).
 */
function resolveCaptureFolder(project: string | undefined): string {
  if (project == null) return "Clippings"; // caller didn't specify → default space
  const p = project.trim();
  if (!p || p === "Inbox") return ""; // root
  if (p === "Clippings") return "Clippings";
  return sanitizeFilename(p);
}

/**
 * Append captured markdown onto an existing note, separated by a horizontal rule,
 * via the vault's normal save path (so history + index + graph update). Strips a
 * leading YAML frontmatter block off the capture so we don't inject a second one
 * mid-note. Returns the JSON response body for /api/capture.
 */
function appendCapture(noteId: string, capturedMarkdown: string, warnings: string[], cfg: Settings) {
  const note = store.get(noteId);
  if (!note) return { ok: false, aiEnabled: aiEnabled(cfg), message: "That note couldn't be found to add to." };
  // Drop a leading frontmatter block from the captured markdown (it belongs to a
  // standalone note; here we're appending a body fragment).
  const body = capturedMarkdown.replace(/^---\n[\s\S]*?\n---\n+/, "").trim();
  const base = note.raw.replace(/\s+$/g, "");
  const merged = `${base}\n\n---\n\n${body}\n`;
  const meta = store.write(noteId, merged);
  if (aiEnabled(cfg)) engine.reindex(cfg).catch(() => {});
  return {
    ok: true,
    note: meta,
    suggestedLinks: [] as { noteId: string; title: string; why: string }[],
    appendedTo: meta.id,
    aiEnabled: aiEnabled(cfg),
    warnings,
  };
}

// Unified capture. Body: { source, kind?, captureType?, scope?, selection?,
// title?, output? }. `source` is a URL (kind "url") or raw text (kind
// "paste"/"selection"). Returns { note, suggestedLinks[] } (or { markdown } for
// output:"content"). YouTube URLs still flow through the transcript-first path.
app.options("/api/capture", captureCors);
app.post("/api/capture", captureCors, async (req, res) => {
  if (rejectIfBadToken(req, res)) return;
  const body = req.body || {};
  const rawSource = String(body.source ?? body.url ?? "").trim();
  const kind =
    body.kind === "paste" || body.kind === "selection" || body.kind === "file" || body.kind === "chat"
      ? body.kind
      : "url";
  const captureType = typeof body.captureType === "string" ? (body.captureType as CaptureType) : undefined;
  const selection = typeof body.selection === "string" ? body.selection : undefined;
  const title = typeof body.title === "string" ? body.title : undefined;
  const scope = typeof body.scope === "string" ? body.scope : undefined;
  // Destination controls (Quick Capture): where the capture is filed.
  //  • appendToNoteId → append the structured markdown onto an existing note.
  //  • project        → file the NEW note into this folder ("" / "Inbox" = root;
  //                      unset for a link keeps the default Clippings space).
  // appendToNoteId overrides project (the destination IS the existing note).
  const appendToNoteId =
    typeof body.appendToNoteId === "string" && body.appendToNoteId.trim() ? body.appendToNoteId.trim() : undefined;
  const projectRaw = typeof body.project === "string" ? body.project.trim() : undefined;
  const folder = resolveCaptureFolder(projectRaw);
  // When appending, we need the rendered markdown, not a saved note.
  const output = appendToNoteId ? "content" : body.output === "content" ? "content" : "note";
  // Pre-fetched page content from the browser extension. The extension runs
  // inside the logged-in, fully-rendered page, so this bypasses server-side
  // fetch gating for chats/paywalled articles.
  const suppliedHtml = typeof body.html === "string" && body.html.trim() ? body.html : undefined;
  const suppliedContent =
    typeof body.content === "string" && body.content.trim() ? body.content : undefined;
  const cfg = loadConfig();

  if (!rawSource) {
    return res.status(400).json({ ok: false, message: "Nothing to capture — paste a link or some text." });
  }

  // When appending, the target note must exist before we do any work.
  if (appendToNoteId && !store.has(appendToNoteId)) {
    return res.status(200).json({ ok: false, aiEnabled: aiEnabled(cfg), message: "That note couldn't be found to add to." });
  }

  try {
    // Chat share links (ChatGPT/Claude/Gemini/Perplexity/Grok/DeepSeek) → the
    // Chat Import pipeline. Auto-detected from the URL, or forced via kind:"chat".
    if ((kind === "url" || kind === "chat") && (kind === "chat" || isChatShareUrl(rawSource))) {
      const result = await captureChat(cfg, rawSource, captureEngines, {
        scope,
        output,
        folder,
        suppliedHtml,
        suppliedContent,
      });
      if (appendToNoteId) return res.json(appendCapture(appendToNoteId, result.markdown, result.warnings, cfg));
      if (output === "content") {
        return res.json({ ok: true, title: result.title, markdown: result.markdown, aiEnabled: aiEnabled(cfg), warnings: result.warnings });
      }
      const meta = store.getMeta(result.noteId);
      return res.json({
        ok: true,
        note: meta,
        suggestedLinks: result.suggestedLinks,
        degraded: result.degraded,
        aiEnabled: aiEnabled(cfg),
        warnings: result.warnings,
      });
    }

    // YouTube stays on the transcript-first ingest path (unchanged behaviour),
    // wrapped to the capture response shape.
    if (kind === "url" && isYouTube(rawSource)) {
      const ytOutput = appendToNoteId ? "content" : output;
      const outcome = await ingestYouTube(rawSource, cfg, store, engine, router, { scope, output: ytOutput, folder });
      if (appendToNoteId) return res.json(appendCapture(appendToNoteId, outcome.markdown || "", outcome.warnings, cfg));
      if (output === "content") {
        return res.json({ ok: true, title: outcome.title, markdown: outcome.markdown || "", aiEnabled: aiEnabled(cfg), warnings: outcome.warnings });
      }
      if (aiEnabled(cfg)) engine.reindex(cfg).catch(() => {});
      const meta = store.getMeta(outcome.id);
      return res.json({ ok: true, note: meta, suggestedLinks: [], aiEnabled: aiEnabled(cfg), warnings: outcome.warnings });
    }

    const source =
      kind === "url"
        ? sourceFromUrl(rawSource, selection, title, { content: suppliedContent, html: suppliedHtml })
        : ({ kind, value: rawSource, selection, title, content: suppliedContent, html: suppliedHtml } as const);
    const result = await capture(cfg, source, captureEngines, { captureType, scope, output, folder });

    if (appendToNoteId) return res.json(appendCapture(appendToNoteId, result.markdown, result.warnings, cfg));
    if (output === "content") {
      return res.json({ ok: true, title: result.title, markdown: result.markdown, aiEnabled: aiEnabled(cfg), warnings: result.warnings });
    }
    const meta = store.getMeta(result.noteId);
    res.json({
      ok: true,
      note: meta,
      suggestedLinks: result.suggestedLinks,
      degraded: result.degraded,
      aiEnabled: aiEnabled(cfg),
      warnings: result.warnings,
    });
  } catch (e) {
    if (e instanceof NoKeyError) {
      return res.status(200).json({
        ok: false,
        aiEnabled: false,
        message:
          "Saving a YouTube video needs AI to fetch its transcript. Add a free Gemini key in Settings and try again. (Website links work without a key.)",
      });
    }
    const msg = e instanceof ProviderError ? e.message : e instanceof Error ? e.message : String(e);
    res.status(200).json({ ok: false, aiEnabled: aiEnabled(cfg), message: msg });
  }
});

// Apply approved suggested links → insert [[wikilinks]] into a "Related notes"
// section of the note (via the normal save path, so history/graph update).
app.post("/api/capture/apply-links", (req, res) => {
  const noteId = String(req.body?.noteId || "").trim();
  const targets = Array.isArray(req.body?.targets) ? req.body.targets : [];
  if (!noteId) return res.status(400).json({ ok: false, message: "No note specified." });
  const titles = targets
    .map((t: any) => (typeof t === "string" ? t : t?.title))
    .map((t: any) => String(t || "").trim())
    .filter(Boolean);
  try {
    const out = applyLinks(store, noteId, titles);
    const cfg = loadConfig();
    if (out.added && aiEnabled(cfg)) engine.reindex(cfg).catch(() => {});
    res.json({ ok: true, added: out.added, note: store.getMeta(noteId) });
  } catch (e) {
    const msg = e instanceof ProviderError ? e.message : e instanceof Error ? e.message : String(e);
    res.status(200).json({ ok: false, message: msg });
  }
});

// ---- Ingest (back-compat wrapper → capture pipeline) ----

app.post("/api/ingest", async (req, res) => {
  const url = String(req.body?.url || "").trim();
  const scope = typeof req.body?.scope === "string" ? req.body.scope : undefined;
  const captureType = typeof req.body?.captureType === "string" ? (req.body.captureType as CaptureType) : undefined;
  const output = req.body?.output === "content" ? "content" : "note";
  const cfg = loadConfig();
  if (!/^https?:\/\//i.test(url)) {
    return res.status(400).json({ ok: false, message: "Please paste a full web address starting with http(s)://" });
  }
  try {
    // YouTube keeps its transcript-first path (unchanged response shape).
    if (isYouTube(url)) {
      const outcome = await ingestYouTube(url, cfg, store, engine, router, { scope, output });
      if (output === "content") {
        return res.json({ ok: true, title: outcome.title, markdown: outcome.markdown || "", aiEnabled: aiEnabled(cfg), warnings: outcome.warnings });
      }
      if (aiEnabled(cfg)) engine.reindex(cfg).catch(() => {});
      const meta = store.getMeta(outcome.id);
      return res.json({ ok: true, note: meta, aiEnabled: aiEnabled(cfg), warnings: outcome.warnings });
    }

    // Web links delegate to the capture pipeline. The existing response shape is
    // preserved (ok/note/markdown/warnings); suggestedLinks ride along for callers
    // that want them (the Home capture + editor InsertFromLink ignore extras).
    const result = await capture(cfg, sourceFromUrl(url), captureEngines, { captureType, scope, output });
    if (output === "content") {
      return res.json({ ok: true, title: result.title, markdown: result.markdown, aiEnabled: aiEnabled(cfg), warnings: result.warnings });
    }
    const meta = store.getMeta(result.noteId);
    res.json({ ok: true, note: meta, suggestedLinks: result.suggestedLinks, aiEnabled: aiEnabled(cfg), warnings: result.warnings });
  } catch (e) {
    if (e instanceof NoKeyError) {
      return res.status(200).json({
        ok: false,
        aiEnabled: false,
        message:
          "Saving a YouTube video needs AI to fetch its transcript. Add a free Gemini key in Settings and try again. " +
          "(Website links work without a key.)",
      });
    }
    const msg = e instanceof ProviderError ? e.message : e instanceof Error ? e.message : String(e);
    res.status(200).json({ ok: false, aiEnabled: aiEnabled(cfg), message: msg });
  }
});

// ---- Format (AI structure pass for pasted text / transcripts) ----

app.post("/api/format", async (req, res) => {
  const text = String(req.body?.text || "");
  const kindRaw = String(req.body?.kind || "paste");
  const kind: FormatKind = kindRaw === "transcript" || kindRaw === "clipping" ? kindRaw : "paste";
  if (!text.trim()) {
    return res.status(400).json({ ok: false, message: "There's no text to format." });
  }
  const cfg = loadConfig();
  try {
    const { result: formatted, providerId } = await router.runTask(cfg, "format", (p) =>
      formatText(p, text, kind)
    );
    res.json({ ok: true, aiEnabled: true, formatted, via: providerId, viaLabel: providerLabel(providerId) });
  } catch (e) {
    if (e instanceof NoKeyError) {
      return res.status(200).json({ ok: false, aiEnabled: false, message: friendlyNoKeyMessage() });
    }
    const msg = e instanceof Error ? e.message : String(e);
    res.status(200).json({ ok: false, aiEnabled: true, message: `The AI formatter ran into a problem: ${msg}` });
  }
});

// ---- Transcribe (voice dictation → cleaned text) ----

// Audio arrives base64 in JSON, so this route gets its own generous body limit
// (~25MB) rather than the app-wide 5MB. A 5-min 16kHz mono WAV is ~9.5MB raw,
// ~13MB base64 — comfortably inside.
app.post("/api/transcribe", express.json({ limit: "25mb" }), async (req, res) => {
  const audioBase64 = String(req.body?.audioBase64 || "");
  const mime = String(req.body?.mime || "audio/wav");
  const context = typeof req.body?.context === "string" ? req.body.context : undefined;
  const mode = req.body?.mode === "voice-note" ? "voice-note" : "dictation";
  if (!audioBase64) {
    return res.status(400).json({ ok: false, message: "No audio was received." });
  }
  const cfg = loadConfig();
  try {
    const { result, providerId } = await router.runTask(cfg, "dictate", (p) =>
      p.transcribe(audioBase64, mime, { context, mode })
    );
    if (!result.text.trim()) {
      return res.json({ ok: false, aiEnabled: true, message: "Didn't catch any speech in that recording." });
    }
    res.json({
      ok: true,
      aiEnabled: true,
      text: result.text,
      title: result.title,
      via: providerId,
      viaLabel: providerLabel(providerId),
    });
  } catch (e) {
    if (e instanceof NoKeyError) {
      return res.status(200).json({ ok: false, aiEnabled: false, message: friendlyNoKeyMessage() });
    }
    const msg = e instanceof Error ? e.message : String(e);
    res.status(200).json({ ok: false, aiEnabled: true, message: `The transcriber ran into a problem: ${msg}` });
  }
});

// ---- Settings ----

app.get("/api/settings", (_req, res) => {
  res.json(toSafeSettings(loadConfig()));
});

app.put("/api/settings", (req, res) => {
  const cfg = loadConfig();
  const b = req.body || {};
  if (b.provider === "gemini" || b.provider === "openai") cfg.provider = b.provider;
  if (typeof b.displayName === "string") cfg.displayName = b.displayName;
  if (typeof b.similarityThreshold === "number")
    cfg.similarityThreshold = Math.min(0.95, Math.max(0.4, b.similarityThreshold));
  if (typeof b.vaultPath === "string") cfg.vaultPath = b.vaultPath;
  if (typeof b.includeTemplatesInResults === "boolean") {
    cfg.includeTemplatesInResults = b.includeTemplatesInResults;
    store.setIncludeTemplates(cfg.includeTemplatesInResults);
  }
  let phoneToggled = false;
  if (typeof b.phoneAccess === "boolean" && b.phoneAccess !== cfg.phoneAccess) {
    cfg.phoneAccess = b.phoneAccess;
    phoneToggled = true;
  }
  // Legacy top-level blocks (kept working for older clients).
  if (b.gemini) {
    if (typeof b.gemini.apiKey === "string" && b.gemini.apiKey !== "__unchanged__")
      cfg.providers.gemini.apiKey = b.gemini.apiKey.trim();
    if (typeof b.gemini.chatModel === "string" && b.gemini.chatModel) cfg.providers.gemini.chatModel = b.gemini.chatModel;
    if (typeof b.gemini.embeddingModel === "string" && b.gemini.embeddingModel)
      cfg.providers.gemini.embeddingModel = b.gemini.embeddingModel;
  }
  if (b.openai) {
    if (typeof b.openai.apiKey === "string" && b.openai.apiKey !== "__unchanged__")
      cfg.providers.openai.apiKey = b.openai.apiKey.trim();
    if (typeof b.openai.chatModel === "string" && b.openai.chatModel) cfg.providers.openai.chatModel = b.openai.chatModel;
    if (typeof b.openai.embeddingModel === "string" && b.openai.embeddingModel)
      cfg.providers.openai.embeddingModel = b.openai.embeddingModel;
  }
  // V5: per-provider block (the new UI sends this). Keys are never echoed back;
  // "__unchanged__" leaves the stored key alone.
  if (b.providers && typeof b.providers === "object") {
    for (const id of Object.keys(cfg.providers) as (keyof typeof cfg.providers)[]) {
      const pc = b.providers[id];
      if (!pc || typeof pc !== "object") continue;
      if (typeof pc.apiKey === "string" && pc.apiKey !== "__unchanged__") cfg.providers[id].apiKey = pc.apiKey.trim();
      if (typeof pc.chatModel === "string" && pc.chatModel) cfg.providers[id].chatModel = pc.chatModel;
      if (typeof pc.embeddingModel === "string" && pc.embeddingModel) cfg.providers[id].embeddingModel = pc.embeddingModel;
      if (typeof pc.enabled === "boolean") cfg.providers[id].enabled = pc.enabled;
    }
  }
  // V5: manual routing overrides + auto-route master switch.
  if (b.routing && typeof b.routing === "object") {
    const validIds = new Set(["gemini", "openai", "groq", "cerebras", "openrouter"]);
    for (const task of Object.keys(b.routing)) {
      const arr = b.routing[task];
      if (Array.isArray(arr)) {
        cfg.routing[task as keyof typeof cfg.routing] = arr.filter(
          (x: any): x is import("../shared/types.ts").ProviderId => typeof x === "string" && validIds.has(x)
        );
      }
    }
  }
  if (typeof b.autoRoute === "boolean") cfg.autoRoute = b.autoRoute;
  saveConfig(cfg);
  if (phoneToggled) {
    // Re-bind without a hand-restart: close the current listener and re-open on
    // the address the new flag calls for (0.0.0.0 when ON, localhost when OFF).
    applyBinding(cfg.phoneAccess)
      .then(() => console.log(`[phone] access ${cfg.phoneAccess ? "ON → 0.0.0.0" : "OFF → localhost"}`))
      .catch((e) => console.error("[phone] re-bind failed:", e?.message || e));
  }
  res.json(toSafeSettings(cfg));
});

app.post("/api/settings/test-connection", async (req, res) => {
  const cfg = loadConfig();
  // Allow testing a key the user just typed but hasn't saved. `provider` is a
  // provider id (gemini|openai|groq|cerebras|openrouter); default gemini.
  const b = req.body || {};
  const validIds = ["gemini", "openai", "groq", "cerebras", "openrouter"] as const;
  const id = (validIds as readonly string[]).includes(b.provider) ? (b.provider as (typeof validIds)[number]) : "gemini";
  // Test the typed key if given, else the stored one for that provider.
  if (b.apiKey) cfg.providers[id].apiKey = String(b.apiKey);
  const label = providerLabel(id);
  try {
    const provider = buildProviderById(id, cfg);
    // Gemini/OpenAI verify via a tiny embed; OpenAI-compat has no embeddings, so
    // verify those with a 1-token chat completion instead.
    if (id === "gemini" || id === "openai") {
      const v = await provider.embed(["hello from Second Brain"]);
      if (v[0]?.length) return res.json({ ok: true, message: `Connected. ${label} is ready to go.` });
      return res.json({ ok: false, message: "Got an empty response — double-check the key." });
    }
    const out = await provider.complete([{ role: "user", content: "Reply with the single word: ok" }]);
    if (typeof out === "string") return res.json({ ok: true, message: `Connected. ${label} is ready to go.` });
    res.json({ ok: false, message: "Got an empty response — double-check the key." });
  } catch (e) {
    if (e instanceof NoKeyError) return res.json({ ok: false, message: "Add a key first, then test." });
    res.json({ ok: false, message: `Couldn't connect to ${label}: ${e instanceof Error ? e.message : String(e)}` });
  }
});

// ---- Reindex ----

app.post("/api/reindex", async (_req, res) => {
  const cfg = loadConfig();
  try {
    const stats = await engine.reindex(cfg);
    res.json({ ok: true, ...stats });
  } catch (e) {
    if (e instanceof NoKeyError) {
      return res.json({ ok: false, aiEnabled: false, message: friendlyNoKeyMessage() });
    }
    res.json({ ok: false, aiEnabled: true, message: e instanceof Error ? e.message : String(e) });
  }
});

// ---- Rebuild knowledge index (V3: embeddings + entity extraction) ----
//
// Kicks off both passes. Embeddings run inline (fast, incremental). Entity
// extraction is queued on the QuotaGuard and backfills in the background —
// including auto-resuming after any 429 — so this returns promptly and the UI
// polls /api/status for the progress line.
app.post("/api/reindex-knowledge", async (req, res) => {
  const force = req.body?.force === true;
  try {
    const result = await runKnowledgeSync({ force });
    res.json(result);
  } catch (e) {
    if (e instanceof NoKeyError) {
      return res.json({ ok: false, aiEnabled: false, message: friendlyNoKeyMessage() });
    }
    res.json({ ok: false, aiEnabled: true, message: e instanceof Error ? e.message : String(e) });
  }
});

// ---- NotebookLM export ----

app.post("/api/export/notebooklm", (_req, res) => {
  try {
    const cfg = loadConfig();
    const result = buildNotebookLMExport(store, cfg);
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});

// Open a folder in macOS Finder.
app.post("/api/open-folder", (req, res) => {
  const target = String(req.body?.path || EXPORTS_DIR);
  // Only allow opening within the project's exports dir for safety.
  const resolved = path.resolve(target);
  if (!resolved.startsWith(EXPORTS_DIR)) {
    return res.status(400).json({ ok: false, error: "That folder is outside exports/." });
  }
  exec(`open ${JSON.stringify(resolved)}`, (err) => {
    if (err) return res.status(500).json({ ok: false, error: err.message });
    res.json({ ok: true });
  });
});

// ---- NotebookLM experimental push (Python notebooklm-py) ----

app.get("/api/notebooklm/push-status", (_req, res) => {
  // Report whether the optional Python push path is available. Degrade gracefully.
  exec("python3 --version", (err, stdout) => {
    const version = (stdout || "").trim();
    const m = version.match(/(\d+)\.(\d+)/);
    const major = m ? Number(m[1]) : 0;
    const minor = m ? Number(m[2]) : 0;
    const okVersion = major > 3 || (major === 3 && minor >= 10);
    res.json({
      available: false, // never auto-enabled; requires user setup
      python: version || null,
      pythonOk: okVersion,
      message: okVersion
        ? "Experimental. Google offers no official consumer API for NotebookLM. Direct push uses the community 'notebooklm-py' tool with cookies you paste from your browser. The export bundle above is the reliable path."
        : `Direct push needs Python 3.10+. You have ${version || "an older/unknown Python"}. Use the export bundle above instead — it always works.`,
    });
  });
});

// ---- V7 Intelligence ----
//
// Reports (weekly/monthly), On This Day + resurfacing (both keyless), analysis
// (gaps/contradictions/compare/learning-path), and study (flashcards + SM-2
// review). AI-backed routes degrade to a friendly "add a key" message via
// sendFriendlyAiError; the keyless routes always work.

// Generate a report on demand. Body: { period: "week" | "month" }.
app.post("/api/intel/report", async (req, res) => {
  const cfg = loadConfig();
  const period: ReportPeriod = req.body?.period === "month" ? "month" : "week";
  try {
    const report = await generateReport(period, cfg, { store, router });
    // A new note landed — refresh embeddings/entities in the background.
    if (aiEnabled(cfg)) engine.reindex(cfg).catch(() => {});
    res.json({ ok: true, aiEnabled: true, report });
  } catch (e) {
    sendFriendlyAiError(res, e);
  }
});

// List saved reports (keyless).
app.get("/api/intel/report", (_req, res) => {
  res.json({ ok: true, reports: listReports(store), timestamps: reportTimestamps(store) });
});

// On This Day — pure date math, always keyless.
app.get("/api/intel/on-this-day", (_req, res) => {
  res.json({ ok: true, ...onThisDay(store) });
});

// Resurfacing / forgotten ideas — keyless (embeddings only diversify if present).
app.get("/api/intel/resurface", (req, res) => {
  const minDays = Number(req.query.minDays);
  const limit = Number(req.query.limit);
  const result = resurface(store, engine, {
    minDays: Number.isFinite(minDays) ? minDays : undefined,
    limit: Number.isFinite(limit) ? limit : undefined,
  });
  res.json({ ok: true, ...result });
});

// Analysis: gaps | contradictions | compare | learning-path.
app.post("/api/intel/analyze", async (req, res) => {
  const cfg = loadConfig();
  const kind = String(req.body?.kind || "") as AnalysisKind;
  if (!["gaps", "contradictions", "compare", "learning-path"].includes(kind)) {
    return res.status(400).json({ ok: false, error: "kind must be gaps, contradictions, compare, or learning-path." });
  }
  const target = req.body?.target;
  if (target == null || (Array.isArray(target) && target.length === 0) || (typeof target === "string" && !target.trim())) {
    return res.status(400).json({ ok: false, error: "A target (topic, note id, or list) is required." });
  }
  try {
    const result = await analyze(kind, target, cfg, { store, embeddings: engine, router });
    res.json({ ok: true, aiEnabled: true, ...result });
  } catch (e) {
    sendFriendlyAiError(res, e);
  }
});

// Flashcard generation. Body: { noteId } or { topic }.
app.post("/api/intel/flashcards", async (req, res) => {
  const cfg = loadConfig();
  const noteId = req.body?.noteId ? String(req.body.noteId) : undefined;
  const topic = req.body?.topic ? String(req.body.topic) : undefined;
  if (!noteId && !topic) {
    return res.status(400).json({ ok: false, error: "Provide a noteId or a topic." });
  }
  try {
    const result = await generateFlashcards(cfg, { store, router }, { noteId, topic });
    res.json({ ok: true, aiEnabled: true, ...result });
  } catch (e) {
    sendFriendlyAiError(res, e);
  }
});

// Quiz generation (ephemeral). Body: { noteId } or { topic }.
app.post("/api/intel/quiz", async (req, res) => {
  const cfg = loadConfig();
  const noteId = req.body?.noteId ? String(req.body.noteId) : undefined;
  const topic = req.body?.topic ? String(req.body.topic) : undefined;
  if (!noteId && !topic) {
    return res.status(400).json({ ok: false, error: "Provide a noteId or a topic." });
  }
  try {
    const result = await generateQuiz(cfg, { store, router }, { noteId, topic });
    res.json({ ok: true, aiEnabled: true, ...result });
  } catch (e) {
    sendFriendlyAiError(res, e);
  }
});

// Study: due cards (keyless). Optional ?noteId= to list a note's cards.
app.get("/api/intel/study/due", (req, res) => {
  const noteId = req.query.noteId ? String(req.query.noteId) : "";
  const cards = noteId ? cardsForNote(noteId) : dueCards();
  res.json({ ok: true, cards, stats: studyStats() });
});

// Study: grade a card (keyless). Body: { id, grade }.
app.post("/api/intel/study/grade", (req, res) => {
  const id = String(req.body?.id || "");
  const grade = req.body?.grade as Grade;
  if (!id) return res.status(400).json({ ok: false, error: "A card id is required." });
  try {
    const { card } = gradeCard(id, grade);
    res.json({ ok: true, card, stats: studyStats() });
  } catch (e) {
    res.status(404).json({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});

// ---- V7-P4 Encyclopedia ----
//
// Self-maintaining per-entity pages in `Encyclopedia/`. The list + status are
// keyless (read notes + cache). Rebuild queues generation via the router's
// "encyclopedia" task; with no key it degrades to a friendly "add a key".

// Queue (re)generation of stale pages. Body: { force?, entity? }.
//  • { entity } → generate/refresh that ONE entity's page synchronously.
//  • else       → queue all stale pages (background) and return counts.
app.post("/api/intel/encyclopedia/rebuild", async (req, res) => {
  const cfg = loadConfig();
  const entity = req.body?.entity ? String(req.body.entity) : "";
  const force = req.body?.force === true;
  try {
    if (entity) {
      const page = await encyclopedia.generateForEntity(cfg, entity);
      if (aiEnabled(cfg)) engine.reindex(cfg).catch(() => {});
      return res.json({ ok: true, aiEnabled: true, page });
    }
    const { queued } = encyclopedia.rebuild(cfg, { force });
    res.json({ ok: true, aiEnabled: true, queued, status: encyclopedia.status() });
  } catch (e) {
    sendFriendlyAiError(res, e);
  }
});

// List saved encyclopedia pages (keyless). Optional ?entity= → the page id for
// one entity, if it exists (for entity-chip "Open encyclopedia page").
app.get("/api/intel/encyclopedia", (req, res) => {
  const entity = req.query.entity ? String(req.query.entity) : "";
  if (entity) {
    return res.json({ ok: true, pageId: encyclopedia.pageIdForEntity(entity) });
  }
  res.json({ ok: true, pages: encyclopedia.list(), status: encyclopedia.status() });
});

// ---- V8-P1 Databases (deterministic, keyless) ----
//
// Property index over all frontmatter, Markdown-native views (Bases/*.base.md),
// a query engine that runs a view → rows, and a surgical single-property write.

// The property index: {key, type, count, sampleValues} across the vault.
app.get("/api/db/properties", (_req, res) => {
  res.json({ ok: true, properties: db.properties() });
});

// List saved views, or create a new one. Body (POST): a ViewConfig.
app.get("/api/db/views", (_req, res) => {
  res.json({ ok: true, views: db.listViews() });
});
app.post("/api/db/views", (req, res) => {
  try {
    const { id, config } = db.saveView(req.body || {});
    res.json({ ok: true, id, config });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

// Read a view's config AND run it (config + rows in one call).
app.get(/^\/api\/db\/views\/(.+)$/, (req, res) => {
  const id = decodeURIComponent(String((req.params as Record<string, string>)[0] || ""));
  const config = db.readViewConfig(id);
  if (!config) return res.status(404).json({ error: "View not found." });
  try {
    const result = db.runView(id);
    res.json({ ok: true, id, config, ...result });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

// Update a view's config (rewrites its .base.md). Body: a ViewConfig.
app.put(/^\/api\/db\/views\/(.+)$/, (req, res) => {
  const id = decodeURIComponent(String((req.params as Record<string, string>)[0] || ""));
  if (!db.readViewConfig(id)) return res.status(404).json({ error: "View not found." });
  try {
    const saved = db.saveView(req.body || {}, id);
    res.json({ ok: true, id: saved.id, config: saved.config });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

// Delete a view.
app.delete(/^\/api\/db\/views\/(.+)$/, (req, res) => {
  const id = decodeURIComponent(String((req.params as Record<string, string>)[0] || ""));
  const ok = db.deleteView(id);
  if (!ok) return res.status(404).json({ error: "View not found." });
  res.json({ ok: true });
});

// Run a view explicitly (same result as the GET, kept for the API surface).
app.post(/^\/api\/db\/views\/(.+)\/run$/, (req, res) => {
  const id = decodeURIComponent(String((req.params as Record<string, string>)[0] || ""));
  if (!db.readViewConfig(id)) return res.status(404).json({ error: "View not found." });
  try {
    res.json({ ok: true, id, ...db.runView(id) });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

// Surgically set ONE frontmatter property on a note. Body: { key, value }.
// Only that key changes; body + other frontmatter stay byte-identical.
app.patch("/api/notes/*/property", (req, res) => {
  const id = wildcard(req).replace(/\/property$/, "");
  if (!store.has(id)) return res.status(404).json({ error: "Note not found." });
  const key = String(req.body?.key ?? "").trim();
  if (!key) return res.status(400).json({ error: "A property key is required." });
  const value = req.body?.value;
  try {
    const meta = db.setNoteProperty(id, key, value);
    if (aiEnabled(loadConfig()) && engine.hasEmbeddings) engine.reindex(loadConfig()).catch(() => {});
    res.json({ ok: true, note: meta, properties: db.noteProperties(id) });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

// ---- Status ----

app.get("/api/status", (_req, res) => {
  const cfg = loadConfig();
  res.json({
    ok: true,
    vaultPath: store.vaultPath,
    noteCount: store.count(),
    aiEnabled: aiEnabled(cfg),
    provider: cfg.provider,
    embeddings: {
      indexed: engine.indexedCount,
      hasEmbeddings: engine.hasEmbeddings,
      reindexing: engine.reindexing,
      lastRun: engine.lastRun,
      lastError: engine.lastError,
    },
    entities: entityEngine.status(cfg),
    // V5 multi-provider: the usable chain (for the Shell pill "Gemini +N backups")
    // and per-provider rolling usage (for the Settings cards).
    ai: {
      autoRoute: cfg.autoRoute,
      chain: usableProviders(cfg), // ordered by config key order
      usage: router.usageSnapshot(),
    },
    transcripts: {
      ytDlp: ytDlpVer, // version string when bundled, else null
      // Gemini can read videos natively only if it's enabled + keyed.
      provider: usableProviders(cfg).includes("gemini") ? "gemini" : cfg.provider,
    },
    autoSync: {
      intervalHours: AUTO_SYNC_HOURS,
      lastSync, // ISO of the last completed auto-sync, or null
      nextSync, // ISO of the next scheduled tick, or null
    },
    // V7 Intelligence: latest report timestamps + due-card count for Insights.
    intel: {
      reports: reportTimestamps(store),
      study: studyStats(),
      encyclopedia: encyclopedia.status(),
    },
    displayName: cfg.displayName,
  });
});

// ---- Serve built frontend (production) ----

if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/")) return next();
    res.sendFile(path.join(DIST_DIR, "index.html"));
  });
}

// ---- Auto-sync every 3 hours ----
//
// Keeps the knowledge index (embeddings + entities) fresh with no user action.
// One run ~30s after boot, then every AUTO_SYNC_HOURS. Cheap on unchanged
// vaults: the incremental hash cache means already-indexed notes cost nothing.
const AUTO_SYNC_HOURS = 3;
const AUTO_SYNC_MS = AUTO_SYNC_HOURS * 60 * 60 * 1000;

async function autoSyncTick(reason: string) {
  const cfg = loadConfig();
  if (!aiEnabled(cfg)) return; // no key → nothing to do (guarded silently)
  try {
    const result = await runKnowledgeSync();
    if (result.skipped) {
      console.log(`[auto-sync] ${reason}: skipped — ${result.skipped}`);
    } else if (result.ok) {
      lastSync = new Date().toISOString();
      const embedded = result.embeddings?.embedded ?? 0;
      const queued = result.entities?.queued ?? 0;
      console.log(
        `[auto-sync] ${reason}: embedded ${embedded} note(s), queued ${queued} for entity extraction`
      );
    }
  } catch (e) {
    console.log(`[auto-sync] ${reason}: error — ${e instanceof Error ? e.message : String(e)}`);
  }
  // V7-P4: after the entity index refreshes, queue any stale encyclopedia pages.
  // Own QuotaGuard lane; unchanged entities are skipped via the source hash.
  maybeRefreshEncyclopedia(reason);
  // V7: piggyback the scheduled intelligence reports on the same tick. Cheap,
  // guarded, and never blocks the sync above.
  await maybeGenerateScheduledReports(reason);
}

// ---- V7 scheduled reports ---------------------------------------------------
//
// A weekly report auto-generates on Sunday evening, a monthly one at month-end
// (the last day of the month, evening). Both are:
//   • only attempted when AI is enabled,
//   • guarded so a period that already has a report is skipped (no double-gen),
//   • best-effort — any failure is logged, never thrown, never blocks the tick.
// This rides the existing 3h auto-sync loop, so a given evening's tick will
// catch the window without a dedicated timer.

function isSundayEvening(d: Date): boolean {
  return d.getDay() === 0 && d.getHours() >= 18; // Sunday, 6pm+
}

function isMonthEndEvening(d: Date): boolean {
  const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
  const isLastDay = tomorrow.getMonth() !== d.getMonth();
  return isLastDay && d.getHours() >= 18; // last day of month, 6pm+
}

async function maybeGenerateScheduledReports(reason: string) {
  const cfg = loadConfig();
  if (!aiEnabled(cfg)) return;
  const now = new Date();
  const jobs: ReportPeriod[] = [];
  if (isSundayEvening(now) && !reportExists(store, "week", now)) jobs.push("week");
  if (isMonthEndEvening(now) && !reportExists(store, "month", now)) jobs.push("month");
  for (const period of jobs) {
    try {
      const report = await generateReport(period, cfg, { store, router }, now);
      console.log(`[intel] ${reason}: generated ${period}ly report "${report.label}" → ${report.id}`);
    } catch (e) {
      console.log(`[intel] ${reason}: ${period}ly report skipped — ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

function startAutoSync() {
  if (autoSyncTimer) return; // already scheduled
  console.log(`[auto-sync] scheduled every ${AUTO_SYNC_HOURS}h (first run in ~30s)`);
  // Kick off one run shortly after boot so a fresh start reconciles quickly.
  setTimeout(() => void autoSyncTick("boot"), 30_000);
  nextSync = new Date(Date.now() + AUTO_SYNC_MS).toISOString();
  autoSyncTimer = setInterval(() => {
    nextSync = new Date(Date.now() + AUTO_SYNC_MS).toISOString();
    void autoSyncTick("3h tick");
  }, AUTO_SYNC_MS);
  // Don't keep the process alive solely for the timer.
  if (typeof autoSyncTimer.unref === "function") autoSyncTimer.unref();
}
startAutoSync();

// The listener is re-bindable so the phone-access toggle can take effect without
// a hand-restart. OFF → 127.0.0.1 (this Mac only). ON → 0.0.0.0 (same-wifi
// phones). Binding 0.0.0.0 only ever happens behind the OFF-by-default flag.
import type { Server } from "node:http";
let httpServer: Server | null = null;

function listenOn(host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const srv = app.listen(PORT, host, () => {
      httpServer = srv;
      boundHost = host;
      const where = host === "0.0.0.0" ? "your Mac + phones on this wifi" : "this Mac only";
      console.log(`\n  Second Brain is running → http://localhost:${PORT}  (${where})`);
      const lan = lanUrl(PORT);
      if (host === "0.0.0.0" && lan) console.log(`  On your phone: ${lan}`);
      console.log(`  Vault: ${store.vaultPath}`);
      console.log(`  Notes indexed: ${store.count()}`);
      console.log(`  AI: ${aiEnabled(cfg0) ? "on (" + cfg0.provider + ")" : "off (add a key in Settings)"}\n`);
      resolve();
    });
    srv.on("error", reject);
  });
}

/** Switch the bind address at runtime (used by the phone-access toggle). */
async function applyBinding(phoneOn: boolean): Promise<void> {
  const host = phoneOn ? "0.0.0.0" : "127.0.0.1";
  if (httpServer) {
    await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    httpServer = null;
  }
  await listenOn(host);
}

// Boot with whatever the persisted flag says (defaults OFF → localhost).
void applyBinding(cfg0.phoneAccess);
