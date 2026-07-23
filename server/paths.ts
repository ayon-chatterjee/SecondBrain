import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";

// Resolve project root. This file lives at <root>/app/server/paths.ts,
// so the project root is two levels up from the server dir.
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const APP_DIR = path.resolve(__dirname, "..");
export const ROOT_DIR = path.resolve(APP_DIR, "..");

export const DATA_DIR = path.join(ROOT_DIR, "data");
export const EXPORTS_DIR = path.join(ROOT_DIR, "exports");
export const DEFAULT_VAULT_DIR = path.join(ROOT_DIR, "vault");
export const DIST_DIR = path.join(APP_DIR, "dist");

export const CONFIG_PATH = path.join(DATA_DIR, "config.json");
export const EMBEDDINGS_PATH = path.join(DATA_DIR, "embeddings.json");

export function ensureDirs(vaultDir: string) {
  for (const dir of [DATA_DIR, EXPORTS_DIR, vaultDir, path.join(vaultDir, "Clippings")]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export const PORT = Number(process.env.PORT) || 4747;
