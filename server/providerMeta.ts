// Human-friendly display names for provider ids — shared by server-side
// warnings ("via Groq") and, mirrored, by the client badge component.

import type { ProviderId } from "../shared/types.ts";

const LABELS: Record<ProviderId, string> = {
  gemini: "Gemini",
  openai: "OpenAI",
  groq: "Groq",
  cerebras: "Cerebras",
  openrouter: "OpenRouter",
};

export function providerLabel(id: ProviderId): string {
  return LABELS[id] ?? id;
}
