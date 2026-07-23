import fs from "node:fs";
import path from "node:path";

/** Seed the vault with 3 interlinked starter notes if it is empty. */
export function seedIfEmpty(vaultDir: string): boolean {
  const hasMarkdown = anyMarkdown(vaultDir);
  if (hasMarkdown) return false;

  fs.mkdirSync(vaultDir, { recursive: true });
  const today = new Date().toISOString().slice(0, 10);

  const notes: Record<string, string> = {
    "Welcome to your Second Brain.md": `---
title: Welcome to your Second Brain
tags: [start-here]
created: ${today}
---

# Welcome to your Second Brain 👋

This is your own private thinking space. Everything here is saved as plain
text on your computer — no accounts, no cloud, nothing locked away.

## What you can do here

- **Search everything from the Home page** — it's the big box at the top. One
  search brings back matching notes, the exact passages inside them, the people
  and ideas they mention, and things you'd half-forgotten — and draws a little
  map you can poke around. Every result tells you *why* it turned up.
- **Write notes** the way you'd jot things in a notebook.
- **Link ideas together** so related thoughts stay connected. See [[How linking works]].
- **Paste a link** to a web article or YouTube video and it becomes a note you
  can read, search, and connect. See [[Try pasting a link]].
- **See the big picture** on the Graph page, where every note is a dot and every
  link is a line.
- **Ask questions** about everything you've saved, once you add a free AI key
  in Settings.

## A gentle first step

Open [[How linking works]] to learn the one trick that makes this whole thing
feel magical. It takes about a minute.

> Tip: these notes are ordinary Markdown files. Obsidian, or any text editor,
> can open them too. You're never stuck.
`,

    "How linking works.md": `---
title: How linking works
tags: [start-here, basics]
created: ${today}
---

# How linking works

The one idea that makes a "second brain" click: **connect your notes**.

## Making a link

Type two square brackets and start a note's name:

\`\`\`
[[
\`\`\`

A little menu pops up. Pick a note, and you've made a link. For example, this
note links back to [[Welcome to your Second Brain]].

When you link from one note to another, the other note automatically shows a
**"Mentioned in"** list — so you can always find your way back. That backwards
connection is called a *backlink*, and you never have to make it by hand.

## Why it matters

Instead of ideas sitting alone in separate files, they form a little web. Over
time that web becomes a map of how *you* think. The [[Graph]] page — wait, that
one you make yourself! Try creating a note called "Graph" and link to it.

## What's next

Ready to add something from the web? Head to [[Try pasting a link]].
`,

    "Try pasting a link.md": `---
title: Try pasting a link
tags: [start-here, capture]
created: ${today}
---

# Try pasting a link

You don't only write notes here — you can **capture** things from around the web.

## From a website

On the Home page, find the **Quick Capture** card and paste the address of any
article. Second Brain reads the page, strips away the ads and clutter, and saves
the clean text as a brand-new note in your **Clippings** folder. It's now yours:
searchable, editable, and linkable — just like [[How linking works]] describes.

## From YouTube

Paste a YouTube link the same way. With a free AI key added in Settings, Second
Brain fetches the video's transcript and saves the whole thing as a note, broken
into sections with timestamps, plus a short summary at the top.

> No key yet? No problem. Website capture works without one. YouTube transcripts
> and AI summaries switch on the moment you add a free key in **Settings**.

## Tying it all together

Every captured page can be woven into your web of ideas. Link a saved article to
your own notes and watch your [[Welcome to your Second Brain]] map grow.
`,
  };

  for (const [name, content] of Object.entries(notes)) {
    fs.writeFileSync(path.join(vaultDir, name), content, "utf8");
  }
  return true;
}

function anyMarkdown(dir: string): boolean {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (anyMarkdown(full)) return true;
    } else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) {
      return true;
    }
  }
  return false;
}
