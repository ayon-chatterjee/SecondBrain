// Right-click context menu shared by graph views: Open / Expand / Pin / Hide.
// Positioned at the click point; closes on outside click or Escape.

import { useEffect, useRef } from "react";

export interface ContextMenuState {
  x: number;
  y: number;
  nodeId: string;
  nodeKind: string;
  isExpanded: boolean;
  isPinned: boolean;
}

export function GraphContextMenu({
  menu,
  onClose,
  onOpen,
  onExpand,
  onPin,
  onHide,
}: {
  menu: ContextMenuState | null;
  onClose: () => void;
  onOpen?: (id: string) => void;
  onExpand?: (id: string) => void;
  onPin: (id: string) => void;
  onHide: (id: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu, onClose]);

  if (!menu) return null;
  const isNote = menu.nodeKind === "note";

  return (
    <div
      ref={ref}
      className="fixed z-50 min-w-[150px] bg-card border border-line rounded-xl shadow-soft-lg py-1 text-[0.82rem] text-ink animate-fade-in"
      style={{ left: menu.x, top: menu.y }}
    >
      {onOpen && isNote && (
        <MenuItem onClick={() => { onOpen(menu.nodeId); onClose(); }}>Open note</MenuItem>
      )}
      {onExpand && menu.nodeKind !== "query" && menu.nodeKind !== "tag" && (
        <MenuItem onClick={() => { onExpand(menu.nodeId); onClose(); }}>
          {menu.isExpanded ? "Collapse" : "Expand"}
        </MenuItem>
      )}
      <MenuItem onClick={() => { onPin(menu.nodeId); onClose(); }}>
        {menu.isPinned ? "Unpin" : "Pin"}
      </MenuItem>
      <MenuItem onClick={() => { onHide(menu.nodeId); onClose(); }} danger>
        Hide
      </MenuItem>
    </div>
  );
}

function MenuItem({
  children,
  onClick,
  danger,
}: {
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full text-left px-3 py-1.5 transition-colors ${
        danger ? "text-ink-soft hover:text-[#a5352f] hover:bg-[#f6e3e0]" : "text-ink hover:bg-paper-200"
      }`}
    >
      {children}
    </button>
  );
}
