// File history — a safety net. Before a note is overwritten we snapshot the
// OLD content to data/history/<noteid-slug>/<ts>.md, keeping the last 20. Lives
// entirely in data/ (never touches the user's vault). Restore is a normal save
// of a snapshot (which itself snapshots the current version first), so it's
// never destructive and flows through the same index/embedding refresh.

import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./paths.ts";

const HISTORY_DIR = path.join(DATA_DIR, "history");
const KEEP = 20;

export interface HistoryEntry {
  ts: number; // epoch ms (also the filename stem)
  iso: string; // ISO date for display
  bytes: number;
  preview: string; // first ~200 chars of the body, for the modal
}

/** Stable folder name for a note id (slugged, still unique via a short hash). */
function noteDir(noteId: string): string {
  const slug = noteId
    .replace(/\.md$/i, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  // include a short hash so different notes never collide after slugging
  let h = 5381;
  for (let i = 0; i < noteId.length; i++) h = (h * 33) ^ noteId.charCodeAt(i);
  const hash = (h >>> 0).toString(16).slice(0, 6);
  return path.join(HISTORY_DIR, `${slug || "note"}-${hash}`);
}

function previewOf(content: string): string {
  const body = content.replace(/^---\n[\s\S]*?\n---\n/, "").replace(/\s+/g, " ").trim();
  return body.slice(0, 200);
}

/** Snapshot the CURRENT on-disk content of a note (called before overwriting). */
export function snapshotContent(noteId: string, content: string): void {
  if (!content.trim()) return;
  const dir = noteDir(noteId);
  fs.mkdirSync(dir, { recursive: true });
  const ts = Date.now();
  fs.writeFileSync(path.join(dir, `${ts}.md`), content, "utf8");
  prune(dir);
}

/** Read the on-disk file (if present) and snapshot it before a write. */
export function snapshotBeforeWrite(absPath: string, noteId: string): void {
  try {
    if (fs.existsSync(absPath)) {
      const cur = fs.readFileSync(absPath, "utf8");
      snapshotContent(noteId, cur);
    }
  } catch {
    /* best-effort; history must never block a save */
  }
}

function prune(dir: string): void {
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
  } catch {
    return;
  }
  const sorted = files
    .map((f) => ({ f, ts: Number(f.replace(/\.md$/, "")) }))
    .sort((a, b) => b.ts - a.ts);
  for (const { f } of sorted.slice(KEEP)) {
    try {
      fs.unlinkSync(path.join(dir, f));
    } catch {
      /* ignore */
    }
  }
}

/** List snapshots for a note, newest first. */
export function listHistory(noteId: string): HistoryEntry[] {
  const dir = noteDir(noteId);
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }
  return files
    .map((f) => {
      const ts = Number(f.replace(/\.md$/, ""));
      const abs = path.join(dir, f);
      let content = "";
      try {
        content = fs.readFileSync(abs, "utf8");
      } catch {
        /* ignore */
      }
      return {
        ts,
        iso: new Date(ts).toISOString(),
        bytes: Buffer.byteLength(content),
        preview: previewOf(content),
      };
    })
    .sort((a, b) => b.ts - a.ts);
}

/** Read a single snapshot's full content, or null. */
export function readHistoryEntry(noteId: string, ts: number): string | null {
  const abs = path.join(noteDir(noteId), `${ts}.md`);
  try {
    return fs.readFileSync(abs, "utf8");
  } catch {
    return null;
  }
}

/**
 * Restore a snapshot: returns its content so the caller can save it through the
 * normal write path (which snapshots the current version first). Returns null
 * if the snapshot is missing.
 */
export function restoreHistory(noteId: string, ts: number): string | null {
  return readHistoryEntry(noteId, ts);
}
