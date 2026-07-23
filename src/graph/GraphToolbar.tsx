// Reusable toolbar pieces for graph views: the search-that-filters box (with
// hit-count + Enter cycling), a color-groups popover, a small pill button, and
// a context menu. Kept presentational; state lives in the host.

import { useEffect, useRef, useState } from "react";
import { GROUP_SWATCHES } from "./config";
import { MAX_GROUPS } from "./groups";

const MAX_GROUPS_HELP = "Color notes that match a word. First match wins.";
import type { ColorGroup } from "./types";
import { SearchIcon, XIcon } from "../components/Icons";

/** Search box that dims non-matches. Shows "3 of 24" and cycles on Enter. */
export function GraphSearchBox({
  value,
  onChange,
  hitCount,
  hitIndex,
  onEnter,
  onClear,
  placeholder = "Find in map…",
}: {
  value: string;
  onChange: (v: string) => void;
  hitCount: number;
  hitIndex: number;
  onEnter: () => void;
  onClear: () => void;
  placeholder?: string;
}) {
  return (
    <div className="inline-flex items-center gap-1.5 bg-card border border-line rounded-lg px-2.5 py-1 focus-within:border-accent-soft transition-colors">
      <SearchIcon className="text-ink-faint shrink-0" size={13} />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onEnter();
          } else if (e.key === "Escape") {
            onClear();
          }
        }}
        placeholder={placeholder}
        className="bg-transparent outline-none text-[0.76rem] text-ink placeholder:text-ink-faint w-28"
      />
      {value.trim() && (
        <>
          <span className="text-[0.68rem] font-medium text-ink-faint tabular-nums whitespace-nowrap">
            {hitCount ? `${hitCount ? hitIndex + 1 : 0} of ${hitCount}` : "0 of 0"}
          </span>
          <button
            onClick={onClear}
            className="text-ink-faint hover:text-ink shrink-0"
            title="Clear search"
            aria-label="Clear search"
          >
            <XIcon size={12} />
          </button>
        </>
      )}
    </div>
  );
}

/** A small toggle/pill button used across the toolbar. */
export function PillButton({
  active = true,
  onClick,
  title,
  children,
}: {
  active?: boolean;
  onClick: () => void;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      className={`inline-flex items-center gap-1.5 text-[0.74rem] font-medium rounded-lg px-2 py-1 border transition-all ${
        active
          ? "bg-card text-ink border-line hover:border-accent-soft"
          : "bg-transparent text-ink-faint border-transparent line-through opacity-60 hover:opacity-90"
      }`}
    >
      {children}
    </button>
  );
}

/** Color-groups popover: add up to 4 {query, color} rules (first match wins). */
export function ColorGroupsPopover({
  groups,
  onChange,
}: {
  groups: ColorGroup[];
  onChange: (g: ColorGroup[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draftQuery, setDraftQuery] = useState("");
  const [draftColor, setDraftColor] = useState(GROUP_SWATCHES[0]);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const add = () => {
    const q = draftQuery.trim();
    if (!q || groups.length >= MAX_GROUPS) return;
    onChange([...groups, { id: Math.random().toString(36).slice(2, 9), query: q, color: draftColor }]);
    setDraftQuery("");
  };
  const remove = (id: string) => onChange(groups.filter((g) => g.id !== id));

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((v) => !v)}
        title="Color notes matching a search term"
        className={`inline-flex items-center gap-1.5 text-[0.74rem] font-medium rounded-lg px-2 py-1 border transition-colors ${
          groups.length ? "bg-card text-ink border-accent-soft" : "bg-card text-ink-soft border-line hover:border-accent-soft"
        }`}
      >
        <span className="flex -space-x-0.5">
          {(groups.length ? groups : [{ color: "#c96f3f", id: "d" }]).slice(0, 3).map((g) => (
            <span key={g.id} className="w-2.5 h-2.5 rounded-full border border-paper" style={{ background: g.color }} />
          ))}
        </span>
        Groups{groups.length ? ` (${groups.length})` : ""}
      </button>

      {open && (
        <div className="absolute z-40 top-full mt-1 left-0 w-64 bg-card border border-line rounded-xl shadow-soft-lg p-3">
          <p className="text-[0.72rem] text-ink-soft mb-2">{MAX_GROUPS_HELP}</p>
          <div className="space-y-1.5 mb-2.5">
            {groups.map((g) => (
              <div key={g.id} className="flex items-center gap-2">
                <span className="w-3.5 h-3.5 rounded-full shrink-0" style={{ background: g.color }} />
                <span className="flex-1 text-[0.8rem] text-ink truncate">{g.query}</span>
                <button
                  onClick={() => remove(g.id)}
                  className="text-ink-faint hover:text-[#a5352f] shrink-0"
                  aria-label={`Remove ${g.query}`}
                >
                  <XIcon size={13} />
                </button>
              </div>
            ))}
            {groups.length === 0 && (
              <p className="text-[0.74rem] text-ink-faint italic">No groups yet.</p>
            )}
          </div>

          {groups.length < MAX_GROUPS && (
            <div className="border-t border-line pt-2.5">
              <input
                value={draftQuery}
                onChange={(e) => setDraftQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && add()}
                placeholder="e.g. product, or a #tag"
                className="w-full bg-paper-100 border border-line rounded-lg px-2 py-1.5 text-[0.8rem] text-ink outline-none focus:border-accent-soft mb-2"
              />
              <div className="flex items-center justify-between">
                <div className="flex gap-1">
                  {GROUP_SWATCHES.map((c) => (
                    <button
                      key={c}
                      onClick={() => setDraftColor(c)}
                      className={`w-4 h-4 rounded-full transition-transform ${
                        draftColor === c ? "ring-2 ring-offset-1 ring-ink scale-110" : ""
                      }`}
                      style={{ background: c }}
                      aria-label={`Pick color ${c}`}
                    />
                  ))}
                </div>
                <button
                  onClick={add}
                  disabled={!draftQuery.trim()}
                  className="text-[0.76rem] font-semibold text-accent disabled:opacity-40 hover:text-accent-hover"
                >
                  Add
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
