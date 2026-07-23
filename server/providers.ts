// Provider adapter interface + Gemini (default) and OpenAI implementations.
// Keys live in data/config.json and never leave the machine except to the
// chosen provider. Every AI feature must degrade gracefully with no key.

import type { Settings, ProviderId } from "../shared/types.ts";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface YouTubeIngestResult {
  title: string;
  summary: string;
  keyPoints: string[];
  transcriptMarkdown: string; // full transcript, timestamped ## sections
  thumbnail?: string;
}

/** Optional scoping for a YouTube ingest: a time range OR a topic to focus on. */
export interface YouTubeScope {
  /** Whole seconds; passed to Gemini as videoMetadata offsets (absolute video time). */
  startSec?: number;
  endSec?: number;
  /** Free-text topic — transcribe only the part(s) of the video about this. */
  topic?: string;
}

export interface TranscribeOptions {
  context?: string; // ~500 chars of surrounding note text, for tone matching
  mode: "dictation" | "voice-note";
}

export interface TranscribeResult {
  text: string; // cleaned, formatted transcription in the spoken language
  title?: string; // a short AI-chosen title (voice-note mode)
}

export interface Provider {
  name: ProviderId;
  /** Embed a batch of texts → array of vectors. */
  embed(texts: string[]): Promise<number[][]>;
  /** Chat completion → assistant text. `timeoutMs` overrides the default 60s
   *  for calls with large inputs (e.g. verbatim section extraction). */
  complete(messages: ChatMessage[], opts?: { timeoutMs?: number }): Promise<string>;
  /** Streaming chat completion → async iterator of text chunks. */
  stream(messages: ChatMessage[]): AsyncGenerator<string>;
  /** Read a YouTube URL natively (Gemini) → transcript note. Optional scope
   *  limits it to a time range or a topic. */
  ingestYouTube(url: string, scope?: YouTubeScope): Promise<YouTubeIngestResult>;
  /** Transcribe speech (WAV base64) → cleaned, formatted text. */
  transcribe(audioBase64: string, mime: string, opts: TranscribeOptions): Promise<TranscribeResult>;
}

/** Thrown when AI is requested but no key is configured. Routes turn this into
 *  a friendly, plain-English message pointing users to Settings. */
export class NoKeyError extends Error {
  constructor(msg = "No AI key configured.") {
    super(msg);
    this.name = "NoKeyError";
  }
}

/** Thrown for provider/network/API failures with a user-readable message. */
export class ProviderError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "ProviderError";
  }
}

/** Thrown on a 429 / rate limit — the router puts this provider on a cooldown
 *  and moves to the next one. Carries the offending provider id. */
export class RateLimitError extends Error {
  constructor(msg: string, public provider?: ProviderId) {
    super(msg);
    this.name = "RateLimitError";
  }
}

/** Thrown on a hard quota / token / context-length wall (413,
 *  insufficient_quota, context_length_exceeded). Router fails over. */
export class QuotaError extends Error {
  constructor(msg: string, public provider?: ProviderId) {
    super(msg);
    this.name = "QuotaError";
  }
}

/** Thrown when a provider cannot do a task at all (e.g. Cerebras has no audio
 *  transcription, OpenAI-compat has no native embeddings). The router SKIPS the
 *  provider for this task rather than treating it as a failure. */
export class UnsupportedTaskError extends Error {
  constructor(msg: string, public provider?: ProviderId) {
    super(msg);
    this.name = "UnsupportedTaskError";
  }
}

/** Map a raw provider error to a typed router error when it is a rate/quota/
 *  context wall; otherwise return it unchanged. Used by every adapter so the
 *  router sees consistent, typed failures regardless of which API spoke. */
export function classifyError(e: unknown, provider?: ProviderId): unknown {
  if (
    e instanceof RateLimitError ||
    e instanceof QuotaError ||
    e instanceof UnsupportedTaskError ||
    e instanceof NoKeyError
  ) {
    return e;
  }
  const msg = e instanceof Error ? e.message : String(e);
  // 429 / explicit rate-limit language → RateLimitError (cooldown-able).
  if (/\b429\b|too many requests|rate.?limit|resource_exhausted/i.test(msg)) {
    return new RateLimitError(msg, provider);
  }
  // 413 / token / context-length / insufficient_quota → QuotaError (failover).
  if (
    /\b413\b|insufficient_quota|context.?length|context_length_exceeded|maximum context|token.?limit|payload too large|request too large|\bquota\b/i.test(
      msg
    )
  ) {
    return new QuotaError(msg, provider);
  }
  return e;
}

const FRIENDLY_NO_KEY =
  "This feature uses AI, and no AI key is set up yet. Head to Settings and add a " +
  "free Gemini key (it takes about 2 minutes) to switch it on. Everything else — " +
  "your notes, links, graph, and word search — works without one.";

export function friendlyNoKeyMessage(): string {
  return FRIENDLY_NO_KEY;
}

async function fetchJson(url: string, init: RequestInit, timeoutMs = 60000): Promise<any> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    const text = await res.text();
    let json: any;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }
    if (!res.ok) {
      const msg = json?.error?.message || json?.error || `HTTP ${res.status}`;
      throw new ProviderError(String(msg));
    }
    return json;
  } finally {
    clearTimeout(t);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------- Gemini ----------------

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

class GeminiProvider implements Provider {
  name = "gemini" as const;
  constructor(private key: string, private chatModel: string, private embedModel: string) {}

  async embed(texts: string[]): Promise<number[][]> {
    if (!texts.length) return [];
    const out: number[][] = [];
    // batchEmbedContents handles multiple, but keep batches modest.
    const BATCH = 50;
    for (let i = 0; i < texts.length; i += BATCH) {
      const slice = texts.slice(i, i + BATCH);
      const body = {
        requests: slice.map((t) => ({
          model: `models/${this.embedModel}`,
          content: { parts: [{ text: t.slice(0, 8000) }] },
        })),
      };
      const json = await this.withBackoff(() =>
        fetchJson(
          `${GEMINI_BASE}/models/${this.embedModel}:batchEmbedContents?key=${this.key}`,
          { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
        )
      );
      for (const e of json.embeddings || []) out.push(e.values as number[]);
    }
    return out;
  }

  async complete(messages: ChatMessage[], opts?: { timeoutMs?: number }): Promise<string> {
    const { contents, systemInstruction } = toGeminiContents(messages);
    const json = await this.withBackoff(() =>
      fetchJson(
        `${GEMINI_BASE}/models/${this.chatModel}:generateContent?key=${this.key}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contents, systemInstruction }),
        },
        opts?.timeoutMs ?? 60000
      )
    );
    return extractGeminiText(json);
  }

  async *stream(messages: ChatMessage[]): AsyncGenerator<string> {
    const { contents, systemInstruction } = toGeminiContents(messages);
    const ctrl = new AbortController();
    const res = await fetch(
      `${GEMINI_BASE}/models/${this.chatModel}:streamGenerateContent?alt=sse&key=${this.key}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents, systemInstruction }),
        signal: ctrl.signal,
      }
    );
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      throw new ProviderError(parseErr(text) || `HTTP ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        const l = line.trim();
        if (!l.startsWith("data:")) continue;
        const payload = l.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const json = JSON.parse(payload);
          const txt = extractGeminiText(json);
          if (txt) yield txt;
        } catch {
          /* partial line, ignore */
        }
      }
    }
  }

  async ingestYouTube(url: string, scope?: YouTubeScope): Promise<YouTubeIngestResult> {
    // Gemini reads YouTube natively via file_data with the video URI. A time
    // range is passed as videoMetadata offsets on the SAME fileData part (REST
    // field casing verified live: camelCase videoMetadata/startOffset/endOffset).
    const hasTime = typeof scope?.startSec === "number" || typeof scope?.endSec === "number";
    const topic = scope?.topic?.trim();

    // Coverage line changes with the scope; timestamps ALWAYS stay absolute
    // (real video time), never offset-relative.
    let coverage: string;
    if (hasTime) {
      coverage =
        "covering ONLY the requested segment of the video, fully, in order. Transcribe this segment completely — do not skip or summarise any of it.";
    } else if (topic) {
      coverage = `covering ONLY the part(s) of the video that are about "${topic}", in order. Skip everything not about that topic. If the topic never comes up, return an empty "sections" array.`;
    } else {
      coverage = "covering the ENTIRE video from start to finish in order.";
    }
    const summaryLine =
      hasTime
        ? "a 2-3 sentence plain-English summary of THIS SEGMENT (string)"
        : topic
        ? `a 2-3 sentence plain-English summary of the part(s) about "${topic}" (string)`
        : "a 2-3 sentence plain-English summary (string)";

    const prompt = `You are given a YouTube video. Produce a JSON object with these exact keys:
"title": the video's title (string),
"summary": ${summaryLine},
"keyPoints": an array of 3-6 short bullet strings capturing the main takeaways of the transcribed portion,
"sections": an array of objects { "timestamp": "MM:SS", "heading": "short topic title", "text": "the full spoken content for this part of the video" } ${coverage}
Rules for "timestamp": use the ABSOLUTE time in the video (real elapsed time from the start of the video, e.g. "07:12"), never relative to a segment.
Rules for "text": transcribe the speech faithfully in the spoken language and script — do not translate, summarise, or drop content within the portion you are transcribing. Lightly remove pure filler (um, uh) and add natural paragraph breaks and punctuation; turn clear enumerations into Markdown lists. Keep the speaker's actual words.
Return ONLY the JSON object, no markdown fences.`;

    const fileDataPart: any = { fileData: { fileUri: url } };
    if (hasTime) {
      const vm: any = {};
      if (typeof scope!.startSec === "number") vm.startOffset = `${Math.max(0, Math.floor(scope!.startSec))}s`;
      if (typeof scope!.endSec === "number") vm.endOffset = `${Math.max(0, Math.floor(scope!.endSec))}s`;
      fileDataPart.videoMetadata = vm;
    }
    const body = {
      contents: [
        {
          role: "user",
          parts: [fileDataPart, { text: prompt }],
        },
      ],
      generationConfig: { responseMimeType: "application/json" },
    };
    const json = await this.withBackoff(() =>
      fetchJson(
        `${GEMINI_BASE}/models/${this.chatModel}:generateContent?key=${this.key}`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
        120000
      )
    );
    const raw = extractGeminiText(json);
    let data: any;
    try {
      data = JSON.parse(stripFences(raw));
    } catch {
      throw new ProviderError("Could not understand the video response. It may be private or too long for the free tier.");
    }
    const sections: any[] = Array.isArray(data.sections) ? data.sections : [];
    const transcriptMarkdown = sections
      .map((s) => `## [${s.timestamp || "00:00"}] ${s.heading || "Section"}\n\n${s.text || ""}`)
      .join("\n\n");
    return {
      title: data.title || "YouTube video",
      summary: data.summary || "",
      keyPoints: Array.isArray(data.keyPoints) ? data.keyPoints.map(String) : [],
      transcriptMarkdown,
    };
  }

  async transcribe(audioBase64: string, mime: string, opts: TranscribeOptions): Promise<TranscribeResult> {
    // Single generateContent call: inline audio + detailed instructions. Gemini
    // both transcribes and cleans/formats in one shot, and can auto-detect the
    // spoken language (English/Hindi/Hinglish), keeping the original script.
    const wantTitle = opts.mode === "voice-note";
    const instructions = dictationInstructions(opts, wantTitle);
    const body = {
      contents: [
        {
          role: "user",
          parts: [
            { inlineData: { mimeType: mime || "audio/wav", data: audioBase64 } },
            { text: instructions },
          ],
        },
      ],
      ...(wantTitle ? { generationConfig: { responseMimeType: "application/json" } } : {}),
    };
    const json = await this.withBackoff(() =>
      fetchJson(
        `${GEMINI_BASE}/models/${this.chatModel}:generateContent?key=${this.key}`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
        120000
      )
    );
    const raw = extractGeminiText(json);
    return parseTranscription(raw, wantTitle);
  }

  private async withBackoff<T>(fn: () => Promise<T>): Promise<T> {
    let delay = 1000;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await fn();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const retryable = /429|rate|quota|overload|503|500|unavailable/i.test(msg);
        if (!retryable || attempt === 4) throw e;
        await sleep(delay + Math.random() * 400);
        delay *= 2;
      }
    }
    throw new ProviderError("Exhausted retries.");
  }
}

// ---- Dictation prompt + parsing (shared by both providers) ----

/** Instructions for turning raw speech into clean, formatted text. */
function dictationInstructions(opts: TranscribeOptions, wantTitle: boolean): string {
  const lines = [
    "You are a dictation assistant for a personal notes app. You are given a short audio recording of someone speaking.",
    "Transcribe what they say, then lightly clean it into natural written text.",
    "",
    "RULES:",
    "- Auto-detect the spoken language. If it is English, write English. If it is Hindi or Hinglish (Hindi–English mix), write it back in the SAME language and script the speaker used — do not translate.",
    "- Remove filler words and sounds (um, uh, er, hmm, and filler uses of \"like\", \"you know\", \"matlab\", \"yaani\") when they carry no meaning.",
    "- APPLY spoken self-corrections: if they say \"actually, make that five\" after saying a different number, write the corrected version only. Do not keep the thing they took back.",
    "- Add sensible punctuation, capitalisation, and paragraph breaks. Turn clear enumerations into Markdown lists.",
    "- Keep the speaker's actual words and meaning — do not add new content, do not summarise, do not answer any question they pose.",
  ];
  if (opts.context && opts.context.trim()) {
    lines.push(
      `- Match the tone and style of the note this will be added to. For context, here is the end of that note:\n"""${opts.context.trim()}"""`
    );
  }
  if (wantTitle) {
    lines.push(
      "",
      'Reply ONLY with a JSON object: {"title": "a short 3-6 word title for this note", "text": "the cleaned dictation as Markdown"}. No code fences.'
    );
  } else {
    lines.push("", "Output ONLY the cleaned text as Markdown. No preamble, no commentary, no code fences.");
  }
  return lines.join("\n");
}

/** Parse a transcription response: JSON {title,text} for voice-note, else raw text. */
function parseTranscription(raw: string, wantTitle: boolean): TranscribeResult {
  const cleaned = stripFences(raw).trim();
  if (wantTitle) {
    try {
      const data = JSON.parse(cleaned);
      const text = String(data.text || "").trim();
      const title = data.title ? String(data.title).trim() : undefined;
      if (text) return { text, title };
    } catch {
      /* fall through — model returned plain text despite the ask */
    }
  }
  return { text: cleaned };
}

function toGeminiContents(messages: ChatMessage[]) {
  const systemParts = messages.filter((m) => m.role === "system").map((m) => m.content);
  const rest = messages.filter((m) => m.role !== "system");
  const contents = rest.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  const systemInstruction = systemParts.length ? { parts: [{ text: systemParts.join("\n\n") }] } : undefined;
  return { contents, systemInstruction };
}

function extractGeminiText(json: any): string {
  const cand = json?.candidates?.[0];
  const parts = cand?.content?.parts || [];
  return parts.map((p: any) => p.text || "").join("");
}

// ---------------- OpenAI ----------------

const OPENAI_BASE = "https://api.openai.com/v1";

class OpenAIProvider implements Provider {
  name = "openai" as const;
  constructor(
    private key: string,
    private chatModel: string,
    private embedModel: string,
    private transcribeModel = "gpt-4o-mini-transcribe"
  ) {}

  private headers() {
    return { "Content-Type": "application/json", Authorization: `Bearer ${this.key}` };
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (!texts.length) return [];
    const out: number[][] = [];
    const BATCH = 100;
    for (let i = 0; i < texts.length; i += BATCH) {
      const slice = texts.slice(i, i + BATCH).map((t) => t.slice(0, 8000));
      const json = await this.withBackoff(() =>
        fetchJson(`${OPENAI_BASE}/embeddings`, {
          method: "POST",
          headers: this.headers(),
          body: JSON.stringify({ model: this.embedModel, input: slice }),
        })
      );
      for (const d of json.data || []) out.push(d.embedding as number[]);
    }
    return out;
  }

  async complete(messages: ChatMessage[], opts?: { timeoutMs?: number }): Promise<string> {
    const json = await this.withBackoff(() =>
      fetchJson(
        `${OPENAI_BASE}/chat/completions`,
        {
          method: "POST",
          headers: this.headers(),
          body: JSON.stringify({ model: this.chatModel, messages }),
        },
        opts?.timeoutMs ?? 60000
      )
    );
    return json.choices?.[0]?.message?.content || "";
  }

  async *stream(messages: ChatMessage[]): AsyncGenerator<string> {
    const res = await fetch(`${OPENAI_BASE}/chat/completions`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ model: this.chatModel, messages, stream: true }),
    });
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      throw new ProviderError(parseErr(text) || `HTTP ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        const l = line.trim();
        if (!l.startsWith("data:")) continue;
        const payload = l.slice(5).trim();
        if (payload === "[DONE]") return;
        try {
          const json = JSON.parse(payload);
          const txt = json.choices?.[0]?.delta?.content || "";
          if (txt) yield txt;
        } catch {
          /* ignore */
        }
      }
    }
  }

  async ingestYouTube(_url: string, _scope?: YouTubeScope): Promise<YouTubeIngestResult> {
    // OpenAI cannot read YouTube natively; the ingest route handles the
    // youtubei.js transcript path and calls complete() for the summary.
    throw new ProviderError("OpenAI mode uses transcript scraping — handled by the ingest route.");
  }

  async transcribe(audioBase64: string, mime: string, opts: TranscribeOptions): Promise<TranscribeResult> {
    // Two steps: raw transcription via the audio endpoint (multipart), then a
    // chat cleanup pass applying the same dictation rules (self-corrections,
    // filler removal, formatting, language preservation).
    const bytes = Buffer.from(audioBase64, "base64");
    const form = new FormData();
    const blob = new Blob([bytes], { type: mime || "audio/wav" });
    form.append("file", blob, "dictation.wav");
    form.append("model", this.transcribeModel);
    const tr = await this.withBackoff(() =>
      fetchJson(
        `${OPENAI_BASE}/audio/transcriptions`,
        { method: "POST", headers: { Authorization: `Bearer ${this.key}` }, body: form as any },
        120000
      )
    );
    const rawText = String(tr.text || "").trim();
    if (!rawText) return { text: "" };

    const wantTitle = opts.mode === "voice-note";
    const cleanup = await this.complete([
      { role: "system", content: dictationInstructions(opts, wantTitle) },
      {
        role: "user",
        content: `Here is a raw speech-to-text transcript to clean up (apply all the rules above):\n\n${rawText}`,
      },
    ]);
    return parseTranscription(cleanup, wantTitle);
  }

  private async withBackoff<T>(fn: () => Promise<T>): Promise<T> {
    let delay = 1000;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await fn();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const retryable = /429|rate|quota|overload|503|500/i.test(msg);
        if (!retryable || attempt === 4) throw e;
        await sleep(delay + Math.random() * 400);
        delay *= 2;
      }
    }
    throw new ProviderError("Exhausted retries.");
  }
}

// ---------------- OpenAI-compatible (Groq / Cerebras / OpenRouter) ----------------

/** OpenAI-compatible chat endpoints. One adapter, parametrized by base URL —
 *  covers Groq, Cerebras, and OpenRouter (all speak /chat/completions). None of
 *  them embed, so `embed` throws UnsupportedTaskError → the router skips them
 *  for embeddings. Groq additionally hosts whisper-large-v3, so it gets a real
 *  `transcribe`; the others throw UnsupportedTaskError for audio. */
export interface OpenAICompatOptions {
  name: ProviderId;
  baseUrl: string; // e.g. "https://api.groq.com/openai/v1"
  key: string;
  chatModel: string;
  /** Whisper-style audio model, if this endpoint supports transcription. */
  transcribeModel?: string;
  /** Extra headers (OpenRouter likes a Referer/X-Title). */
  extraHeaders?: Record<string, string>;
}

class OpenAICompatProvider implements Provider {
  name: ProviderId;
  private baseUrl: string;
  private key: string;
  private chatModel: string;
  private transcribeModel?: string;
  private extraHeaders: Record<string, string>;

  constructor(opts: OpenAICompatOptions) {
    this.name = opts.name;
    this.baseUrl = opts.baseUrl.replace(/\/$/, "");
    this.key = opts.key;
    this.chatModel = opts.chatModel;
    this.transcribeModel = opts.transcribeModel;
    this.extraHeaders = opts.extraHeaders || {};
  }

  private headers() {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${this.key}`,
      ...this.extraHeaders,
    };
  }

  async embed(_texts: string[]): Promise<number[][]> {
    throw new UnsupportedTaskError(`${this.name} does not provide embeddings.`, this.name);
  }

  async complete(messages: ChatMessage[], opts?: { timeoutMs?: number }): Promise<string> {
    try {
      const json = await this.withBackoff(() =>
        fetchJson(
          `${this.baseUrl}/chat/completions`,
          {
            method: "POST",
            headers: this.headers(),
            body: JSON.stringify({ model: this.chatModel, messages }),
          },
          opts?.timeoutMs ?? 60000
        )
      );
      return json.choices?.[0]?.message?.content || "";
    } catch (e) {
      throw classifyError(e, this.name);
    }
  }

  async *stream(messages: ChatMessage[]): AsyncGenerator<string> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ model: this.chatModel, messages, stream: true }),
      });
    } catch (e) {
      throw classifyError(e, this.name);
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      const msg = parseErr(text) || `HTTP ${res.status}`;
      throw classifyError(new ProviderError(msg), this.name);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        const l = line.trim();
        if (!l.startsWith("data:")) continue;
        const payload = l.slice(5).trim();
        if (payload === "[DONE]") return;
        try {
          const json = JSON.parse(payload);
          const txt = json.choices?.[0]?.delta?.content || "";
          if (txt) yield txt;
        } catch {
          /* ignore partial lines */
        }
      }
    }
  }

  async ingestYouTube(_url: string, _scope?: YouTubeScope): Promise<YouTubeIngestResult> {
    throw new UnsupportedTaskError(`${this.name} cannot read YouTube videos natively.`, this.name);
  }

  async transcribe(audioBase64: string, mime: string, opts: TranscribeOptions): Promise<TranscribeResult> {
    if (!this.transcribeModel) {
      throw new UnsupportedTaskError(`${this.name} does not transcribe audio.`, this.name);
    }
    try {
      // OpenAI-compatible multipart /audio/transcriptions (Groq/whisper-large-v3).
      const bytes = Buffer.from(audioBase64, "base64");
      const form = new FormData();
      const blob = new Blob([bytes], { type: mime || "audio/wav" });
      form.append("file", blob, "dictation.wav");
      form.append("model", this.transcribeModel);
      const tr = await this.withBackoff(() =>
        fetchJson(
          `${this.baseUrl}/audio/transcriptions`,
          { method: "POST", headers: { Authorization: `Bearer ${this.key}`, ...this.extraHeaders }, body: form as any },
          120000
        )
      );
      const rawText = String(tr.text || "").trim();
      if (!rawText) return { text: "" };

      // Clean up with the same dictation rules via a chat pass.
      const wantTitle = opts.mode === "voice-note";
      const cleanup = await this.complete([
        { role: "system", content: dictationInstructions(opts, wantTitle) },
        {
          role: "user",
          content: `Here is a raw speech-to-text transcript to clean up (apply all the rules above):\n\n${rawText}`,
        },
      ]);
      return parseTranscription(cleanup, wantTitle);
    } catch (e) {
      throw classifyError(e, this.name);
    }
  }

  private async withBackoff<T>(fn: () => Promise<T>): Promise<T> {
    let delay = 1000;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        return await fn();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // Retry only transient blips here; rate/quota walls bubble up fast so
        // the router can fail over to the next provider without waiting.
        const transient = /\b(500|503)\b|overload|unavailable|network|fetch failed|econnreset/i.test(msg);
        if (!transient || attempt === 3) throw e;
        await sleep(delay + Math.random() * 400);
        delay *= 2;
      }
    }
    throw new ProviderError("Exhausted retries.");
  }
}

// ---------------- factory ----------------

const COMPAT_BASE: Record<"groq" | "cerebras" | "openrouter", string> = {
  groq: "https://api.groq.com/openai/v1",
  cerebras: "https://api.cerebras.ai/v1",
  openrouter: "https://openrouter.ai/api/v1",
};

/** Build ONE provider by id from the multi-provider config. Throws NoKeyError
 *  if that provider has no key. Used by the router to build each chain link. */
export function buildProviderById(id: ProviderId, cfg: Settings): Provider {
  const pc = cfg.providers[id];
  const key = (pc?.apiKey || "").trim();
  if (!key) throw new NoKeyError();
  if (id === "gemini") {
    return new GeminiProvider(key, pc.chatModel, pc.embeddingModel || "gemini-embedding-001");
  }
  if (id === "openai") {
    return new OpenAIProvider(key, pc.chatModel, pc.embeddingModel || "text-embedding-3-small");
  }
  // Groq / Cerebras / OpenRouter — OpenAI-compatible chat.
  return new OpenAICompatProvider({
    name: id,
    baseUrl: COMPAT_BASE[id],
    key,
    chatModel: pc.chatModel,
    // Only Groq hosts Whisper audio transcription.
    transcribeModel: id === "groq" ? "whisper-large-v3" : undefined,
    extraHeaders:
      id === "openrouter"
        ? { "HTTP-Referer": "http://localhost:4747", "X-Title": "Second Brain" }
        : undefined,
  });
}

/** Build the active provider, or throw NoKeyError if no key is configured.
 *  Legacy single-provider path — still used by test-connection. Prefers the new
 *  providers block, falling back to the legacy top-level fields. */
export function getProvider(cfg: Settings): Provider {
  const primary = cfg.provider === "openai" ? "openai" : "gemini";
  const pc = cfg.providers?.[primary];
  const key = (pc?.apiKey || (primary === "openai" ? cfg.openai.apiKey : cfg.gemini.apiKey) || "").trim();
  if (!key) throw new NoKeyError();
  return buildProviderById(primary, cfg);
}

function stripFences(s: string): string {
  return s
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

function parseErr(text: string): string {
  try {
    const j = JSON.parse(text);
    return j?.error?.message || j?.error || "";
  } catch {
    return "";
  }
}
