// Custom color groups — persisted in localStorage, shared by every graph
// toolbar. Rules are {query, color}; first match wins; capped at 4.

import type { ColorGroup } from "./types";

const KEY = "sb.graphGroups";
export const MAX_GROUPS = 4;

export function loadGroups(): ColorGroup[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((g) => g && typeof g.query === "string" && typeof g.color === "string")
      .slice(0, MAX_GROUPS)
      .map((g) => ({ id: String(g.id || cryptoId()), query: g.query, color: g.color }));
  } catch {
    return [];
  }
}

export function saveGroups(groups: ColorGroup[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(groups.slice(0, MAX_GROUPS)));
  } catch {
    /* storage unavailable — groups just don't persist */
  }
}

export function cryptoId(): string {
  return Math.random().toString(36).slice(2, 9);
}
