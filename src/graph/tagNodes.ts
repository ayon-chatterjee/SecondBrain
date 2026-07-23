// Tags-as-nodes: when toggled on, inject a hollow tag node per tag that at
// least two visible notes share, linking those notes to it. Display-only —
// excluded from PageRank/search on the server; here they're never counted as
// results, just drawn. Pure: returns a NEW node/link set, input untouched.

import type { GNode, GLink } from "./types";

export function withTagNodes(
  nodes: GNode[],
  links: GLink[],
  enabled: boolean
): { nodes: GNode[]; links: GLink[] } {
  if (!enabled) return { nodes, links };

  // tag → note ids that carry it (only among visible note nodes).
  const tagToNotes = new Map<string, string[]>();
  for (const n of nodes) {
    if (n.kind !== "note" || !n.tags) continue;
    for (const t of n.tags) {
      const key = t.toLowerCase();
      const arr = tagToNotes.get(key) || [];
      arr.push(n.id);
      tagToNotes.set(key, arr);
    }
  }

  const tagNodes: GNode[] = [];
  const tagLinks: GLink[] = [];
  for (const [tag, noteIds] of tagToNotes) {
    if (noteIds.length < 2) continue; // a tag only links things if shared
    const tagId = `tag:${tag}`;
    tagNodes.push({ id: tagId, kind: "tag", title: tag, degree: noteIds.length });
    for (const nid of noteIds) {
      tagLinks.push({ source: nid, target: tagId, kind: "tag", label: "tagged" });
    }
  }

  return { nodes: [...nodes, ...tagNodes], links: [...links, ...tagLinks] };
}
