// V8-P1 database engine unit tests — real VaultStore over a throwaway temp
// vault, no AI, fully keyless. Run with:  npx tsx server/db.test.ts
//
// Covers:
//   • property type inference from sample frontmatter (number/date/select/
//     checkbox/list/link/text)
//   • a view query with folder+tag+predicate filter + sort + group returns the
//     correct rows in the correct order/groups
//   • setFrontmatterKey (the surgical PATCH primitive) changes ONLY the target
//     key and leaves body + every other frontmatter line byte-identical

import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { VaultStore } from "./vault.ts";
import { DatabaseEngine, setFrontmatterKey } from "./db.ts";

let passed = 0;
function ok(name: string) {
  passed++;
  console.log(`  ✓ ${name}`);
}

function tmpVault(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sb-db-test-"));
}

function writeNote(root: string, rel: string, content: string) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

// ---------------------------------------------------------------------------
// 1. Property type inference
// ---------------------------------------------------------------------------
{
  const root = tmpVault();
  writeNote(
    root,
    "Projects/Alpha.md",
    `---
title: Alpha
status: active
priority: 3
due: 2026-08-01
done: false
tags: [work, urgent]
owner: "[[Jane Doe]]"
---
Body A
`
  );
  writeNote(
    root,
    "Projects/Beta.md",
    `---
title: Beta
status: active
priority: 1
due: 2026-09-15
done: true
tags: [work]
owner: "[[John Roe]]"
---
Body B
`
  );
  writeNote(
    root,
    "Projects/Gamma.md",
    `---
title: Gamma
status: done
priority: 2
due: 2026-07-01
done: true
tags: [personal]
---
Body C
`
  );

  const store = new VaultStore(root);
  store.rebuild();
  const db = new DatabaseEngine(store);
  const props = db.properties();
  const byKey = new Map(props.map((p) => [p.key, p]));

  assert.equal(byKey.get("priority")!.type, "number", "priority → number");
  assert.equal(byKey.get("due")!.type, "date", "due → date");
  assert.equal(byKey.get("done")!.type, "checkbox", "done → checkbox");
  assert.equal(byKey.get("tags")!.type, "list", "tags → list");
  assert.equal(byKey.get("owner")!.type, "link", "owner → link (wikilink)");
  // status has 2 distinct values ("active","done") across 3 notes → select (enum).
  assert.equal(byKey.get("status")!.type, "select", "status → select (enum)");
  assert.deepEqual(
    [...byKey.get("status")!.sampleValues].sort(),
    ["active", "done"],
    "status sampleValues"
  );
  assert.equal(byKey.get("priority")!.count, 3, "priority count = 3");
  // title is structural — never an indexed property.
  assert.ok(!byKey.has("title"), "title excluded from property index");

  fs.rmSync(root, { recursive: true, force: true });
  ok("property type inference (number/date/checkbox/list/link/select)");
}

// ---------------------------------------------------------------------------
// 2. View query: filter + sort + group
// ---------------------------------------------------------------------------
{
  const root = tmpVault();
  // In-folder, tagged, active → should match; plus decoys that must be excluded.
  writeNote(root, "Work/A.md", `---\ntitle: A\nstatus: active\npriority: 2\ntags: [proj]\n---\nA\n`);
  writeNote(root, "Work/B.md", `---\ntitle: B\nstatus: active\npriority: 5\ntags: [proj]\n---\nB\n`);
  writeNote(root, "Work/C.md", `---\ntitle: C\nstatus: done\npriority: 9\ntags: [proj]\n---\nC\n`); // wrong status
  writeNote(root, "Work/D.md", `---\ntitle: D\nstatus: active\npriority: 1\ntags: [other]\n---\nD\n`); // wrong tag
  writeNote(root, "Home/E.md", `---\ntitle: E\nstatus: active\npriority: 4\ntags: [proj]\n---\nE\n`); // wrong folder

  const store = new VaultStore(root);
  store.rebuild();
  const db = new DatabaseEngine(store);

  const result = db.runViewConfig({
    name: "Active Work",
    viewType: "table",
    source: {
      folders: ["Work"],
      tags: ["proj"],
      predicates: [{ key: "status", op: "=", value: "active" }],
    },
    columns: ["status", "priority"],
    sort: { key: "priority", dir: "asc" },
    group: "status",
  });

  const titles = result.rows.map((r) => r.title);
  assert.deepEqual(titles, ["A", "B"], "only A,B match (folder+tag+status), sorted by priority asc");
  assert.equal(result.rows[0].cells.priority, 2, "first row cell = priority 2");
  assert.deepEqual(result.columns, ["status", "priority"], "columns preserved");
  assert.ok(result.groups && result.groups.length === 1, "one group (all active)");
  assert.equal(result.groups![0].key, "active", "group key = active");
  assert.equal(result.groups![0].rows.length, 2, "group has 2 rows");

  // Numeric predicate + desc sort.
  const hi = db.runViewConfig({
    name: "High priority",
    viewType: "table",
    source: { predicates: [{ key: "priority", op: ">=", value: 4 }] },
    columns: ["priority"],
    sort: { key: "priority", dir: "desc" },
  });
  assert.deepEqual(
    hi.rows.map((r) => r.title),
    ["C", "B", "E"],
    "priority>=4 desc → C(9),B(5),E(4)"
  );

  fs.rmSync(root, { recursive: true, force: true });
  ok("view query: folder+tag+predicate filter, sort, group, numeric predicate");
}

// ---------------------------------------------------------------------------
// 3. Surgical single-key frontmatter edit (byte-preserving)
// ---------------------------------------------------------------------------
{
  const raw = `---
title: My Note
status: draft
priority: 2
tags: [a, b]
created: 2026-07-15
---

# My Note

Body stays [[Linked]] exactly the same.
Second line.
`;

  // Change only "status".
  const changed = setFrontmatterKey(raw, "status", "active");
  assert.ok(changed.includes("status: active"), "status updated");
  assert.ok(!changed.includes("status: draft"), "old status gone");
  // Every OTHER line is byte-identical.
  const rawLines = raw.split("\n");
  const newLines = changed.split("\n");
  assert.equal(newLines.length, rawLines.length, "line count unchanged");
  for (let i = 0; i < rawLines.length; i++) {
    if (rawLines[i].startsWith("status:")) continue;
    assert.equal(newLines[i], rawLines[i], `line ${i} byte-identical: ${JSON.stringify(rawLines[i])}`);
  }

  // Adding a brand-new key inserts it as the last frontmatter line, body intact.
  const added = setFrontmatterKey(raw, "rating", 5);
  assert.ok(added.includes("rating: 5"), "new key added");
  assert.ok(added.includes("Body stays [[Linked]] exactly the same."), "body preserved on add");
  assert.equal(
    added.slice(added.indexOf("---\n\n")),
    raw.slice(raw.indexOf("---\n\n")),
    "everything from the closing --- onward is byte-identical after add"
  );

  // Removing a key (null) drops just that line.
  const removed = setFrontmatterKey(raw, "priority", null);
  assert.ok(!removed.includes("priority:"), "priority removed");
  assert.ok(removed.includes("status: draft"), "sibling keys untouched on remove");

  ok("surgical frontmatter edit: change/add/remove touches only the target key");
}

// ---------------------------------------------------------------------------
// 4. Full PATCH round-trip through VaultStore (only one key changes on disk)
// ---------------------------------------------------------------------------
{
  const root = tmpVault();
  const rel = "Test/Roundtrip.md";
  const original = `---
title: Roundtrip
status: draft
priority: 2
tags: [x, y]
created: 2026-07-15
---

# Roundtrip

Keep this body verbatim — even the trailing spaces.
`;
  writeNote(root, rel, original);

  const store = new VaultStore(root);
  store.rebuild();
  const db = new DatabaseEngine(store);

  db.setNoteProperty(rel, "status", "active");
  const after = fs.readFileSync(path.join(root, rel), "utf8");

  // Diff: exactly one line differs (status), all else identical.
  const oLines = original.split("\n");
  const aLines = after.split("\n");
  assert.equal(aLines.length, oLines.length, "on-disk line count unchanged");
  let diffs = 0;
  for (let i = 0; i < oLines.length; i++) {
    if (oLines[i] !== aLines[i]) {
      diffs++;
      assert.equal(oLines[i], "status: draft", "the only changed line was status");
      assert.equal(aLines[i], "status: active", "status now active");
    }
  }
  assert.equal(diffs, 1, "exactly one line changed on disk");

  fs.rmSync(root, { recursive: true, force: true });
  ok("PATCH round-trip via VaultStore: exactly one line changes on disk");
}

console.log(`\n${passed} db tests passed.`);
