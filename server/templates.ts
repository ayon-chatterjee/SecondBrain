import fs from "node:fs";
import path from "node:path";
import { TEMPLATES_DIR } from "./vault.ts";

export interface TemplateVars {
  date?: string; // YYYY-MM-DD
  time?: string; // HH:MM
  title?: string;
}

/** Today's date as YYYY-MM-DD (local). */
function localDate(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Current time as HH:MM (local, 24h). */
function localTime(now = new Date()): string {
  return now.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
}

/**
 * Expand {{date}} {{time}} {{title}} in a template string. Unknown {{vars}}
 * are left untouched so nothing silently disappears.
 */
export function fillTemplate(src: string, vars: TemplateVars = {}): string {
  const now = new Date();
  const map: Record<string, string> = {
    date: vars.date ?? localDate(now),
    time: vars.time ?? localTime(now),
    title: vars.title ?? "",
  };
  return src.replace(/\{\{\s*(date|time|title)\s*\}\}/gi, (_m, key: string) => {
    const v = map[key.toLowerCase()];
    return v !== undefined ? v : _m;
  });
}

/** The three starter templates seeded into Templates/. */
const STARTER_TEMPLATES: Record<string, string> = {
  "Daily.md": `---
title: {{date}}
tags: [daily]
created: {{date}}
---

# {{date}}

← [[yesterday]] · [[tomorrow]] →

## On my mind

-

## Did today

-

## Notes

`,

  "Meeting.md": `---
title: {{title}}
tags: [meeting]
created: {{date}}
---

# {{title}}

- **When:** {{date}} {{time}}
- **With:**

## Agenda

-

## Notes

-

## Next steps

- [ ]
`,

  "Idea.md": `---
title: {{title}}
tags: [idea]
created: {{date}}
---

# {{title}}

> Captured {{date}} at {{time}}

**The idea in one line:**

## Why it might matter

-

## What to try next

- [ ]
`,
};

/**
 * Seed vault/Templates/ with Daily, Meeting, Idea templates. Only writes a
 * template file if it doesn't already exist, so a user's own edits are never
 * clobbered. Returns the names of newly created templates.
 */
export function seedTemplates(vaultDir: string): string[] {
  const dir = path.join(vaultDir, TEMPLATES_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const created: string[] = [];
  for (const [name, content] of Object.entries(STARTER_TEMPLATES)) {
    const abs = path.join(dir, name);
    if (fs.existsSync(abs)) continue;
    fs.writeFileSync(abs, content, "utf8");
    created.push(name);
  }
  return created;
}
