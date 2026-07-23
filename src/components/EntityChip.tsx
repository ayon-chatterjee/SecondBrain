// EntityChip — a small pill for an entity (person / idea / product / …).
//
// The per-type hue is shared with the query graph's entity diamonds (Phase 3)
// via entityTypeColor, so an entity reads the same in the list and on the map.

import type { EntityType } from "../../shared/types";

// Warm-leaning hues, one per entity type, tuned for the cream theme.
const ENTITY_TYPE_COLOR: Record<EntityType, string> = {
  person: "#c25f7a", // rose
  organization: "#4f7fc9", // cornflower
  product: "#d99a3c", // amber
  technology: "#3f8fa3", // teal
  concept: "#8f6fc0", // plum
  place: "#7f9a55", // olive
  event: "#c96f3f", // terracotta
  other: "#8a8172", // neutral
};

const ENTITY_TYPE_LABEL: Record<EntityType, string> = {
  person: "Person",
  organization: "Org",
  product: "Product",
  technology: "Tech",
  concept: "Idea",
  place: "Place",
  event: "Event",
  other: "Thing",
};

export function entityTypeColor(type: EntityType | undefined): string {
  return ENTITY_TYPE_COLOR[type || "other"];
}

export function entityTypeLabel(type: EntityType | undefined): string {
  return ENTITY_TYPE_LABEL[type || "other"];
}

export function EntityChip({
  name,
  type,
  mentionCount,
  onClick,
  title,
}: {
  name: string;
  type: EntityType;
  mentionCount?: number;
  onClick?: () => void;
  title?: string;
}) {
  const color = entityTypeColor(type);
  return (
    <button
      onClick={onClick}
      title={title || `${entityTypeLabel(type)}${mentionCount ? ` · ${mentionCount} notes` : ""}`}
      className="inline-flex items-center gap-2 rounded-full border border-line bg-card px-3 py-1.5 text-sm font-medium text-ink hover:border-accent-soft hover:shadow-card transition-all"
    >
      {/* Diamond swatch — mirrors the graph's entity glyph. */}
      <span
        className="inline-block shrink-0"
        style={{
          width: 9,
          height: 9,
          background: color,
          transform: "rotate(45deg)",
          borderRadius: 1,
        }}
      />
      <span className="truncate max-w-[14rem]">{name}</span>
      {mentionCount != null && mentionCount > 0 && (
        <span className="text-[0.72rem] text-ink-faint tabular-nums">{mentionCount}</span>
      )}
    </button>
  );
}
