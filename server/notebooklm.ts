import fs from "node:fs";
import path from "node:path";
import { EXPORTS_DIR } from "./paths.ts";
import type { VaultStore } from "./vault.ts";
import type { Settings } from "../shared/types.ts";

export interface ExportResult {
  folder: string;
  files: string[];
  noteCount: number;
  fileCount: number;
}

/**
 * Build a NotebookLM-ready export: merge notes into <=maxSources combined .md
 * files grouped by folder, each capped at maxWords. Files are the truth, so
 * this reads them fresh from disk via the store.
 */
export function buildNotebookLMExport(store: VaultStore, cfg: Settings): ExportResult {
  const maxSources = cfg.notebooklm?.maxSources || 50;
  const maxWords = cfg.notebooklm?.maxWordsPerSource || 500000;

  const stamp = new Date().toISOString().slice(0, 10);
  let folder = path.join(EXPORTS_DIR, `notebooklm-${stamp}`);
  let n = 2;
  while (fs.existsSync(folder)) {
    folder = path.join(EXPORTS_DIR, `notebooklm-${stamp}-${n++}`);
  }
  fs.mkdirSync(folder, { recursive: true });

  // Group notes by top-level folder.
  const groups = new Map<string, string[]>(); // groupName -> note ids
  for (const meta of store.list()) {
    const top = meta.folder ? meta.folder.split("/")[0] : "Notes";
    if (!groups.has(top)) groups.set(top, []);
    groups.get(top)!.push(meta.id);
  }

  // Build combined documents, splitting when a group is large.
  interface Doc {
    name: string;
    parts: string[];
    words: number;
  }
  const docs: Doc[] = [];
  const groupNames = [...groups.keys()].sort();
  for (const g of groupNames) {
    let part = 1;
    let cur: Doc = { name: sanitize(g), parts: [], words: 0 };
    for (const id of groups.get(g)!) {
      const note = store.get(id);
      if (!note) continue;
      const block =
        `\n\n${"=".repeat(60)}\n` +
        `# ${note.title}\n` +
        (note.source ? `Source: ${note.source}\n` : "") +
        `Path: ${note.path}\n` +
        `${"=".repeat(60)}\n\n` +
        note.body.trim() +
        "\n";
      const w = block.split(/\s+/).length;
      if (cur.words + w > maxWords && cur.parts.length) {
        docs.push(cur);
        part++;
        cur = { name: `${sanitize(g)} (part ${part})`, parts: [], words: 0 };
      }
      cur.parts.push(block);
      cur.words += w;
    }
    if (cur.parts.length) docs.push(cur);
  }

  // If we exceeded maxSources, merge trailing docs together.
  let finalDocs = docs;
  if (docs.length > maxSources) {
    finalDocs = docs.slice(0, maxSources - 1);
    const rest = docs.slice(maxSources - 1);
    finalDocs.push({
      name: "Everything else",
      parts: rest.flatMap((d) => d.parts),
      words: rest.reduce((a, d) => a + d.words, 0),
    });
  }

  const files: string[] = [];
  let idx = 1;
  for (const d of finalDocs) {
    const filename = `${String(idx).padStart(2, "0")} - ${d.name}.md`;
    const header = `# ${d.name}\n\n_This file combines several of your notes so NotebookLM sees them as one source._\n`;
    fs.writeFileSync(path.join(folder, filename), header + d.parts.join(""), "utf8");
    files.push(filename);
    idx++;
  }

  // README with plain-English upload steps.
  const readme = `# Add these to NotebookLM

You have ${store.count()} notes, bundled into ${files.length} file${files.length === 1 ? "" : "s"} below.
NotebookLM's free plan allows up to ${maxSources} sources, so we combined your
notes to fit comfortably.

## 3 steps to upload

1. Go to https://notebooklm.google.com and open (or create) a notebook.
2. Click **+ Add** (or "Add source") → **Upload files**.
3. Select every .md file in this folder and upload them.

That's it — NotebookLM will read your notes and you can start asking it questions.

## Files in this bundle

${files.map((f) => `- ${f}`).join("\n")}
`;
  fs.writeFileSync(path.join(folder, "README.md"), readme, "utf8");

  return {
    folder,
    files: [...files, "README.md"],
    noteCount: store.count(),
    fileCount: files.length,
  };
}

function sanitize(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "Notes";
}
