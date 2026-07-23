// Attachments — images and files pasted/dropped into the editor land in
// vault/attachments/ with a slugged, timestamped name. We never touch the
// user's .md files here; the markdown snippet we return is inserted by the
// client at the cursor. Served back with strict path sanitization (no traversal).

import fs from "node:fs";
import path from "node:path";

const MAX_BYTES = 15 * 1024 * 1024; // 15MB cap

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "application/pdf": "pdf",
};

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp"]);

export interface SavedAttachment {
  filename: string; // e.g. "diagram-1720000000000.png"
  relPath: string; // "attachments/diagram-1720000000000.png"
  markdown: string; // ready to insert at cursor
  isImage: boolean;
  bytes: number;
}

/** Slug a base name for the filesystem (keep it readable, ASCII-ish). */
function slugBase(name: string): string {
  const stem = name.replace(/\.[^.]+$/, "");
  const slug = stem
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "pasted";
}

/** Resolve the attachments dir for a given vault. */
export function attachmentsDir(vaultDir: string): string {
  return path.join(vaultDir, "attachments");
}

/**
 * Save raw bytes as an attachment. `mime` and an optional original `name` steer
 * the extension + slug. Returns the relative path + a markdown snippet (image
 * embed for images, plain link otherwise).
 */
export function saveAttachment(
  vaultDir: string,
  bytes: Buffer,
  opts: { mime?: string; name?: string }
): SavedAttachment {
  if (bytes.length > MAX_BYTES) {
    throw new Error(`That file is too big (max ${Math.round(MAX_BYTES / 1024 / 1024)}MB).`);
  }
  const dir = attachmentsDir(vaultDir);
  fs.mkdirSync(dir, { recursive: true });

  // Determine extension from mime first, then the original name.
  let ext = opts.mime ? EXT_BY_MIME[opts.mime.toLowerCase()] : undefined;
  if (!ext && opts.name) {
    const m = opts.name.match(/\.([a-zA-Z0-9]{1,6})$/);
    if (m) ext = m[1].toLowerCase();
  }
  ext = (ext || "bin").replace(/[^a-z0-9]/g, "");

  const base = slugBase(opts.name || "pasted");
  const filename = `${base}-${Date.now()}.${ext}`;
  const abs = path.join(dir, filename);
  fs.writeFileSync(abs, bytes);

  const relPath = `attachments/${filename}`;
  const isImage = IMAGE_EXTS.has(ext);
  const alt = base.replace(/-/g, " ");
  const markdown = isImage ? `![${alt}](${relPath})` : `[${opts.name || filename}](${relPath})`;
  return { filename, relPath, markdown, isImage, bytes: bytes.length };
}

/**
 * Safely resolve a requested attachment path to an absolute file inside the
 * attachments dir. Returns null on any traversal attempt or if the file is
 * outside the dir. Never follows "..".
 */
export function resolveAttachment(vaultDir: string, requested: string): string | null {
  const dir = attachmentsDir(vaultDir);
  // Strip any leading "attachments/" the client may include, and decode.
  let name = decodeURIComponent(requested).replace(/^\/+/, "");
  name = name.replace(/^attachments\//, "");
  // Reject anything with path separators or traversal.
  if (name.includes("/") || name.includes("\\") || name.includes("..")) return null;
  const abs = path.join(dir, name);
  const resolved = path.resolve(abs);
  if (!resolved.startsWith(path.resolve(dir) + path.sep)) return null;
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;
  return resolved;
}

/** Parse a data URL or raw base64 into a Buffer + detected mime. */
export function decodeBase64Image(input: string): { buffer: Buffer; mime?: string } {
  const m = input.match(/^data:([^;]+);base64,(.*)$/s);
  if (m) return { mime: m[1], buffer: Buffer.from(m[2], "base64") };
  return { buffer: Buffer.from(input, "base64") };
}

export { MAX_BYTES };
