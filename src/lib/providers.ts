// Client-side provider metadata: labels, "Get a key" links, and per-provider
// capability notes. Mirrors the server's provider ids.

import type { ProviderId, RouterTask } from "../../shared/types";

export interface ProviderMeta {
  id: ProviderId;
  label: string;
  tagline: string; // one-line "what it's good at", plain language
  keyUrl: string;
  keyLabel: string;
  /** true for gemini/openai — the only providers that can make embeddings. */
  embeds: boolean;
  /** true if it can transcribe audio (Gemini native, Groq via Whisper). */
  transcribes: boolean;
  free?: boolean;
}

export const PROVIDERS: ProviderMeta[] = [
  {
    id: "gemini",
    label: "Gemini",
    tagline: "Google's free model — also reads YouTube videos and does embeddings.",
    keyUrl: "https://aistudio.google.com/app/apikey",
    keyLabel: "Get a free key from Google AI Studio",
    embeds: true,
    transcribes: true,
    free: true,
  },
  {
    id: "groq",
    label: "Groq",
    tagline: "Very fast, generous free tier. Great for formatting and voice notes.",
    keyUrl: "https://console.groq.com/keys",
    keyLabel: "Get a free key from Groq",
    embeds: false,
    transcribes: true,
    free: true,
  },
  {
    id: "cerebras",
    label: "Cerebras",
    tagline: "Big daily token budget — best for long summaries.",
    keyUrl: "https://cloud.cerebras.ai/",
    keyLabel: "Get a free key from Cerebras",
    embeds: false,
    transcribes: false,
    free: true,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    tagline: "One key, many free models. A dependable catch-all backup.",
    keyUrl: "https://openrouter.ai/keys",
    keyLabel: "Get a key from OpenRouter",
    embeds: false,
    transcribes: false,
    free: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    tagline: "Paid, but rock-solid. Does embeddings and transcription.",
    keyUrl: "https://platform.openai.com/api-keys",
    keyLabel: "Get an OpenAI key",
    embeds: true,
    transcribes: false,
  },
];

export function providerLabel(id: ProviderId): string {
  return PROVIDERS.find((p) => p.id === id)?.label ?? id;
}

// Friendly task names for the Advanced routing UI.
export const TASK_LABELS: Record<RouterTask, string> = {
  summarize: "Summaries",
  format: "Formatting text",
  "extract-entities": "Finding people & ideas",
  "topic-extract": "Pulling out a section",
  "capture-structure": "Structuring captures",
  "chat-reconstruct": "Reconstructing chat imports",
  ask: "Ask (chat with your notes)",
  dictate: "Voice dictation",
  embed: "Meaning-based search (embeddings)",
  video: "Reading YouTube videos",
  report: "Weekly & monthly reports",
  analyze: "Analysis (gaps, contradictions, compare)",
  flashcards: "Flashcards & quizzes",
  encyclopedia: "Encyclopedia pages",
};

export const ROUTABLE_TASKS: RouterTask[] = [
  "summarize",
  "format",
  "extract-entities",
  "topic-extract",
  "ask",
  "dictate",
  "embed",
  "video",
];

// The smart default order per task (must mirror server/router.ts SMART_DEFAULTS)
// so the UI can show the effective order when the user hasn't overridden it.
export const SMART_DEFAULTS: Record<RouterTask, ProviderId[]> = {
  summarize: ["cerebras", "gemini", "openrouter", "groq", "openai"],
  format: ["groq", "cerebras", "openrouter", "gemini", "openai"],
  "extract-entities": ["groq", "cerebras", "openrouter", "gemini", "openai"],
  "topic-extract": ["groq", "cerebras", "openrouter", "gemini", "openai"],
  "capture-structure": ["cerebras", "gemini", "openrouter", "groq", "openai"],
  "chat-reconstruct": ["cerebras", "gemini", "openrouter", "groq", "openai"],
  ask: ["cerebras", "gemini", "openrouter", "groq", "openai"],
  dictate: ["groq", "gemini", "openai"],
  embed: ["gemini", "openai"],
  video: ["gemini"],
  report: ["cerebras", "gemini", "openrouter", "groq", "openai"],
  analyze: ["cerebras", "gemini", "openrouter", "groq", "openai"],
  flashcards: ["cerebras", "gemini", "openrouter", "groq", "openai"],
  encyclopedia: ["cerebras", "gemini", "openrouter", "groq", "openai"],
};
