// Stable per-project colors for the graph, legend, and project cards.
//
// A project is the first path segment of a note's folder. Root notes are
// "Inbox"; Clippings is the shared capture space (muted, not a real project).
// We hash the project name into a fixed 12-hue palette tuned to sit
// harmoniously on the warm cream/terracotta theme, so a given project always
// gets the same color across sessions and across every view.

// 12 hand-picked hues that read well on cream — terracotta leads (matches the
// app accent), then a warm-biased spread through gold, olive, teal, blues,
// plum, and rose. Saturation/lightness kept gentle so nodes feel like paper.
const PALETTE = [
  "#c96f3f", // terracotta (accent)
  "#d99a3c", // amber
  "#b8973a", // ochre
  "#7f9a55", // olive
  "#4f9d7c", // sage teal
  "#3f8fa3", // teal blue
  "#4f7fc9", // cornflower
  "#6f6fc0", // periwinkle
  "#9163b6", // plum
  "#c05f97", // orchid
  "#c25563", // rose
  "#a76b4e", // clay brown
];

// Special buckets, not drawn from the palette.
const INBOX_COLOR = "#8a8172"; // warm neutral for root/Inbox notes
const CLIPPINGS_COLOR = "#6b7c8a"; // muted gray-blue for shared clippings

/** Project name for a note folder ("" → Inbox). */
export function projectOf(folder: string | undefined): string {
  const top = (folder || "").split("/")[0];
  return top || "Inbox";
}

function hash(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (h * 33) ^ s.charCodeAt(i);
  return h >>> 0;
}

/** Stable color for a project name. Inbox and Clippings are special-cased. */
export function projectColor(name: string): string {
  if (name === "Inbox" || name === "") return INBOX_COLOR;
  if (name === "Clippings") return CLIPPINGS_COLOR;
  return PALETTE[hash(name) % PALETTE.length];
}

/** Color for a node given its folder (convenience for graph views). */
export function colorForFolder(folder: string | undefined): string {
  return projectColor(projectOf(folder));
}
