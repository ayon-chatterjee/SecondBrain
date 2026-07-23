import type {
  Note,
  NoteMeta,
  GraphData,
  SearchResponse,
  SafeSettings,
  IngestResult,
  ExploreResponse,
  ExploreGraph,
} from "../../shared/types";

// V7-P3 shared client shapes.
export interface StudyCard {
  id: string;
  q: string;
  a: string;
  source?: string;
  sourceLabel?: string;
  ease?: number;
  interval?: number;
  repetitions?: number;
  due?: string;
  lastReviewed?: string | null;
}
export type AnalysisKind = "gaps" | "contradictions" | "compare" | "learning-path";

// V8-P1 database client shapes (mirror server/db.ts).
export type PropertyType =
  | "text"
  | "number"
  | "date"
  | "select"
  | "checkbox"
  | "list"
  | "link";
export interface PropertyInfo {
  key: string;
  type: PropertyType;
  count: number;
  sampleValues: string[];
}
export type ViewType = "table" | "gallery" | "kanban" | "calendar" | "timeline";
export interface PropertyPredicate {
  key: string;
  op: "=" | "!=" | ">" | ">=" | "<" | "<=" | "contains" | "exists" | "empty" | "within";
  value?: string | number | boolean;
}
export interface ViewConfig {
  name: string;
  source: { folders?: string[]; tags?: string[]; predicates?: PropertyPredicate[] };
  columns: string[];
  sort?: { key: string; dir: "asc" | "desc" };
  group?: string;
  viewType: ViewType;
}
export interface ViewSummary {
  id: string;
  name: string;
  viewType: ViewType;
}
export interface ViewRow {
  noteId: string;
  title: string;
  cells: Record<string, unknown>;
}
export interface ViewRunResult {
  id: string;
  config: ViewConfig;
  columns: string[];
  rows: ViewRow[];
  groups?: { key: string; rows: ViewRow[] }[];
}

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      msg = body.error || msg;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return res.json();
}

export const api = {
  async status() {
    return j<any>(await fetch("/api/status"));
  },
  async listNotes() {
    return j<{ notes: NoteMeta[]; count: number }>(await fetch("/api/notes"));
  },
  async getNote(id: string) {
    return j<Note>(await fetch(`/api/notes/${encodeURIComponent(id)}`));
  },
  async createNote(input: { title: string; body?: string; folder?: string }) {
    return j<{ note: NoteMeta }>(
      await fetch("/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    );
  },
  // Append a fragment to an existing note (Quick Capture "add to a note").
  async appendToNote(id: string, body: string) {
    return j<{ note: NoteMeta }>(
      await fetch(`/api/notes/${encodeURIComponent(id)}/append`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      })
    );
  },
  // ---- Daily notes ----
  async daily(date?: string) {
    const q = date ? `?date=${encodeURIComponent(date)}` : "";
    return j<{ id: string; date: string; created: boolean }>(await fetch(`/api/daily${q}`));
  },
  async dailyDates() {
    return j<{ dates: string[]; today: string }>(await fetch("/api/daily/dates"));
  },
  // ---- Templates ----
  async templates() {
    return j<{ templates: { id: string; title: string }[] }>(await fetch("/api/templates"));
  },
  async createFromTemplate(input: { templateId: string; title?: string; folder?: string }) {
    return j<{ note: NoteMeta }>(
      await fetch("/api/notes/from-template", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    );
  },
  // ---- Phone access (LAN) ----
  async lanInfo() {
    return j<{ enabled: boolean; ip: string | null; url: string | null; port: number }>(
      await fetch("/api/lan-info")
    );
  },
  async phoneStatus() {
    return j<{
      enabled: boolean;
      boundHost: string;
      lanIp: string | null;
      url: string | null;
      port: number;
    }>(await fetch("/api/phone-status"));
  },
  async saveNote(id: string, body: string) {
    return j<{ note: NoteMeta }>(
      await fetch(`/api/notes/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      })
    );
  },
  async saveRaw(id: string, raw: string) {
    return j<{ note: NoteMeta }>(
      await fetch(`/api/notes/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ raw }),
      })
    );
  },
  async renameNote(id: string, title: string) {
    return j<{ note: NoteMeta }>(
      await fetch(`/api/notes/${encodeURIComponent(id)}/rename`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      })
    );
  },
  async deleteNote(id: string) {
    return j<{ ok: boolean }>(
      await fetch(`/api/notes/${encodeURIComponent(id)}`, { method: "DELETE" })
    );
  },
  async bulkDeleteNotes(ids: string[]) {
    return j<{ ok: boolean; deleted: number; failed: number; failedIds: string[] }>(
      await fetch("/api/notes/bulk-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      })
    );
  },
  async moveNote(id: string, folder: string) {
    return j<{ note: NoteMeta }>(
      await fetch(`/api/notes/${encodeURIComponent(id)}/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folder }),
      })
    );
  },
  async projects() {
    return j<{ projects: { name: string; count: number; isInbox: boolean }[] }>(
      await fetch("/api/projects")
    );
  },
  async createProject(name: string) {
    return j<{ ok: boolean; name: string }>(
      await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      })
    );
  },
  async linkSuggest(q: string) {
    return j<{ suggestions: { id: string; title: string; type: string }[] }>(
      await fetch(`/api/link-suggest?q=${encodeURIComponent(q)}`)
    );
  },
  async graph() {
    return j<GraphData>(await fetch("/api/graph"));
  },
  async search(q: string) {
    return j<SearchResponse>(await fetch(`/api/search?q=${encodeURIComponent(q)}`));
  },
  async explore(q: string, signal?: AbortSignal) {
    return j<ExploreResponse>(await fetch(`/api/explore?q=${encodeURIComponent(q)}`, { signal }));
  },
  async expand(id: string, depth = 1) {
    return j<{ graph: ExploreGraph; aiEnabled: boolean; notice?: string }>(
      await fetch(`/api/explore/expand?id=${encodeURIComponent(id)}&depth=${depth}`)
    );
  },
  async reindexKnowledge(force = false) {
    return j<{
      ok: boolean;
      aiEnabled: boolean;
      message?: string;
      embeddings?: { embedded: number; reused: number; notes: number } | null;
      entities?: { queued: number };
    }>(
      await fetch("/api/reindex-knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force }),
      })
    );
  },
  async ingest(url: string, opts?: { scope?: string }) {
    return j<IngestResult>(
      await fetch("/api/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, scope: opts?.scope }),
      })
    );
  },
  // V6 unified capture → { note, suggestedLinks[] }. `source` is a URL or text.
  // `project` files the new note into a folder ("" / "Inbox" = root). When
  // `appendToNoteId` is set, the capture is appended onto that existing note.
  async capture(
    source: string,
    opts?: {
      kind?: "url" | "paste" | "selection";
      captureType?: string;
      scope?: string;
      selection?: string;
      title?: string;
      project?: string;
      appendToNoteId?: string;
    }
  ) {
    return j<{
      ok: boolean;
      note?: NoteMeta;
      suggestedLinks?: { noteId: string; title: string; why: string }[];
      degraded?: boolean;
      appendedTo?: string;
      aiEnabled: boolean;
      warnings?: string[];
      message?: string;
    }>(
      await fetch("/api/capture", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source, ...opts }),
      })
    );
  },
  // Apply approved suggested links → [[wikilinks]] in a "Related notes" section.
  async applyLinks(noteId: string, targets: { title: string }[]) {
    return j<{ ok: boolean; added?: number; note?: NoteMeta; message?: string }>(
      await fetch("/api/capture/apply-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ noteId, targets }),
      })
    );
  },
  // Ingest a link to raw markdown WITHOUT saving a note — for insert-at-cursor.
  async ingestContent(url: string, opts?: { scope?: string }) {
    return j<{
      ok: boolean;
      title?: string;
      markdown?: string;
      aiEnabled: boolean;
      warnings?: string[];
      message?: string;
    }>(
      await fetch("/api/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, scope: opts?.scope, output: "content" }),
      })
    );
  },
  async format(text: string, kind: "paste" | "transcript" | "clipping" = "paste") {
    return j<{ ok: boolean; aiEnabled: boolean; formatted?: string; message?: string; via?: string; viaLabel?: string }>(
      await fetch("/api/format", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, kind }),
      })
    );
  },
  async transcribe(input: {
    audioBase64: string;
    mime: string;
    context?: string;
    mode?: "dictation" | "voice-note";
  }) {
    return j<{
      ok: boolean;
      aiEnabled: boolean;
      text?: string;
      title?: string;
      message?: string;
      via?: string;
      viaLabel?: string;
    }>(
      await fetch("/api/transcribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    );
  },
  async settings() {
    return j<SafeSettings>(await fetch("/api/settings"));
  },
  async saveSettings(patch: any) {
    return j<SafeSettings>(
      await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      })
    );
  },
  async testConnection(input: { provider: string; apiKey?: string }) {
    return j<{ ok: boolean; message: string }>(
      await fetch("/api/settings/test-connection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    );
  },
  async reindex() {
    return j<{ ok: boolean; message?: string; embedded?: number; reused?: number; notes?: number }>(
      await fetch("/api/reindex", { method: "POST" })
    );
  },
  async exportNotebookLM() {
    return j<{ ok: boolean; folder: string; files: string[]; noteCount: number; fileCount: number }>(
      await fetch("/api/export/notebooklm", { method: "POST" })
    );
  },
  async openFolder(path: string) {
    return j<{ ok: boolean }>(
      await fetch("/api/open-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
      })
    );
  },
  async pushStatus() {
    return j<{ available: boolean; python: string | null; pythonOk: boolean; message: string }>(
      await fetch("/api/notebooklm/push-status")
    );
  },
  // ---- Attachments (image paste/drag) ----
  async uploadAttachment(input: { dataBase64: string; mime?: string; name?: string }) {
    return j<{ ok: boolean; markdown: string; relPath: string; filename: string; isImage: boolean; bytes: number }>(
      await fetch("/api/attachments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    );
  },
  // ---- File history ----
  async history(id: string) {
    return j<{ entries: { ts: number; iso: string; bytes: number; preview: string }[] }>(
      await fetch(`/api/notes/${encodeURIComponent(id)}/history`)
    );
  },
  async historyEntry(id: string, ts: number) {
    return j<{ ts: number; content: string }>(
      await fetch(`/api/notes/${encodeURIComponent(id)}/history/${ts}`)
    );
  },
  async restoreHistory(id: string, ts: number) {
    return j<{ note: NoteMeta }>(
      await fetch(`/api/notes/${encodeURIComponent(id)}/history/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ts }),
      })
    );
  },
  // ---- V7 Intelligence / Insights ----
  // Generate a weekly or monthly report on demand → saves a note.
  async intelReport(period: "week" | "month") {
    return j<{
      ok: boolean;
      aiEnabled?: boolean;
      report?: {
        id: string;
        period: "week" | "month";
        slug: string;
        label: string;
        noteCount: number;
        content: {
          themes: string[];
          workedOn: string[];
          decisions: string[];
          achievements: string[];
          learned: string[];
          openQuestions: string[];
          keyNoteLinks: { id: string; title: string }[];
        };
        via?: string;
      };
      error?: string;
      degraded?: boolean;
    }>(
      await fetch("/api/intel/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ period }),
      })
    );
  },
  // List saved reports (keyless).
  async intelReports() {
    return j<{
      ok: boolean;
      reports: {
        id: string;
        title: string;
        period: "week" | "month" | "unknown";
        slug: string;
        created?: string;
        modified?: string;
      }[];
      timestamps: { week: string | null; month: string | null };
    }>(await fetch("/api/intel/report"));
  },
  // On This Day — keyless date math.
  async onThisDay() {
    return j<{
      ok: boolean;
      today: string;
      groups: {
        bucket: "years" | "months" | "weeks";
        label: string;
        notes: {
          id: string;
          title: string;
          folder: string;
          date: string;
          daysAgo: number;
          ago: string;
          matched: "created" | "modified";
        }[];
      }[];
      count: number;
    }>(await fetch("/api/intel/on-this-day"));
  },
  // Forgotten ideas — keyless resurfacing.
  async resurface(opts?: { minDays?: number; limit?: number }) {
    const q = new URLSearchParams();
    if (opts?.minDays != null) q.set("minDays", String(opts.minDays));
    if (opts?.limit != null) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return j<{
      ok: boolean;
      notes: {
        id: string;
        title: string;
        folder: string;
        modified?: string;
        daysSinceTouched: number;
        centrality: number;
        why: string;
      }[];
      usedEmbeddings: boolean;
    }>(await fetch(`/api/intel/resurface${qs ? `?${qs}` : ""}`));
  },
  // Due cards count / list (keyless).
  async studyDue(noteId?: string) {
    const qs = noteId ? `?noteId=${encodeURIComponent(noteId)}` : "";
    return j<{
      ok: boolean;
      cards: StudyCard[];
      stats: { total: number; due: number };
    }>(await fetch(`/api/intel/study/due${qs}`));
  },
  // Grade a card (keyless SM-2). grade ∈ again|hard|good|easy.
  async gradeCard(id: string, grade: "again" | "hard" | "good" | "easy") {
    return j<{ ok: boolean; card: StudyCard; stats: { total: number; due: number } }>(
      await fetch("/api/intel/study/grade", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, grade }),
      })
    );
  },
  // Generate + persist flashcards for a note (or topic). Needs an AI key.
  async makeFlashcards(input: { noteId?: string; topic?: string }) {
    return j<{
      ok: boolean;
      aiEnabled?: boolean;
      added?: number;
      duplicates?: number;
      cards?: StudyCard[];
      via?: string;
      notice?: string;
      error?: string;
      degraded?: boolean;
    }>(
      await fetch("/api/intel/flashcards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    );
  },
  // Generate an (ephemeral) multiple-choice quiz. Needs an AI key.
  async quiz(input: { noteId?: string; topic?: string }) {
    return j<{
      ok: boolean;
      aiEnabled?: boolean;
      questions?: { q: string; choices: string[]; answerIndex: number }[];
      via?: string;
      notice?: string;
      error?: string;
      degraded?: boolean;
    }>(
      await fetch("/api/intel/quiz", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    );
  },
  // Per-note / topic analysis. kind ∈ gaps|contradictions|compare|learning-path.
  // target: a note id / topic string, or (for compare) an array of 2+ ids/topics.
  async analyze(kind: AnalysisKind, target: string | string[]) {
    return j<{
      ok: boolean;
      aiEnabled?: boolean;
      kind?: AnalysisKind;
      target?: string | string[];
      data?: any;
      contextNotes?: { id: string; title: string }[];
      via?: string;
      notice?: string;
      error?: string;
      degraded?: boolean;
    }>(
      await fetch("/api/intel/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, target }),
      })
    );
  },
  // ---- V7-P4 Encyclopedia ----
  // List saved encyclopedia pages + status counts (keyless).
  async encyclopedia() {
    return j<{
      ok: boolean;
      pages: {
        id: string;
        title: string;
        entity: string;
        entityType: string;
        updated?: string;
        mentionCount?: number;
      }[];
      status: {
        total: number;
        generated: number;
        stale: number;
        running: boolean;
        pausedForQuota: boolean;
        pausedUntil?: number | null;
        lastError?: string | null;
      };
    }>(await fetch("/api/intel/encyclopedia"));
  },
  // The encyclopedia note id for one entity, if a page exists (keyless).
  async encyclopediaPageFor(entity: string) {
    return j<{ ok: boolean; pageId: string | null }>(
      await fetch(`/api/intel/encyclopedia?entity=${encodeURIComponent(entity)}`)
    );
  },
  // Queue (re)generation of stale pages, or generate ONE entity's page now.
  async rebuildEncyclopedia(opts?: { entity?: string; force?: boolean }) {
    return j<{
      ok: boolean;
      aiEnabled?: boolean;
      queued?: number;
      page?: { id: string; entity: string; entityType: string };
      status?: { total: number; generated: number; stale: number };
      notice?: string;
      error?: string;
    }>(
      await fetch("/api/intel/encyclopedia/rebuild", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(opts || {}),
      })
    );
  },
  // ---- Unlinked mentions ----
  async unlinkedMentions(id: string) {
    return j<{ mentions: { id: string; title: string; context: string }[] }>(
      await fetch(`/api/notes/${encodeURIComponent(id)}/unlinked-mentions`)
    );
  },
  async linkMention(id: string, sourceId: string) {
    return j<{ ok: boolean }>(
      await fetch(`/api/notes/${encodeURIComponent(id)}/link-mention`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceId }),
      })
    );
  },
  // ---- V8-P1 Databases (deterministic, keyless) ----
  // The property index across all note frontmatter.
  async dbProperties() {
    return j<{ ok: boolean; properties: PropertyInfo[] }>(await fetch("/api/db/properties"));
  },
  // List saved views (Bases/*.base.md).
  async dbViews() {
    return j<{ ok: boolean; views: ViewSummary[] }>(await fetch("/api/db/views"));
  },
  // Read one view's config + run it → rows (config + rows in one call).
  async dbView(id: string) {
    return j<ViewRunResult & { ok: boolean }>(
      await fetch(`/api/db/views/${encodeURIComponent(id)}`)
    );
  },
  // Create (no id) or update (with id) a view. Returns its id + normalized config.
  async saveView(config: ViewConfig, id?: string) {
    const url = id ? `/api/db/views/${encodeURIComponent(id)}` : "/api/db/views";
    return j<{ ok: boolean; id: string; config: ViewConfig }>(
      await fetch(url, {
        method: id ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      })
    );
  },
  async deleteView(id: string) {
    return j<{ ok: boolean }>(
      await fetch(`/api/db/views/${encodeURIComponent(id)}`, { method: "DELETE" })
    );
  },
  // Surgically set a single frontmatter property on a note (only that key changes).
  async setNoteProperty(id: string, key: string, value: unknown) {
    return j<{ ok: boolean; note: NoteMeta; properties: Record<string, unknown> }>(
      await fetch(`/api/notes/${encodeURIComponent(id)}/property`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, value }),
      })
    );
  },
};
