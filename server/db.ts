// V8-P1 — Properties + Markdown-native database engine.
//
// This is the deterministic, keyless "Bases" layer:
//   1. Property index — infers a type per frontmatter key across the vault,
//      collects distinct values + usage counts (properties()).
//   2. View definition — a View = {source filter, columns, sort, group,
//      viewType}, persisted as a plain-Markdown `<name>.base.md` file in the
//      `Bases/` folder: YAML frontmatter holds the config, the body holds a
//      human-readable fallback list so the file is useful in Obsidian too.
//   3. Query engine — runView(id) resolves the filter against the index + note
//      metadata, applies sort/group, returns {columns, rows, groups?}.
//   4. Surgical property PATCH — set a single frontmatter key on a note while
//      leaving the body + every other frontmatter line byte-identical (we edit
//      the raw YAML block textually rather than re-stringifying, which would
//      reformat dates/quotes/ordering).
//
// No AI anywhere here — everything is deterministic and works fully keyless.

import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import type { VaultStore } from "./vault.ts";
import type { NoteMeta } from "../shared/types.ts";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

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
  count: number; // how many notes carry this property
  sampleValues: string[]; // distinct observed values (capped), stringified
}

export type ViewType = "table" | "gallery" | "kanban" | "calendar" | "timeline";

export type SortDir = "asc" | "desc";

export type PredicateOp =
  | "="
  | "!="
  | ">"
  | ">="
  | "<"
  | "<="
  | "contains"
  | "exists"
  | "empty"
  | "within"; // date within last Nd / Nw / Nm  (value like "30d")

export interface PropertyPredicate {
  key: string;
  op: PredicateOp;
  value?: string | number | boolean;
}

export interface ViewSource {
  folders?: string[]; // match notes whose folder is (or is under) any of these
  tags?: string[]; // match notes carrying ALL of these tags
  predicates?: PropertyPredicate[]; // frontmatter predicates (AND)
}

export interface ViewConfig {
  name: string;
  source: ViewSource;
  columns: string[]; // property keys to show (title is always implicit)
  sort?: { key: string; dir: SortDir };
  group?: string; // property key to group by (kanban/gallery)
  viewType: ViewType;
}

export interface ViewSummary {
  id: string; // the .base.md id (relative path)
  name: string;
  viewType: ViewType;
}

export interface ViewRow {
  noteId: string;
  title: string;
  cells: Record<string, unknown>;
}

export interface ViewRunResult {
  columns: string[];
  rows: ViewRow[];
  groups?: { key: string; rows: ViewRow[] }[];
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Folder that holds saved views (`.base.md` files). Markdown-native. */
export const BASES_DIR = "Bases";

// Frontmatter keys that are structural note metadata, not user "properties"
// worth indexing as database columns (title is the row label; created/modified
// are still indexed because they're genuinely useful to sort/filter on).
const STRUCTURAL_KEYS = new Set(["title"]);

// ---------------------------------------------------------------------------
// Value normalization + type inference
// ---------------------------------------------------------------------------

const WIKILINK_RE = /^\[\[.+?\]\]$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

/** Is this value a Date (gray-matter parses YAML dates into Date objects)? */
function isDateValue(v: unknown): boolean {
  return v instanceof Date && !isNaN(v.getTime());
}

/** Turn any frontmatter value into a stable string for display / grouping. */
export function stringifyValue(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (Array.isArray(v)) return v.map(stringifyValue).join(", ");
  if (typeof v === "boolean") return v ? "true" : "false";
  return String(v);
}

/** Infer the type of a single observed value. */
function inferValueType(v: unknown): PropertyType {
  if (Array.isArray(v)) return "list";
  if (typeof v === "boolean") return "checkbox";
  if (isDateValue(v)) return "date";
  if (typeof v === "number") return "number";
  if (typeof v === "string") {
    const s = v.trim();
    if (s === "") return "text";
    if (WIKILINK_RE.test(s)) return "link";
    if (ISO_DATE_RE.test(s)) return "date";
    if (/^[+-]?\d+(?:\.\d+)?$/.test(s)) return "number";
    if (/^(true|false|yes|no)$/i.test(s)) return "checkbox";
    return "text";
  }
  return "text";
}

/**
 * Reconcile the types observed across many values for one key into a single
 * property type. Precedence favours the most specific consistent type; mixed
 * scalars collapse to "text". A key whose distinct string values are few and
 * repeat (an enum) is reported as "select".
 */
function reconcileType(values: unknown[]): PropertyType {
  const observed = new Set(values.map(inferValueType));
  observed.delete("text" as PropertyType); // text is the fallback, ignore for consensus unless alone

  if (observed.size === 0) return "text";
  if (observed.size === 1) {
    const only = [...observed][0];
    // A homogeneous text/string key that behaves like an enum → select.
    return only;
  }
  // Mixed specific types (e.g. some number, some date) → text.
  // Exception: list dominates (any array present) → list.
  if (observed.has("list")) return "list";
  return "text";
}

/** Distinct stringified values for a key (order-preserving, capped). */
function distinctValues(values: unknown[], cap = 50): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    if (Array.isArray(v)) {
      for (const item of v) {
        const s = stringifyValue(item);
        if (s && !seen.has(s)) {
          seen.add(s);
          out.push(s);
          if (out.length >= cap) return out;
        }
      }
      continue;
    }
    const s = stringifyValue(v);
    if (s !== "" && !seen.has(s)) {
      seen.add(s);
      out.push(s);
      if (out.length >= cap) return out;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// DatabaseEngine
// ---------------------------------------------------------------------------

export class DatabaseEngine {
  constructor(private store: VaultStore) {}

  private get vaultDir(): string {
    return this.store.vaultPath;
  }

  // ---- Property index ----

  /**
   * Build the property index over all (non-hidden) notes' frontmatter. For each
   * key: infer a type, count usage, collect distinct values (for select).
   * `.base.md` view files live in Bases/ and are excluded so a view's own
   * config keys don't pollute the note property list.
   */
  properties(): PropertyInfo[] {
    const byKey = new Map<string, unknown[]>();
    for (const { meta, frontmatter } of this.store.allWithFrontmatter()) {
      if (this.isBaseFile(meta.id)) continue;
      for (const [k, v] of Object.entries(frontmatter)) {
        if (STRUCTURAL_KEYS.has(k)) continue;
        if (v == null) continue;
        (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(v);
      }
    }
    const infos: PropertyInfo[] = [];
    for (const [key, values] of byKey) {
      let type = reconcileType(values);
      const distinct = distinctValues(values);
      // Enum detection: a text key with a small, repeating value set → select.
      if (
        type === "text" &&
        distinct.length > 0 &&
        distinct.length <= 12 &&
        distinct.length < values.length
      ) {
        type = "select";
      }
      infos.push({
        key,
        type,
        count: values.length,
        sampleValues: distinct.slice(0, 20),
      });
    }
    infos.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
    return infos;
  }

  /** Per-note property access (parsed frontmatter for one note). */
  noteProperties(id: string): Record<string, unknown> {
    return this.store.getFrontmatter(id);
  }

  // ---- View persistence (.base.md, Markdown-native) ----

  private isBaseFile(id: string): boolean {
    return id.startsWith(BASES_DIR + "/") && id.toLowerCase().endsWith(".base.md");
  }

  private absOf(id: string): string {
    return path.join(this.vaultDir, id);
  }

  /** List saved views (the `.base.md` files under Bases/). */
  listViews(): ViewSummary[] {
    const dir = this.absOf(BASES_DIR);
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const out: ViewSummary[] = [];
    for (const e of entries) {
      if (!e.isFile() || !e.name.toLowerCase().endsWith(".base.md")) continue;
      const id = `${BASES_DIR}/${e.name}`;
      const cfg = this.readViewConfig(id);
      if (cfg) out.push({ id, name: cfg.name, viewType: cfg.viewType });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  /** Read a view's config from its `.base.md` frontmatter. */
  readViewConfig(id: string): ViewConfig | undefined {
    if (!this.isBaseFile(id)) return undefined;
    let content: string;
    try {
      content = fs.readFileSync(this.absOf(id), "utf8");
    } catch {
      return undefined;
    }
    let data: Record<string, unknown>;
    try {
      data = (matter(content).data || {}) as Record<string, unknown>;
    } catch {
      return undefined;
    }
    return this.coerceConfig(data);
  }

  /** Validate/normalize a raw config object into a ViewConfig. */
  private coerceConfig(raw: Record<string, unknown>): ViewConfig | undefined {
    const name = typeof raw.name === "string" ? raw.name : undefined;
    if (!name) return undefined;
    const vt = String(raw.viewType || "table");
    const viewType: ViewType = (
      ["table", "gallery", "kanban", "calendar", "timeline"] as ViewType[]
    ).includes(vt as ViewType)
      ? (vt as ViewType)
      : "table";
    const src = (raw.source || {}) as Record<string, unknown>;
    const source: ViewSource = {
      folders: asStringArray(src.folders),
      tags: asStringArray(src.tags),
      predicates: asPredicates(src.predicates),
    };
    const columns = asStringArray(raw.columns) || [];
    let sort: ViewConfig["sort"];
    if (raw.sort && typeof raw.sort === "object") {
      const s = raw.sort as Record<string, unknown>;
      if (typeof s.key === "string") {
        sort = { key: s.key, dir: s.dir === "desc" ? "desc" : "asc" };
      }
    }
    const group = typeof raw.group === "string" ? raw.group : undefined;
    return { name, source, columns, sort, group, viewType };
  }

  /**
   * Create or overwrite a view as `Bases/<name>.base.md`: YAML frontmatter with
   * the config, body with a human-readable fallback (a Markdown list of current
   * matches) so the file stands on its own in any editor. Returns the view id.
   */
  saveView(config: ViewConfig, existingId?: string): { id: string; config: ViewConfig } {
    const normalized = this.coerceConfig(config as unknown as Record<string, unknown>);
    if (!normalized) throw new Error("A view needs a name.");
    const id = existingId && this.isBaseFile(existingId) ? existingId : this.uniqueBaseId(normalized.name);
    const abs = this.absOf(id);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, this.renderBaseFile(id, normalized), "utf8");
    this.store.rebuild();
    return { id, config: normalized };
  }

  /** Delete a saved view. Returns true if a file was removed. */
  deleteView(id: string): boolean {
    if (!this.isBaseFile(id)) return false;
    try {
      fs.unlinkSync(this.absOf(id));
    } catch {
      return false;
    }
    this.store.rebuild();
    return true;
  }

  private uniqueBaseId(name: string): string {
    const safe = sanitizeBaseName(name) || "View";
    let candidate = `${BASES_DIR}/${safe}.base.md`;
    let i = 2;
    while (fs.existsSync(this.absOf(candidate))) {
      candidate = `${BASES_DIR}/${safe} ${i}.base.md`;
      i++;
    }
    return candidate;
  }

  /** The full `.base.md` file text: config frontmatter + Markdown fallback. */
  private renderBaseFile(id: string, config: ViewConfig): string {
    const fmObj = {
      base: true,
      name: config.name,
      viewType: config.viewType,
      source: {
        folders: config.source.folders || [],
        tags: config.source.tags || [],
        predicates: (config.source.predicates || []).map((p) => ({
          key: p.key,
          op: p.op,
          ...(p.value === undefined ? {} : { value: p.value }),
        })),
      },
      columns: config.columns,
      ...(config.sort ? { sort: config.sort } : {}),
      ...(config.group ? { group: config.group } : {}),
    };
    // Human-readable body: a live snapshot of current matches so the file is
    // useful opened in Obsidian/any editor. Regenerated on each save.
    let body = `# ${config.name}\n\n`;
    body += `> Database view (${config.viewType}). Edit the frontmatter above to change the query.\n\n`;
    try {
      const run = this.runViewConfig(config);
      if (run.rows.length === 0) {
        body += "_No notes match this view yet._\n";
      } else {
        body += `${run.rows.length} matching note${run.rows.length === 1 ? "" : "s"}:\n\n`;
        for (const r of run.rows.slice(0, 200)) {
          const extras = config.columns
            .map((c) => `${c}: ${stringifyValue(r.cells[c])}`)
            .filter((s) => !s.endsWith(": "))
            .join(" · ");
          body += `- [[${r.title}]]${extras ? ` — ${extras}` : ""}\n`;
        }
      }
    } catch {
      body += "_View could not be rendered._\n";
    }
    return matter.stringify(body, fmObj);
  }

  // ---- Query engine ----

  /** Run a saved view by id. */
  runView(id: string): ViewRunResult {
    const config = this.readViewConfig(id);
    if (!config) throw new Error("View not found.");
    return this.runViewConfig(config);
  }

  /** Run an in-memory view config (used by save preview + runView). */
  runViewConfig(config: ViewConfig): ViewRunResult {
    const all = this.store.allWithFrontmatter().filter((n) => !this.isBaseFile(n.meta.id));
    const matched = all.filter((n) => this.matchesSource(n.meta, n.frontmatter, config.source));

    const columns = config.columns.length ? config.columns : this.inferColumns(matched);

    let rows: ViewRow[] = matched.map(({ meta, frontmatter }) => {
      const cells: Record<string, unknown> = {};
      for (const c of columns) cells[c] = frontmatter[c];
      return { noteId: meta.id, title: meta.title, cells };
    });

    // Sort.
    if (config.sort) {
      const { key, dir } = config.sort;
      const sign = dir === "desc" ? -1 : 1;
      rows = rows
        .map((r, i) => ({ r, i }))
        .sort((a, b) => {
          const c = compareValues(a.r.cells[key], b.r.cells[key]);
          return c !== 0 ? c * sign : a.i - b.i; // stable
        })
        .map((x) => x.r);
    }

    const result: ViewRunResult = { columns, rows };

    // Group.
    if (config.group) {
      const g = config.group;
      const groupsMap = new Map<string, ViewRow[]>();
      const order: string[] = [];
      for (const r of rows) {
        const raw = r.cells[g];
        const keys = Array.isArray(raw)
          ? raw.map((x) => stringifyValue(x))
          : [stringifyValue(raw)];
        const norm = keys.map((k) => (k === "" ? "(empty)" : k));
        for (const k of norm) {
          if (!groupsMap.has(k)) {
            groupsMap.set(k, []);
            order.push(k);
          }
          groupsMap.get(k)!.push(r);
        }
      }
      result.groups = order.map((key) => ({ key, rows: groupsMap.get(key)! }));
    }

    return result;
  }

  /** When a view has no explicit columns, show the most common non-title keys. */
  private inferColumns(
    matched: { meta: NoteMeta; frontmatter: Record<string, unknown> }[]
  ): string[] {
    const counts = new Map<string, number>();
    for (const { frontmatter } of matched) {
      for (const k of Object.keys(frontmatter)) {
        if (STRUCTURAL_KEYS.has(k)) continue;
        counts.set(k, (counts.get(k) || 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 6)
      .map(([k]) => k);
  }

  /** Does a note match a view's source filter? Folders OR-ed, tags AND-ed,
   *  predicates AND-ed; the three groups are AND-ed together. */
  private matchesSource(
    meta: NoteMeta,
    fm: Record<string, unknown>,
    source: ViewSource
  ): boolean {
    // Folder filter (OR): note folder equals or is nested under any listed folder.
    if (source.folders && source.folders.length) {
      const f = meta.folder;
      const ok = source.folders.some((base) => {
        const b = base.replace(/\/+$/, "");
        return f === b || f.startsWith(b + "/");
      });
      if (!ok) return false;
    }
    // Tag filter (AND): note must carry every listed tag.
    if (source.tags && source.tags.length) {
      const noteTags = new Set(meta.tags.map((t) => t.toLowerCase()));
      const ok = source.tags.every((t) => noteTags.has(t.replace(/^#/, "").toLowerCase()));
      if (!ok) return false;
    }
    // Property predicates (AND).
    if (source.predicates && source.predicates.length) {
      for (const p of source.predicates) {
        if (!evalPredicate(fm[p.key], p)) return false;
      }
    }
    return true;
  }

  // ---- Surgical single-property PATCH ----

  /**
   * Set ONE frontmatter key on a note, changing only that key's line and leaving
   * the body + every other frontmatter line byte-identical. Writes through the
   * VaultStore so history + indexes update. Returns the note's fresh meta.
   *
   * We deliberately do NOT round-trip through matter.stringify (which reformats
   * dates/quotes/order); instead we edit the raw YAML block textually.
   */
  setNoteProperty(id: string, key: string, value: unknown): NoteMeta {
    const note = this.store.get(id);
    if (!note) throw new Error("Note not found.");
    const updated = setFrontmatterKey(note.raw, key, value);
    return this.store.write(id, updated);
  }
}

// ---------------------------------------------------------------------------
// Predicate evaluation
// ---------------------------------------------------------------------------

function evalPredicate(raw: unknown, p: PropertyPredicate): boolean {
  const exists = raw != null && !(Array.isArray(raw) && raw.length === 0) && stringifyValue(raw) !== "";
  switch (p.op) {
    case "exists":
      return exists;
    case "empty":
      return !exists;
    case "contains": {
      const needle = String(p.value ?? "").toLowerCase();
      if (Array.isArray(raw)) return raw.some((x) => stringifyValue(x).toLowerCase().includes(needle));
      return stringifyValue(raw).toLowerCase().includes(needle);
    }
    case "=":
    case "!=": {
      const target = String(p.value ?? "");
      const hit = Array.isArray(raw)
        ? raw.some((x) => looseEqual(x, target))
        : looseEqual(raw, target);
      return p.op === "=" ? hit : !hit;
    }
    case ">":
    case ">=":
    case "<":
    case "<=": {
      const c = compareValues(raw, coerceComparable(p.value));
      if (Number.isNaN(c)) return false;
      if (p.op === ">") return c > 0;
      if (p.op === ">=") return c >= 0;
      if (p.op === "<") return c < 0;
      return c <= 0;
    }
    case "within": {
      // value like "30d" / "4w" / "6m": date within the last N units from now.
      const d = toDate(raw);
      if (!d) return false;
      const ms = withinMs(String(p.value ?? ""));
      if (ms == null) return false;
      const age = Date.now() - d.getTime();
      return age >= 0 && age <= ms;
    }
    default:
      return false;
  }
}

function looseEqual(a: unknown, target: string): boolean {
  const t = target.toLowerCase().trim();
  const s = stringifyValue(a).toLowerCase().trim();
  if (s === t) return true;
  // numeric equality (2 === "2")
  const na = Number(s);
  const nb = Number(t);
  if (!Number.isNaN(na) && !Number.isNaN(nb) && na === nb) return true;
  // strip [[ ]] on wikilinks for comparison
  const stripped = s.replace(/^\[\[|\]\]$/g, "");
  return stripped === t;
}

function coerceComparable(v: unknown): unknown {
  if (typeof v === "string") {
    if (/^[+-]?\d+(?:\.\d+)?$/.test(v.trim())) return Number(v);
    if (ISO_DATE_RE.test(v.trim())) return new Date(v);
  }
  return v;
}

/** -1/0/1 comparison across numbers, dates, and strings. NaN when incomparable. */
function compareValues(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  const da = toDate(a);
  const db = toDate(b);
  if (da && db) return da.getTime() - db.getTime();
  const na = toNumber(a);
  const nb = toNumber(b);
  if (na != null && nb != null) return na - nb;
  return stringifyValue(a).localeCompare(stringifyValue(b));
}

function toNumber(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "string" && /^[+-]?\d+(?:\.\d+)?$/.test(v.trim())) return Number(v);
  return null;
}

function toDate(v: unknown): Date | null {
  if (v instanceof Date && !isNaN(v.getTime())) return v;
  if (typeof v === "string" && ISO_DATE_RE.test(v.trim())) {
    const d = new Date(v.trim());
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function withinMs(spec: string): number | null {
  const m = spec.trim().match(/^(\d+)\s*([dwmy])$/i);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  const day = 24 * 60 * 60 * 1000;
  const mult = unit === "d" ? day : unit === "w" ? 7 * day : unit === "m" ? 30 * day : 365 * day;
  return n * mult;
}

// ---------------------------------------------------------------------------
// Raw YAML frontmatter surgery (byte-preserving single-key edit)
// ---------------------------------------------------------------------------

/** Serialize a value into an inline YAML scalar/flow-sequence. */
function yamlInline(value: unknown): string {
  if (value == null) return '""';
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return `[${value.map((v) => yamlScalar(v)).join(", ")}]`;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return yamlScalar(value);
}

function yamlScalar(v: unknown): string {
  if (v == null) return '""';
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  const s = String(v);
  // Quote when the string would otherwise be ambiguous YAML.
  if (
    s === "" ||
    /^[\s]|[\s]$/.test(s) ||
    /[:#\[\]{}&*!|>'"%@`,]/.test(s) ||
    /^(true|false|null|yes|no|~)$/i.test(s) ||
    /^[+-]?\d/.test(s)
  ) {
    return JSON.stringify(s); // JSON strings are valid YAML double-quoted scalars
  }
  return s;
}

/**
 * Return `raw` with frontmatter key `key` set to `value`, editing ONLY that
 * key's line(s) (or inserting a new line just before the closing `---`) and
 * leaving the body + all other frontmatter lines byte-identical.
 *
 * Setting value to `null`/`undefined` removes the key.
 */
export function setFrontmatterKey(raw: string, key: string, value: unknown): string {
  const remove = value == null;
  const newLine = remove ? null : `${key}: ${yamlInline(value)}`;

  const fmMatch = raw.match(/^(---\r?\n)([\s\S]*?)(\r?\n---\r?\n?)/);
  if (!fmMatch) {
    // No frontmatter block: create one (only if we're setting a value).
    if (remove) return raw;
    const nl = raw.includes("\r\n") ? "\r\n" : "\n";
    return `---${nl}${newLine}${nl}---${nl}${nl}${raw.replace(/^\s+/, "")}`;
  }

  const open = fmMatch[1];
  const bodyBlock = fmMatch[2];
  const close = fmMatch[3];
  const rest = raw.slice(fmMatch[0].length);

  const lines = bodyBlock.split(/\r?\n/);
  // A top-level key line: `key:` at column 0. Its block value continues on the
  // following more-indented / list-dash lines until the next top-level key.
  const keyLineIdx = lines.findIndex((ln) => topLevelKeyOf(ln) === key);

  if (keyLineIdx === -1) {
    if (remove) return raw; // nothing to remove
    // Insert as a new last frontmatter line.
    const nonEmpty = lines.filter((l, i) => !(i === lines.length - 1 && l === ""));
    nonEmpty.push(newLine!);
    return open + nonEmpty.join("\n") + close + rest;
  }

  // Find the extent of this key's block (the key line + any continuation lines).
  let end = keyLineIdx + 1;
  while (end < lines.length && isContinuation(lines[end])) end++;

  const before = lines.slice(0, keyLineIdx);
  const after = lines.slice(end);
  const rebuilt = remove ? [...before, ...after] : [...before, newLine!, ...after];
  // Guard: don't leave a stray trailing empty line that changes byte-shape.
  return open + rebuilt.join("\n") + close + rest;
}

/** The top-level key name of a frontmatter line, or null if it isn't one. */
function topLevelKeyOf(line: string): string | null {
  const m = line.match(/^([A-Za-z0-9_][\w .-]*?):(?:\s|$)/);
  return m ? m[1] : null;
}

/** A continuation line belongs to the previous key's block value. */
function isContinuation(line: string): boolean {
  if (line === "") return false;
  // Indented (mapping/scalar continuation) or a top-level list item ("- ...").
  return /^\s+\S/.test(line) || /^-\s/.test(line);
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function asStringArray(v: unknown): string[] | undefined {
  if (Array.isArray(v)) return v.map((x) => String(x)).filter(Boolean);
  if (typeof v === "string" && v.trim()) return [v.trim()];
  return undefined;
}

function asPredicates(v: unknown): PropertyPredicate[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: PropertyPredicate[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    if (typeof o.key !== "string" || typeof o.op !== "string") continue;
    out.push({
      key: o.key,
      op: o.op as PredicateOp,
      value: o.value as string | number | boolean | undefined,
    });
  }
  return out.length ? out : undefined;
}

function sanitizeBaseName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\.base$/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
}
