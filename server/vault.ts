import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import MiniSearch from "minisearch";
import chokidar from "chokidar";
import type {
  Note,
  NoteMeta,
  NoteType,
  BacklinkRef,
  GraphData,
  GraphNode,
  GraphEdge,
} from "../shared/types.ts";
import {
  extractWikilinks,
  extractMarkdownNoteLinks,
  deriveTitle,
  normalizeName,
  countWords,
  snippetAround,
  chunkByHeading,
} from "./markdown.ts";
import { snapshotBeforeWrite } from "./history.ts";
import { DAILY_DIR } from "./daily.ts";

interface IndexedNote {
  meta: NoteMeta;
  body: string;
  raw: string;
  frontmatter: Record<string, unknown>;
}

/** A lexical hit from a search: id + relevance + snippet. */
export interface LexicalHit {
  id: string;
  title: string;
  type: NoteType;
  score: number;
  snippet: string;
}

/** A chunk ("block") hit from the chunk-level lexical index. */
export interface BlockHit {
  noteId: string;
  title: string;
  heading: string;
  excerpt: string;
  score: number;
}

/**
 * VaultStore: in-memory index over the vault's .md files.
 * Files are the source of truth; this is a rebuildable cache.
 */
/** Top-level folder holding note templates. Excluded from search/graph by default. */
export const TEMPLATES_DIR = "Templates";

export class VaultStore {
  private dir: string;
  private notes = new Map<string, IndexedNote>(); // id -> note
  private nameIndex = new Map<string, string>(); // normalized name/path -> id
  private mini: MiniSearch;
  private chunkMini: MiniSearch; // chunk-level index → "blocks" search
  private chunkStore = new Map<string, { noteId: string; title: string; heading: string; text: string }>();
  private watcher?: chokidar.FSWatcher;
  private onChangeCb?: () => void;
  public revision = 0;
  /** When false (default), Templates/ notes are hidden from search & graph. */
  private includeTemplates = false;

  constructor(dir: string) {
    this.dir = dir;
    this.mini = this.newMini();
    this.chunkMini = this.newChunkMini();
  }

  /** Set whether Templates/ notes appear in search & graph results. */
  setIncludeTemplates(v: boolean): void {
    if (this.includeTemplates === v) return;
    this.includeTemplates = v;
    this.rebuild(); // mini/chunk indexes are built with this flag baked in
  }

  /** A note id inside the Templates/ folder (a template, not everyday content). */
  private isTemplate(id: string): boolean {
    return id === TEMPLATES_DIR || id.startsWith(TEMPLATES_DIR + "/");
  }

  /** Hidden from search/graph output? True for templates unless the flag is on. */
  private isHidden(id: string): boolean {
    return !this.includeTemplates && this.isTemplate(id);
  }

  private newMini() {
    return new MiniSearch({
      fields: ["title", "body", "tags"],
      storeFields: ["title", "type", "path"],
      searchOptions: { boost: { title: 3, tags: 2 }, prefix: true, fuzzy: 0.2 },
    });
  }

  private newChunkMini() {
    return new MiniSearch({
      fields: ["heading", "text"],
      storeFields: ["noteId", "title", "heading", "text"],
      searchOptions: { boost: { heading: 2 }, prefix: true, fuzzy: 0.2 },
    });
  }

  get vaultPath() {
    return this.dir;
  }

  /** Full rescan of the vault. */
  rebuild(): void {
    this.notes.clear();
    this.nameIndex.clear();
    this.mini = this.newMini();
    this.chunkMini = this.newChunkMini();
    this.chunkStore.clear();

    const files = this.walk(this.dir);
    for (const abs of files) {
      this.readFileInto(abs);
    }
    // Build name index for link resolution.
    for (const [id, n] of this.notes) {
      this.nameIndex.set(normalizeName(n.meta.title), id);
      this.nameIndex.set(normalizeName(n.meta.path), id);
      this.nameIndex.set(normalizeName(path.basename(n.meta.path)), id);
    }
    // Resolve outlinks now that name index exists.
    for (const [, n] of this.notes) {
      n.meta.outlinks = this.resolveOutlinks(n);
    }
    // Add to minisearch. Templates are excluded here (unless the flag is on) so
    // they never surface in word/meaning search — while staying retrievable via
    // get()/getMeta() for the template picker and daily-note creation.
    const docs = [...this.notes.values()]
      .filter((n) => !this.isHidden(n.meta.id))
      .map((n) => ({
        id: n.meta.id,
        title: n.meta.title,
        body: n.body,
        tags: n.meta.tags.join(" "),
        type: n.meta.type,
        path: n.meta.path,
      }));
    this.mini.addAll(docs);

    // Build the chunk-level index (the "blocks" substrate). Each heading-chunk
    // becomes its own searchable doc, keyed by note id + chunk ordinal.
    const chunkDocs: {
      id: string;
      noteId: string;
      title: string;
      heading: string;
      text: string;
    }[] = [];
    for (const n of this.notes.values()) {
      if (this.isHidden(n.meta.id)) continue; // templates stay out of block search
      const chunks = chunkByHeading(n.body);
      chunks.forEach((c, idx) => {
        const cid = `${n.meta.id}#${idx}`;
        const entry = { noteId: n.meta.id, title: n.meta.title, heading: c.heading, text: c.text };
        this.chunkStore.set(cid, entry);
        chunkDocs.push({ id: cid, ...entry });
      });
    }
    this.chunkMini.addAll(chunkDocs);
    this.revision++;
  }

  private walk(dir: string): string[] {
    const out: string[] = [];
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      // Attachments (images/files) live in the vault but are never notes.
      if (e.isDirectory() && e.name === "attachments" && dir === this.dir) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...this.walk(full));
      else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) out.push(full);
    }
    return out;
  }

  private detectType(fm: Record<string, unknown>, rel: string): NoteType {
    const t = String(fm.type || "").toLowerCase();
    if (t === "youtube" || t === "video") return "youtube";
    if (t === "web" || t === "clipping" || t === "article") return "web";
    if (rel.startsWith("Clippings/")) {
      const src = String(fm.source || "");
      if (/youtu\.?be/i.test(src)) return "youtube";
      return "web";
    }
    return "note";
  }

  private readFileInto(abs: string): void {
    let content = "";
    try {
      content = fs.readFileSync(abs, "utf8");
    } catch {
      return;
    }
    const rel = path.relative(this.dir, abs).split(path.sep).join("/");
    const parsed = matter(content);
    const fm = (parsed.data || {}) as Record<string, unknown>;
    const body = parsed.content || "";
    const filename = path.basename(rel);
    const title = deriveTitle(fm, body, filename);
    const folder = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    let stat: fs.Stats | undefined;
    try {
      stat = fs.statSync(abs);
    } catch {
      /* ignore */
    }

    const tags = normalizeTags(fm.tags, body);
    const meta: NoteMeta = {
      id: rel,
      title,
      path: rel,
      type: this.detectType(fm, rel),
      tags,
      folder,
      source: typeof fm.source === "string" ? fm.source : undefined,
      created: typeof fm.created === "string" ? fm.created : stat?.birthtime.toISOString(),
      modified: stat?.mtime.toISOString(),
      outlinks: [],
      wordCount: countWords(body),
    };
    this.notes.set(rel, { meta, body, raw: content, frontmatter: fm });
  }

  private resolveOutlinks(n: IndexedNote): string[] {
    const targets = new Set<string>();
    for (const l of extractWikilinks(n.body)) {
      const id = this.resolveName(l.target);
      if (id && id !== n.meta.id) targets.add(id);
    }
    for (const l of extractMarkdownNoteLinks(n.body)) {
      const id = this.resolveName(l.target);
      if (id && id !== n.meta.id) targets.add(id);
    }
    return [...targets];
  }

  private resolveName(name: string): string | undefined {
    const norm = normalizeName(name);
    if (this.nameIndex.has(norm)) return this.nameIndex.get(norm);
    // try basename match
    const base = normalizeName(path.basename(name));
    if (this.nameIndex.has(base)) return this.nameIndex.get(base);
    return undefined;
  }

  list(): NoteMeta[] {
    return [...this.notes.values()]
      .filter((n) => !this.isHidden(n.meta.id))
      .map((n) => n.meta)
      .sort((a, b) => (b.modified || "").localeCompare(a.modified || ""));
  }

  /** All template notes (id + title), newest first — for the template picker. */
  templates(): NoteMeta[] {
    return [...this.notes.values()]
      .filter((n) => this.isTemplate(n.meta.id))
      .map((n) => n.meta)
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  count(): number {
    return this.notes.size;
  }

  /**
   * Projects = top-level folders in the vault. Root-level notes are grouped as
   * "Inbox". `Clippings/` is the shared capture space, not a project, so it's
   * excluded from the list (its notes are still counted under Clippings for the
   * graph, just not offered as a project to file into).
   */
  projects(): { name: string; count: number; isInbox: boolean }[] {
    // Folders that are structural, not user projects.
    const reserved = new Set(["Clippings", TEMPLATES_DIR, DAILY_DIR, "attachments"]);
    const counts = new Map<string, number>();
    let inbox = 0;
    for (const n of this.notes.values()) {
      const top = n.meta.folder ? n.meta.folder.split("/")[0] : "";
      if (!top) {
        inbox++;
        continue;
      }
      if (reserved.has(top)) continue; // shared/structural spaces, not projects
      counts.set(top, (counts.get(top) || 0) + 1);
    }
    // Merge in real top-level directories so a freshly-created EMPTY project
    // folder (0 notes) still shows up immediately.
    try {
      for (const e of fs.readdirSync(this.dir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        if (e.name.startsWith(".")) continue; // dotdirs
        if (reserved.has(e.name)) continue;
        if (!counts.has(e.name)) counts.set(e.name, 0);
      }
    } catch {
      // Vault dir unreadable — fall back to note-derived folders only.
    }
    const out = [...counts.entries()]
      .map(([name, count]) => ({ name, count, isInbox: false }))
      .sort((a, b) => a.name.localeCompare(b.name));
    // Always surface Inbox first so root notes have a home in the UI.
    out.unshift({ name: "Inbox", count: inbox, isInbox: true });
    return out;
  }

  /** Create an empty project folder (top-level dir). Returns the safe name. */
  createProject(name: string): string {
    const safe = sanitizeFilename(name);
    if (!safe) throw new Error("That project name can't be used.");
    fs.mkdirSync(path.join(this.dir, safe), { recursive: true });
    this.rebuild();
    return safe;
  }

  /**
   * Move a note into a different top-level folder (project). "" / "Inbox" moves
   * it to the vault root. Title-based wikilinks resolve vault-wide, so links to
   * and from this note survive the move untouched. Returns the new id.
   */
  move(id: string, folder: string): NoteMeta | undefined {
    const n = this.notes.get(id);
    if (!n) return undefined;
    const targetFolder = folder === "Inbox" ? "" : sanitizeFolder(folder);
    const filename = path.basename(id);
    // Already there? No-op.
    const currentFolder = id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "";
    if (currentFolder === targetFolder) return n.meta;

    const newId = this.uniqueId(filename.replace(/\.md$/i, ""), targetFolder);
    const absOld = this.absOf(id);
    const absNew = this.absOf(newId);
    fs.mkdirSync(path.dirname(absNew), { recursive: true });
    fs.renameSync(absOld, absNew);
    this.rebuild();
    return this.getMeta(newId);
  }

  has(id: string): boolean {
    return this.notes.has(id);
  }

  getMeta(id: string): NoteMeta | undefined {
    return this.notes.get(id)?.meta;
  }

  /** Full note incl. body, backlinks. (related is attached by AI layer.) */
  get(id: string): Note | undefined {
    const n = this.notes.get(id);
    if (!n) return undefined;
    const backlinks: BacklinkRef[] = [];
    for (const [oid, other] of this.notes) {
      if (oid === id) continue;
      if (this.isHidden(oid)) continue; // template links aren't real backlinks
      if (other.meta.outlinks.includes(id)) {
        backlinks.push({
          id: oid,
          title: other.meta.title,
          context: this.linkContext(other.body, n.meta.title),
        });
      }
    }
    backlinks.sort((a, b) => a.title.localeCompare(b.title));
    return {
      ...n.meta,
      body: n.body,
      raw: n.raw,
      frontmatter: n.frontmatter,
      backlinks,
    };
  }

  private linkContext(body: string, targetTitle: string): string {
    return snippetAround(body, [`[[${targetTitle}`, targetTitle], 160);
  }

  /** All notes' bodies for embedding/RAG. Templates are excluded (unless flagged). */
  allForEmbedding(): { id: string; title: string; body: string; type: NoteType }[] {
    return [...this.notes.values()]
      .filter((n) => !this.isHidden(n.meta.id))
      .map((n) => ({
        id: n.meta.id,
        title: n.meta.title,
        body: n.body,
        type: n.meta.type,
      }));
  }

  lexicalSearch(query: string, limit = 20): LexicalHit[] {
    const q = query.trim();
    if (!q) return [];
    const raw = this.mini.search(q);
    return raw.slice(0, limit).map((r: any) => {
      const n = this.notes.get(r.id);
      const terms = q.split(/\s+/).filter(Boolean);
      return {
        id: r.id as string,
        title: (r.title as string) || r.id,
        type: (r.type as NoteType) || "note",
        score: r.score as number,
        snippet: n ? snippetAround(n.body, terms) : "",
      };
    });
  }

  /** Chunk-level lexical search → matching "blocks" within notes. */
  blockSearch(query: string, limit = 8): BlockHit[] {
    const q = query.trim();
    if (!q) return [];
    const terms = q.split(/\s+/).filter(Boolean);
    const raw = this.chunkMini.search(q);
    return raw.slice(0, limit).map((r: any) => {
      const text = String(r.text || "");
      return {
        noteId: r.noteId as string,
        title: (r.title as string) || r.noteId,
        heading: (r.heading as string) || "",
        excerpt: snippetAround(text, terms, 240),
        score: r.score as number,
      };
    });
  }

  /** Raw body of a note (for snippet building / entity matching). */
  getBody(id: string): string {
    return this.notes.get(id)?.body || "";
  }

  /** Parsed frontmatter for a single note (empty object if none). */
  getFrontmatter(id: string): Record<string, unknown> {
    return this.notes.get(id)?.frontmatter || {};
  }

  /**
   * All non-hidden notes' metadata + parsed frontmatter, for the property index
   * and database view engine (V8). Templates are excluded unless the flag is on.
   */
  allWithFrontmatter(): { meta: NoteMeta; frontmatter: Record<string, unknown> }[] {
    return [...this.notes.values()]
      .filter((n) => !this.isHidden(n.meta.id))
      .map((n) => ({ meta: n.meta, frontmatter: n.frontmatter }));
  }

  /** All note ids currently indexed (excludes hidden templates). */
  allNoteIds(): string[] {
    return [...this.notes.keys()].filter((id) => !this.isHidden(id));
  }

  /** How many notes link to this one (explicit backlinks). */
  backlinkCount(id: string): number {
    let n = 0;
    for (const [oid, other] of this.notes) {
      if (oid === id) continue;
      if (this.isHidden(oid)) continue; // template links don't count as backlinks
      if (other.meta.outlinks.includes(id)) n++;
    }
    return n;
  }

  /** Backlinks (id + title + context) for a note, without loading the full Note. */
  backlinksOf(id: string): BacklinkRef[] {
    const target = this.notes.get(id);
    if (!target) return [];
    const out: BacklinkRef[] = [];
    for (const [oid, other] of this.notes) {
      if (oid === id) continue;
      if (this.isHidden(oid)) continue; // hide template sources from backlinks
      if (other.meta.outlinks.includes(id)) {
        out.push({
          id: oid,
          title: other.meta.title,
          context: this.linkContext(other.body, target.meta.title),
        });
      }
    }
    out.sort((a, b) => a.title.localeCompare(b.title));
    return out;
  }

  /** Explicit link edges across the vault (for PageRank / graph building). */
  explicitEdges(): GraphEdge[] {
    const edges: GraphEdge[] = [];
    const seen = new Set<string>();
    for (const [id, n] of this.notes) {
      if (this.isHidden(id)) continue;
      for (const t of n.meta.outlinks) {
        if (this.isHidden(t)) continue;
        const key = [id, t].sort().join("→exp");
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ source: id, target: t, kind: "explicit" });
      }
    }
    return edges;
  }

  buildGraph(): GraphData {
    const nodes: GraphNode[] = [];
    const degree = new Map<string, number>();
    const edges: GraphEdge[] = [];
    const seen = new Set<string>();

    for (const [id, n] of this.notes) {
      if (this.isHidden(id)) continue;
      for (const t of n.meta.outlinks) {
        if (this.isHidden(t)) continue;
        const key = [id, t].sort().join("→exp");
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ source: id, target: t, kind: "explicit" });
        degree.set(id, (degree.get(id) || 0) + 1);
        degree.set(t, (degree.get(t) || 0) + 1);
      }
    }
    for (const [id, n] of this.notes) {
      if (this.isHidden(id)) continue;
      nodes.push({
        id,
        title: n.meta.title,
        type: n.meta.type,
        degree: degree.get(id) || 0,
        folder: n.meta.folder,
        tags: n.meta.tags,
      });
    }
    return { nodes, edges, aiEnabled: false };
  }

  // ---- Writes ----

  private absOf(id: string): string {
    return path.join(this.dir, id);
  }

  /** Create or overwrite a note file. Returns its id (relative path). Before
   *  overwriting an existing note, the old content is snapshotted to history. */
  write(id: string, content: string): NoteMeta {
    const abs = this.absOf(id);
    // Snapshot the version we're about to overwrite (no-op for brand-new notes).
    snapshotBeforeWrite(abs, id);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
    this.rebuild();
    return this.getMeta(id)!;
  }

  delete(id: string): boolean {
    const abs = this.absOf(id);
    try {
      fs.unlinkSync(abs);
    } catch {
      return false;
    }
    this.rebuild();
    return true;
  }

  /** Unique, filesystem-safe id under an optional folder. */
  uniqueId(title: string, folder = ""): string {
    const safe = sanitizeFilename(title) || "Untitled";
    let candidate = path.posix.join(folder, safe + ".md");
    let i = 2;
    while (this.notes.has(candidate) || fs.existsSync(this.absOf(candidate))) {
      candidate = path.posix.join(folder, `${safe} ${i}.md`);
      i++;
    }
    return candidate;
  }

  // ---- Watching ----

  watch(onChange: () => void): void {
    this.onChangeCb = onChange;
    if (this.watcher) this.watcher.close();
    let timer: NodeJS.Timeout | undefined;
    const debounced = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        this.rebuild();
        this.onChangeCb?.();
      }, 300);
    };
    this.watcher = chokidar.watch(this.dir, {
      // Ignore dotfiles and the attachments dir (images/files, not notes).
      ignored: /(^|[/\\])\.|[/\\]attachments[/\\]/,
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
    });
    this.watcher.on("add", debounced).on("change", debounced).on("unlink", debounced);
  }

  async close(): Promise<void> {
    if (this.watcher) await this.watcher.close();
  }
}

function normalizeTags(fmTags: unknown, body: string): string[] {
  const out = new Set<string>();
  if (Array.isArray(fmTags)) {
    for (const t of fmTags) if (t != null) out.add(String(t).replace(/^#/, "").trim());
  } else if (typeof fmTags === "string") {
    for (const t of fmTags.split(/[,\s]+/)) if (t) out.add(t.replace(/^#/, "").trim());
  }
  // inline #tags in body (skip headings and code)
  const noCode = body.replace(/```[\s\S]*?```/g, " ").replace(/`[^`]*`/g, " ");
  const inline = noCode.match(/(?:^|\s)#([A-Za-z][\w\/-]+)/g) || [];
  for (const t of inline) out.add(t.trim().replace(/^#/, ""));
  return [...out].filter(Boolean);
}

function sanitizeFilename(name: string): string {
  return name
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 120);
}

/** Sanitize a folder path: clean each segment, drop empties and dot-traversal. */
function sanitizeFolder(folder: string): string {
  return folder
    .split("/")
    .map((seg) => sanitizeFilename(seg))
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .join("/");
}

export { sanitizeFilename };
