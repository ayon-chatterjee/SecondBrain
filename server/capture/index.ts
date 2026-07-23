// The Knowledge Object pipeline: source → extract → structure → write note →
// suggested links. Every AI pass goes through the V5 router (failover). Keyless
// or quota-paused → a readable note is still saved (degraded), with a warning.

import type { Settings, NoteType, ProviderId } from "../../shared/types.ts";
import { NoKeyError, ProviderError } from "../providers.ts";
import type { ProviderRouter } from "../router.ts";
import type { VaultStore } from "../vault.ts";
import type { EmbeddingEngine } from "../embeddings.ts";
import type { EntityEngine } from "../entities.ts";
import { usableProviders } from "../config.ts";
import { providerLabel } from "../providerMeta.ts";
import { isQuotaError } from "../quota.ts";
import { extract } from "./extract.ts";
import { structure, structureChat } from "./structure.ts";
import {
  renderKnowledgeObject,
  renderDegraded,
  renderVisualBoard,
  renderChatNote,
  renderDegradedChat,
  insertRelatedLinks,
} from "./write.ts";
import { suggestLinks } from "./links.ts";
import { fetchChat, isChatShareUrl, type ChatConversation } from "./chat.ts";
import type { CaptureResult, CaptureSource, CaptureType, SuggestedLink } from "./types.ts";

export interface CaptureEngines {
  store: VaultStore;
  engine: EmbeddingEngine;
  entities: EntityEngine;
  router: ProviderRouter;
}

export interface CaptureOptions {
  captureType?: CaptureType;
  scope?: string; // reserved (topic/time) — reserved for YouTube-style scoping
  output?: "note" | "content";
  /** Folder to save into (default "Clippings"). */
  folder?: string;
  /** Chat-only: override the page fetcher (tests inject fixtures). */
  fetchImpl?: import("./chat.ts").FetchImpl;
  /** Already-rendered page from the browser extension (login/JS-gated chats).
   *  When present, the chat pipeline structures THIS instead of re-fetching. */
  suppliedHtml?: string;
  suppliedContent?: string;
}

const VALID_TYPES: CaptureType[] = [
  "article",
  "summary",
  "key-ideas",
  "quotes",
  "technical",
  "faq",
  "pricing",
  "selection",
];

function coerceCaptureType(t: unknown, hasSelection: boolean): CaptureType {
  const s = String(t || "").trim();
  if ((VALID_TYPES as string[]).includes(s)) return s as CaptureType;
  return hasSelection ? "selection" : "article";
}

/**
 * Run the full capture pipeline for a source. Returns the (saved) note + the
 * suggested internal links (proposals — NOT applied). When `output === "content"`
 * nothing is written to disk and `noteId` is "".
 */
export async function capture(
  cfg: Settings,
  source: CaptureSource,
  engines: CaptureEngines,
  opts: CaptureOptions = {}
): Promise<CaptureResult> {
  const { store, engine, entities, router } = engines;
  const warnings: string[] = [];
  const captureType = coerceCaptureType(opts.captureType, Boolean(source.selection));
  const folder = opts.folder || "Clippings";

  // 1) Extract raw content (throws only for an unreachable URL).
  const content = await extract(source);
  warnings.push(...content.warnings);

  // 1b) Visual-only page (Whimsical/Figma/Miro, canvas apps): there's no article
  //     text to structure — save the preview image + honest callout verbatim,
  //     regardless of whether an AI key is set. Skips the AI pass entirely.
  if (content.visualOnly) {
    const markdown = renderVisualBoard(content, captureType);
    if (opts.output === "content") {
      return { noteId: "", title: content.title, type: "web", markdown, suggestedLinks: [], warnings, degraded: false };
    }
    const vid = store.uniqueId(content.title || "Visual board", folder);
    const vmeta = store.write(vid, markdown);
    return { noteId: vmeta.id, title: vmeta.title, type: "web", markdown, suggestedLinks: [], warnings, degraded: false };
  }

  // 2) Structure via the router (failover). Degrade on keyless / quota / error.
  let markdown: string;
  let noteType: NoteType = content.url ? "web" : "note";
  let degraded = false;
  let viaProvider: ProviderId | null = null;
  let ko: Awaited<ReturnType<typeof structure>>["ko"] | null = null;

  if (usableProviders(cfg).length === 0) {
    // Keyless: save a readable note now, structuring fills in later.
    markdown = renderDegraded(content, captureType);
    degraded = true;
    warnings.push(
      "Saved the readable content — AI structuring will fill in the summary, key ideas, and links on the next sync (no AI key is set up yet)."
    );
  } else {
    try {
      const res = await structure(cfg, router, content, captureType);
      ko = res.ko;
      viaProvider = res.providerId;
      noteType = ko.noteType;
      markdown = renderKnowledgeObject(ko, content, captureType);
      if (viaProvider && viaProvider !== "gemini") {
        warnings.push(`Structured via ${providerLabel(viaProvider)}.`);
      }
    } catch (e) {
      if (e instanceof NoKeyError || isQuotaError(e)) {
        markdown = renderDegraded(content, captureType);
        degraded = true;
        warnings.push(
          "Saved the readable content — the AI structuring step was skipped (today's free AI limit was reached). It'll fill in on the next sync."
        );
      } else {
        // A non-quota AI failure: still save the readable note rather than fail.
        markdown = renderDegraded(content, captureType);
        degraded = true;
        warnings.push("Saved the readable content — the AI structuring step was unavailable just now.");
      }
    }
  }

  // Content-only mode: hand back markdown, write nothing, no links.
  if (opts.output === "content") {
    return {
      noteId: "",
      title: content.title,
      type: noteType,
      markdown,
      suggestedLinks: [],
      warnings,
      degraded,
    };
  }

  // 3) Write the note.
  const id = store.uniqueId(content.title || "Capture", folder);
  const meta = store.write(id, markdown);

  // 4) Suggested links (proposals only). Best-effort — never fails the capture.
  //    Re-embed first so the new note joins the index and semantic search works.
  let suggestedLinks: SuggestedLink[] = [];
  if (ko) {
    try {
      if (engine.hasEmbeddings || usableProviders(cfg).length > 0) {
        // Best-effort reindex so the fresh note (and its neighbours) are current.
        await engine.reindex(cfg).catch(() => {});
      }
      suggestedLinks = await suggestLinks(cfg, engine, entities, ko, {
        excludeId: id,
        excludeTitle: content.title,
      });
    } catch {
      /* links are a nicety; ignore failures */
    }
  }

  return {
    noteId: meta.id,
    title: meta.title,
    type: noteType,
    markdown,
    suggestedLinks,
    warnings,
    degraded,
  };
}

/**
 * Chat Import (V6 P2). Fetch a public AI-chat share URL → reconstruct the
 * conversation → structure it into the chat sections → write ONE note → suggest
 * links. Degrades keyless/quota to a saved transcript, and throws a friendly
 * ProviderError for private/expired/404 links.
 */
export async function captureChat(
  cfg: Settings,
  url: string,
  engines: CaptureEngines,
  opts: CaptureOptions = {}
): Promise<CaptureResult> {
  const { store, engine, entities, router } = engines;
  const warnings: string[] = [];
  const folder = opts.folder || "Clippings";
  const aiAvailable = usableProviders(cfg).length > 0;

  // 1) Fetch + reconstruct (structured parse → AI fallback → degraded text).
  const chat: ChatConversation = await fetchChat(url, {
    cfg,
    router,
    aiAvailable,
    fetchImpl: opts.fetchImpl,
    suppliedHtml: opts.suppliedHtml,
    suppliedContent: opts.suppliedContent,
  });
  if (chat.reconstructed) {
    warnings.push("The conversation was reconstructed from the page text (no embedded transcript was available).");
  }

  // 2) Structure via the router; degrade on keyless / quota / error / no-messages.
  let markdown: string;
  let degraded = false;
  let viaProvider: ProviderId | null = null;
  let ko: Awaited<ReturnType<typeof structureChat>>["ko"] | null = null;

  const canStructure = aiAvailable && chat.messages.length >= 1;
  if (!canStructure) {
    markdown = renderDegradedChat(chat, url);
    degraded = true;
    if (!aiAvailable) {
      warnings.push(
        "Saved the conversation — AI structuring (summary, key learnings, links) will fill in on the next sync (no AI key is set up yet)."
      );
    } else {
      warnings.push("Saved the conversation text — it couldn't be fully structured, but it's saved and searchable.");
    }
  } else {
    try {
      const res = await structureChat(cfg, router, chat);
      ko = res.ko;
      viaProvider = res.providerId;
      markdown = renderChatNote(ko, chat, url);
      if (viaProvider && viaProvider !== "gemini") {
        warnings.push(`Structured via ${providerLabel(viaProvider)}.`);
      }
    } catch (e) {
      if (e instanceof NoKeyError || isQuotaError(e)) {
        markdown = renderDegradedChat(chat, url);
        degraded = true;
        warnings.push(
          "Saved the conversation — the AI structuring step was skipped (today's free AI limit was reached). It'll fill in on the next sync."
        );
      } else {
        markdown = renderDegradedChat(chat, url);
        degraded = true;
        warnings.push("Saved the conversation — the AI structuring step was unavailable just now.");
      }
    }
  }

  if (opts.output === "content") {
    return { noteId: "", title: chat.title, type: "web", markdown, suggestedLinks: [], warnings, degraded };
  }

  // 3) Write the note.
  const id = store.uniqueId(chat.title || "Chat", folder);
  const meta = store.write(id, markdown);

  // 4) Suggested links (proposals only). Best-effort.
  let suggestedLinks: SuggestedLink[] = [];
  if (ko) {
    try {
      if (engine.hasEmbeddings || usableProviders(cfg).length > 0) {
        await engine.reindex(cfg).catch(() => {});
      }
      suggestedLinks = await suggestLinks(cfg, engine, entities, ko, {
        excludeId: id,
        excludeTitle: chat.title,
      });
    } catch {
      /* links are a nicety */
    }
  }

  return { noteId: meta.id, title: meta.title, type: "web", markdown, suggestedLinks, warnings, degraded };
}

/**
 * Apply approved links: insert [[wikilinks]] for `targetTitles` into a
 * "Related notes" section of `noteId`, via the vault's normal save path (so
 * history/index/graph update). Returns the updated note id + how many were added.
 */
export function applyLinks(
  store: VaultStore,
  noteId: string,
  targetTitles: string[]
): { ok: boolean; added: number } {
  const note = store.get(noteId);
  if (!note) throw new ProviderError("That note no longer exists.");
  const titles = targetTitles.map((t) => String(t || "").trim()).filter(Boolean);
  if (!titles.length) return { ok: true, added: 0 };
  const updated = insertRelatedLinks(note.raw, titles);
  if (updated === note.raw) return { ok: true, added: 0 };
  store.write(noteId, updated);
  return { ok: true, added: titles.length };
}

/** Map a legacy /api/ingest request onto a capture source (back-compat).
 *  `content`/`html` carry already-rendered page data from the browser extension
 *  so the extractor structures THAT instead of doing a server-side fetch. */
export function sourceFromUrl(
  url: string,
  selection?: string,
  title?: string,
  supplied?: { content?: string; html?: string }
): CaptureSource {
  return {
    kind: "url",
    value: url,
    selection,
    title,
    content: supplied?.content,
    html: supplied?.html,
  };
}
