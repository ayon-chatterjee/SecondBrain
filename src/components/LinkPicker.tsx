import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { NoteTypeIcon } from "./ui";

interface Suggestion {
  id: string;
  title: string;
  type: string;
}

/**
 * A floating note-picker. Used for [[ autocomplete and the "Insert link"
 * button. Calls onPick(title) with the chosen note's title.
 */
export function LinkPicker({
  query,
  onQueryChange,
  onPick,
  onClose,
  anchor = "below",
}: {
  query: string;
  onQueryChange?: (q: string) => void;
  onPick: (title: string) => void;
  onClose: () => void;
  anchor?: "below" | "modal";
}) {
  const [items, setItems] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    api
      .linkSuggest(query)
      .then((r) => {
        if (alive) {
          setItems(r.suggestions);
          setActive(0);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [query]);

  useEffect(() => {
    if (anchor === "modal") inputRef.current?.focus();
  }, [anchor]);

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, items.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (items[active]) onPick(items[active].title);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  const list = (
    <div className="max-h-72 overflow-y-auto py-1.5">
      {items.length === 0 ? (
        <div className="px-4 py-3 text-sm text-ink-faint">No matching notes.</div>
      ) : (
        items.map((s, i) => (
          <button
            key={s.id}
            onMouseEnter={() => setActive(i)}
            onClick={() => onPick(s.title)}
            className={`w-full text-left px-3.5 py-2 flex items-center gap-2.5 text-sm transition-colors ${
              i === active ? "bg-accent-faint text-accent" : "text-ink hover:bg-paper-200"
            }`}
          >
            <NoteTypeIcon type={s.type as any} className={i === active ? "text-accent" : "text-ink-faint"} />
            <span className="truncate font-medium">{s.title}</span>
          </button>
        ))
      )}
    </div>
  );

  if (anchor === "modal") {
    return (
      <div className="fixed inset-0 z-50 flex items-start justify-center pt-32 bg-ink/20 backdrop-blur-sm animate-fade-in" onClick={onClose}>
        <div
          className="w-full max-w-md bg-card rounded-2xl border border-line shadow-soft-lg overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-4 py-3 border-b border-line">
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => onQueryChange?.(e.target.value)}
              onKeyDown={handleKey}
              placeholder="Link to a note…"
              className="w-full bg-transparent outline-none text-[1.02rem] text-ink placeholder:text-ink-faint"
            />
          </div>
          {list}
        </div>
      </div>
    );
  }

  return (
    <div className="absolute z-40 mt-1 w-72 bg-card rounded-xl border border-line shadow-soft-lg overflow-hidden" onKeyDown={handleKey}>
      {list}
    </div>
  );
}
