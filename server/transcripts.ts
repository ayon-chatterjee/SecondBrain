// Transcript ladder — get a YouTube transcript as plain, timestamped TEXT
// WITHOUT watching the video, so capture works even when AI is off or the
// Gemini quota is exhausted. AI (if available) then only has to summarise and
// structure the text, which is ~50-100× cheaper than reading the video.
//
// The ladder tries cheap/free rungs in order and returns the first that yields
// cues:
//   1. youtubei.js captions  — free, no binary, but usually anti-bot-gated in 2026.
//   2. bundled yt-dlp binary — official standalone build in app/bin, downloads
//      the caption track directly as json3 and parses it locally.
// Returns null only when every rung comes up empty (then the caller can fall
// back to Gemini's native video reader).
//
// macOS note: the bundled yt-dlp is an ad-hoc-signed PyInstaller build. When a
// non-Terminal parent (our Node server) launches it, macOS runs a one-off
// security assessment that stalls in dyld/secinit for ~15-20s per spawn. It
// still completes, so timeouts here are deliberately generous. A Developer-ID-
// signed/notarised binary (in a shipped app) would not pay this tax.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { Innertube } from "youtubei.js";
import { APP_DIR } from "./paths.ts";

/** One transcript cue: absolute start time (whole seconds) + its text. */
export interface TranscriptSegment {
  startSec: number;
  text: string;
}

export type TranscriptVia = "captions" | "yt-dlp";

export interface TranscriptResult {
  segments: TranscriptSegment[];
  title?: string;
  via: TranscriptVia;
  /** A short, human note when a rung half-worked (e.g. yt-dlp errored) — the
   *  caller may surface it, but the ladder still continues past it. */
  warning?: string;
}

/** Absolute path to the bundled yt-dlp binary (app/bin/yt-dlp). */
export const YT_DLP_PATH = path.join(APP_DIR, "bin", "yt-dlp");

/** Is the bundled yt-dlp binary present and executable? (cheap, cached-free) */
export function ytDlpAvailable(): boolean {
  try {
    fs.accessSync(YT_DLP_PATH, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** yt-dlp --version, or null if the binary is missing / won't run. Used by the
 *  Settings status row so the app can show which transcript engine it has. */
export async function ytDlpVersion(): Promise<string | null> {
  if (!ytDlpAvailable()) return null;
  try {
    // Generous timeout: an ad-hoc-signed PyInstaller binary can take ~15-20s to
    // clear macOS's security check on its FIRST launch from a non-Terminal
    // parent (dyld/secinit stall). This runs once at boot and is non-blocking.
    const { stdout } = await run(YT_DLP_PATH, ["--version"], 60000);
    const v = stdout.trim().split(/\s+/)[0];
    return v || null;
  } catch {
    return null;
  }
}

/**
 * Walk the transcript ladder for a video. `canonicalUrl` should be the clean
 * https://www.youtube.com/watch?v=<id> form. Returns the first rung that yields
 * cues, or null if none do.
 */
export async function fetchTranscript(
  videoId: string,
  canonicalUrl: string
): Promise<TranscriptResult | null> {
  // Rung 1: youtubei.js captions. Free and fast when it works; swallow errors.
  try {
    const cap = await captionsRung(videoId);
    if (cap && cap.segments.length) return cap;
  } catch {
    /* anti-bot gated / no captions — fall through to yt-dlp */
  }

  // Rung 2: bundled yt-dlp.
  const viaDlp = await ytDlpRung(canonicalUrl);
  if (viaDlp && viaDlp.segments.length) return viaDlp;

  // Preserve a yt-dlp warning even when it produced no cues, so the caller can
  // explain why (e.g. binary present but the download failed).
  if (viaDlp?.warning) return { segments: [], via: "yt-dlp", warning: viaDlp.warning };
  return null;
}

// ---- Rung 1: youtubei.js captions ----------------------------------------

async function captionsRung(videoId: string): Promise<TranscriptResult | null> {
  if (!videoId) return null;
  const yt = await Innertube.create({ retrieve_player: false });
  const info = await yt.getInfo(videoId);
  const title = info.basic_info?.title || undefined;
  const tr: any = await info.getTranscript();
  const body: any = tr?.transcript?.content?.body;
  const raw: any[] = body?.initial_segments || body?.segments || [];
  const segments: TranscriptSegment[] = [];
  for (const s of raw) {
    const text = cleanCue(s?.snippet?.text || s?.text || "");
    if (!text) continue;
    const ms = Number(s?.start_ms ?? s?.start_time_ms ?? 0);
    segments.push({ startSec: Math.max(0, Math.floor(ms / 1000)), text });
  }
  if (!segments.length) return null;
  return { segments, title, via: "captions" };
}

// ---- Rung 2: bundled yt-dlp ----------------------------------------------

async function ytDlpRung(canonicalUrl: string): Promise<TranscriptResult | null> {
  if (!ytDlpAvailable()) return null; // binary missing → this rung is a no-op

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-ytdlp-"));
  try {
    // Step 1: probe metadata (title + which caption tracks exist). This lets us
    // download exactly ONE best track instead of `--sub-langs all`, which on
    // heavily-translated videos tries ~190 tracks and trips YouTube's 429 wall.
    let meta: any = null;
    try {
      const { stdout } = await run(YT_DLP_PATH, ["-J", "--skip-download", canonicalUrl], 120000);
      meta = JSON.parse(stdout);
    } catch (e) {
      // Couldn't even read the video (private / removed / network). Report it.
      return { segments: [], via: "yt-dlp", warning: shortErr(e) };
    }

    const title: string | undefined =
      typeof meta?.title === "string" && meta.title.trim() ? meta.title.trim() : undefined;
    const pick = chooseSubtitleLang(meta);
    if (!pick) {
      // No caption tracks at all — genuinely nothing to fetch.
      return { segments: [], via: "yt-dlp", title };
    }

    // Step 2: download just the chosen track as json3.
    try {
      await run(
        YT_DLP_PATH,
        [
          "--skip-download",
          "--write-subs",
          "--write-auto-subs",
          "--sub-format",
          "json3",
          "--sub-langs",
          pick.lang,
          "-o",
          path.join(tmpDir, "%(id)s"),
          canonicalUrl,
        ],
        120000
      );
    } catch (e) {
      return { segments: [], via: "yt-dlp", title, warning: shortErr(e) };
    }

    const file = findJson3(tmpDir, pick.lang);
    if (!file) return { segments: [], via: "yt-dlp", title };
    const segments = parseJson3(fs.readFileSync(file, "utf8"));
    if (!segments.length) return { segments: [], via: "yt-dlp", title };
    return { segments, title, via: "yt-dlp" };
  } finally {
    // Always clean the temp dir, success or failure.
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}

/**
 * Choose one caption language from yt-dlp's -J metadata. Preference order:
 *   1. a MANUAL track (human-written) over an AUTO one,
 *   2. within each, the video's own language first (user saves EN/HI/BN —
 *      never force English), then a sensible fallback (en, then whatever exists).
 * Auto-translation variants (codes like "ab-en") are avoided in favour of a
 * base track so we get the original spoken language, not a machine translation.
 */
export function chooseSubtitleLang(
  meta: any
): { lang: string; kind: "manual" | "auto" } | null {
  const manual = keysOf(meta?.subtitles);
  const auto = keysOf(meta?.automatic_captions);
  const videoLang = normLang(meta?.language);

  const manualBase = manual.filter((l) => !l.includes("-"));
  const autoBase = auto.filter((l) => !l.includes("-"));

  // 1. Manual, original language.
  if (videoLang && manual.includes(videoLang)) return { lang: videoLang, kind: "manual" };
  // 2. Manual, a base (non-translated) track — prefer en if present, else first.
  const manualPick = preferEnglishThenFirst(manualBase.length ? manualBase : manual);
  if (manualPick) return { lang: manualPick, kind: "manual" };
  // 3. Auto, original language.
  if (videoLang && auto.includes(videoLang)) return { lang: videoLang, kind: "auto" };
  // 4. Auto, a base track — prefer en, else first.
  const autoPick = preferEnglishThenFirst(autoBase.length ? autoBase : auto);
  if (autoPick) return { lang: autoPick, kind: "auto" };

  return null;
}

// ---- json3 parsing --------------------------------------------------------

/** Parse a YouTube json3 subtitle file into clean, timestamped segments. */
export function parseJson3(json: string): TranscriptSegment[] {
  let data: any;
  try {
    data = JSON.parse(json);
  } catch {
    return [];
  }
  const events: any[] = Array.isArray(data?.events) ? data.events : [];
  const out: TranscriptSegment[] = [];
  for (const ev of events) {
    const segs: any[] = Array.isArray(ev?.segs) ? ev.segs : [];
    if (!segs.length) continue;
    const text = cleanCue(segs.map((s) => s?.utf8 ?? "").join(""));
    if (!text) continue; // skips the "\n"-only separator events auto-captions emit
    const ms = Number(ev?.tStartMs ?? 0);
    out.push({ startSec: Math.max(0, Math.floor(ms / 1000)), text });
  }
  return out;
}

// ---- shared markdown builder ---------------------------------------------

/**
 * Build the timestamped `## [MM:SS]` transcript markdown from segments,
 * starting a new section roughly every `sectionGap` seconds. This mirrors the
 * section cadence used elsewhere so caption/yt-dlp transcripts read the same as
 * Gemini's. Cues are assumed sorted; callers may pre-filter by time for scoping.
 */
export function segmentsToMarkdown(segments: TranscriptSegment[], sectionGap = 45): string {
  let md = "";
  let lastStamp = -sectionGap - 1;
  for (const seg of segments) {
    if (seg.startSec - lastStamp >= sectionGap) {
      md += `\n\n## [${fmtTimestamp(seg.startSec)}]\n\n`;
      lastStamp = seg.startSec;
    }
    md += seg.text + " ";
  }
  return md.trim();
}

/** Join segment text into one plain string (for AI summary input). */
export function segmentsToPlainText(segments: TranscriptSegment[]): string {
  return segments.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim();
}

// ---- helpers --------------------------------------------------------------

/** Tidy one cue: collapse internal newlines/whitespace, trim. */
function cleanCue(s: string): string {
  return String(s).replace(/\s+/g, " ").trim();
}

function keysOf(o: any): string[] {
  return o && typeof o === "object" ? Object.keys(o) : [];
}

/** YouTube uses e.g. "en", "en-US", "hi"; normalise to a base lowercase code. */
function normLang(l: unknown): string {
  const s = String(l || "").trim().toLowerCase();
  return s;
}

function preferEnglishThenFirst(langs: string[]): string | null {
  if (!langs.length) return null;
  const en = langs.find((l) => l === "en" || l.startsWith("en"));
  return en || langs[0];
}

function findJson3(dir: string, lang: string): string | null {
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".json3"));
  } catch {
    return null;
  }
  if (!files.length) return null;
  // Prefer the exact language we asked for; else take whatever landed.
  const exact = files.find((f) => f.includes(`.${lang}.`));
  const chosen = exact || files[0];
  return path.join(dir, chosen);
}

function fmtTimestamp(totalSec: number): string {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** A short, readable snippet from a yt-dlp / spawn error for a warning. */
function shortErr(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  // execFile errors carry stderr; keep the last meaningful line, capped.
  const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
  const errLine = [...lines].reverse().find((l) => /error/i.test(l)) || lines[lines.length - 1] || raw;
  return errLine.replace(/^ERROR:\s*/i, "").slice(0, 200);
}

/**
 * Run a binary and collect its output. Uses `spawn` (not `execFile`) on
 * purpose: the PyInstaller-packed yt-dlp binary can leave a helper process
 * holding the stdout pipe open briefly, and execFile's timer treats that as the
 * command "hanging" and SIGTERMs it even though it finished. spawn + resolving
 * on `close` handles that cleanly. A manual timeout SIGKILLs a genuine hang.
 * Rejects with an Error whose message includes stderr for nonzero exits.
 */
function run(
  file: string,
  args: string[],
  timeoutMs: number
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const MAX = 96 * 1024 * 1024; // generous cap for long transcripts
    let out = "";
    let err = "";
    let killedForTimeout = false;
    let settled = false;

    const timer = setTimeout(() => {
      killedForTimeout = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    child.stdout.on("data", (d) => {
      out += d;
      if (out.length > MAX) {
        child.kill("SIGKILL");
        finish(() => reject(new Error("yt-dlp output too large")));
      }
    });
    child.stderr.on("data", (d) => {
      if (err.length < 64 * 1024) err += d; // keep only enough for a message
    });
    child.on("error", (e) => finish(() => reject(e)));
    child.on("close", (code) => {
      finish(() => {
        if (killedForTimeout) return reject(new Error("yt-dlp timed out"));
        if (code === 0) return resolve({ stdout: out, stderr: err });
        reject(new Error(err.trim() || `yt-dlp exited with code ${code}`));
      });
    });
  });
}
