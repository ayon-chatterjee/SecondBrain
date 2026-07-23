// Graceful visual-board capture (Whimsical/Figma/Miro, canvas apps). Run with:
//   npx tsx server/capture/visual.test.ts
//
// A public Whimsical board is a JS canvas — a server fetch only gets the title +
// an og:image preview + minimal text, NOT the diagram. We assert that such a
// page is detected as "visual-only" and rendered into an honest web note with
// the preview image + a callout — never an error. Uses a saved HTML fixture
// (no network) with an og:image and no article body.

import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readDom, isVisualOnlyPage, renderVisualBoardMarkdown } from "./extract.ts";
import { renderVisualBoard } from "./write.ts";
import type { ExtractedContent } from "./types.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = fs.readFileSync(path.join(here, "__fixtures__", "whimsical-board.html"), "utf8");

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

function main() {
  console.log("visual-board capture tests\n");
  const url = "https://whimsical.com/my-product-flow-ABC123";

  // 1) readDom pulls the og:image preview + description, finds ~no article text.
  {
    const r = readDom(fixture, url);
    assert.strictEqual(r.ok, false, "Readability finds no article body");
    assert.strictEqual(
      r.ogImage,
      "https://static.whimsical.com/thumbnails/abc123.png",
      "og:image preview extracted"
    );
    assert.strictEqual(r.ogDescription, "A flowchart of the onboarding experience.", "og:description extracted");
    assert.ok(r.text.trim().length < 40, "no readable article text");
    ok("readDom extracts og:image + description from a canvas page");
  }

  // 2) The page is classified visual-only (thin text + a preview image).
  {
    const r = readDom(fixture, url);
    assert.strictEqual(isVisualOnlyPage(r), true, "detected as visual-only");
    ok("isVisualOnlyPage flags a Whimsical board");
  }

  // 3) The rendered markdown saves the preview image + an honest, whimsical-tuned
  //    callout — and never a generic "couldn't read" error.
  {
    const r = readDom(fixture, url);
    const { markdown, note } = renderVisualBoardMarkdown(url, r.ogImage, r.ogDescription);
    assert.ok(markdown.includes("![preview](https://static.whimsical.com/thumbnails/abc123.png)"), "preview image saved");
    assert.ok(markdown.includes("A flowchart of the onboarding experience."), "description saved");
    assert.ok(/visual board/i.test(note), "callout names it a visual board");
    assert.ok(/boxes and arrows/i.test(note), "whimsical-tuned wording");
    assert.ok(/vision AI key|browser extension/i.test(note), "honest about what's coming");
    assert.ok(markdown.includes(`[Open the original page](${url})`), "links back to the original");
    assert.ok(!/couldn't|could not/i.test(markdown), "no error language");
    ok("renderVisualBoardMarkdown saves preview + honest, whimsical-tuned callout");
  }

  // 4) The full note (frontmatter + title + preview + callout) is a real web note.
  {
    const r = readDom(fixture, url);
    const { markdown } = renderVisualBoardMarkdown(url, r.ogImage, r.ogDescription);
    const content: ExtractedContent = {
      title: "My Product Flow",
      markdown,
      text: "My Product Flow",
      url,
      siteKind: "generic",
      meta: { host: "whimsical.com" },
      warnings: [],
      visualOnly: true,
    };
    const note = renderVisualBoard(content, "article");
    assert.ok(note.startsWith("---\n"), "has frontmatter");
    assert.ok(note.includes("type: web"), "typed as a web note");
    assert.ok(note.includes(`source: ${url}`), "records the source URL");
    assert.ok(note.includes("# My Product Flow"), "has a title heading");
    assert.ok(note.includes("![preview]"), "preview image present in the note");
    ok("renderVisualBoard wraps it into a proper web note");
  }

  // 5) Non-whimsical canvas apps (Figma/Miro) get a generic-but-honest callout.
  {
    const { note } = renderVisualBoardMarkdown(
      "https://www.figma.com/board/xyz",
      "https://figma.com/preview.png",
      ""
    );
    assert.ok(/visual page/i.test(note), "generic visual-page wording for non-whimsical");
    assert.ok(!/boxes and arrows/i.test(note), "whimsical-only phrasing not used elsewhere");
    ok("wording is generic for Figma/Miro, tuned for Whimsical");
  }

  console.log(`\n${passed} checks passed.`);
}

main();
