// V6 Universal Capture — the Knowledge Object type + shared capture types.
//
// A capture goes: source → extract (raw content + metadata) → structure (AI,
// via the router's "capture-structure" task) → ONE markdown note (rich
// frontmatter + standard body sections) → suggested internal links (proposals).

import type { NoteType } from "../../shared/types.ts";

/** The kind of thing being captured. Drives site-type prompt hints + frontmatter.
 *  Kept intentionally open-ended (string) so later phases add kinds without a
 *  breaking change; these are the ones Phase 1 recognises. */
export type CaptureKind =
  | "article"
  | "blog"
  | "github"
  | "reddit"
  | "x"
  | "linkedin"
  | "product"
  | "paper"
  | "docs"
  | "chat"
  | "youtube"
  | "generic";

/** What the user wants OUT of the capture — maps to structuring emphasis. */
export type CaptureType =
  | "article" // Entire article — full structured note
  | "summary" // Summary only
  | "key-ideas" // Key ideas / learnings
  | "quotes" // Important quotes
  | "technical" // Technical concepts (code, APIs, definitions)
  | "faq" // FAQ (questions & answers)
  | "pricing" // Pricing (plans, tiers, numbers)
  | "selection"; // Only the selected text the user passed in

/** Where the capture came from. Phase 1 handles url + selection + paste. */
export interface CaptureSource {
  kind: "url" | "paste" | "selection" | "file";
  /** For url: the address. For paste/selection: the raw text/markdown. */
  value: string;
  /** Optional selected text passed alongside a url (browser selection). */
  selection?: string;
  /** Optional page title hint (from the browser). */
  title?: string;
  /** Already-rendered content from the browser extension. When present, the
   *  extractor uses THIS instead of a server-side fetch — the extension is the
   *  only way to capture login/JS-gated pages (AI chats, paywalled articles).
   *  `content` is plain text / markdown; `html` is raw page HTML (Readability'd). */
  content?: string;
  html?: string;
}

/** Raw content pulled from a source, before AI structuring. */
export interface ExtractedContent {
  title: string;
  /** Clean markdown body (Readability/turndown, or the raw paste). */
  markdown: string;
  /** Plain-text version (for prompts / embeddings), capped by the caller. */
  text: string;
  url?: string;
  siteKind: CaptureKind;
  /** Source-specific metadata to seed frontmatter (author, channel, host…). */
  meta: Record<string, string>;
  /** Non-fatal notes to surface to the user (e.g. "page was JS-heavy"). */
  warnings: string[];
  /** True for a visual-only page (Whimsical/Figma/Miro, canvas apps): text
   *  extraction found ~nothing but a preview image exists. When set, the pipeline
   *  saves the preview + an honest callout verbatim and skips AI structuring
   *  (there's no article text to structure). */
  visualOnly?: boolean;
}

/** One atomic idea — becomes a `### ` block so it's individually searchable. */
export interface AtomicNote {
  title: string;
  body: string;
}

/**
 * The Knowledge Object: the structured result of a capture. Only the sections
 * that apply are populated; the writer emits just those. All fields are the AI's
 * best structuring of the extracted content — never invented facts.
 */
export interface KnowledgeObject {
  /** Note type for frontmatter + graph (maps CaptureKind → the vault's 3 types). */
  noteType: NoteType;
  captureKind: CaptureKind;
  title: string;
  summary: string;
  keyIdeas: string[];
  quotes: string[];
  /** Fenced code blocks, each with an optional language tag. */
  code: { language: string; content: string }[];
  /** External links/resources mentioned in the source. */
  resources: { title: string; url: string }[];
  /** Named entities — people, orgs, products, concepts… */
  entities: string[];
  atomicNotes: AtomicNote[];
  /** Suggested tags (lowercase-hyphenated). */
  tags: string[];
  /** Source-specific extra sections, e.g. { "Pricing": "...md...", "FAQ": "..." }. */
  sourceSpecific: Record<string, string>;
  /** Chat-only: the questions the user asked, in order. Empty for non-chats. */
  questionsAsked?: string[];
  /** Chat-only: named topics/concepts the conversation referenced. */
  referencedTopics?: string[];
}

/** A proposed internal link to an existing note — shown in the approval modal. */
export interface SuggestedLink {
  noteId: string;
  title: string;
  why: string;
}

/** The result of a capture, returned by the pipeline + /api/capture. */
export interface CaptureResult {
  /** The saved note's id ("" when output === "content"). */
  noteId: string;
  title: string;
  type: NoteType;
  /** Full note markdown (always present; the ONLY payload when output=content). */
  markdown: string;
  suggestedLinks: SuggestedLink[];
  warnings: string[];
  /** True when structuring was skipped (keyless / quota) → readable note saved. */
  degraded: boolean;
}
