import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { ReactNode, useEffect, useState } from "react";
import {
  HomeIcon,
  NotesIcon,
  FolderIcon,
  GraphIcon,
  InsightsIcon,
  AskIcon,
  ExportIcon,
  SettingsIcon,
  MenuIcon,
  XIcon,
  TodayIcon,
  CommandIcon,
  brandMark,
} from "./Icons";
import { api } from "../lib/api";
import { CommandPalette } from "./CommandPalette";
import { QuickCapture } from "./QuickCapture";
import { openPalette, onQuickCapture } from "../lib/commandBus";
import { useToast } from "./ui";
import { providerLabel } from "../lib/providers";
import type { ProviderId } from "../../shared/types";

/** Label for the active AI provider chain, e.g. "Gemini +2 backups". Falls back
 *  to the legacy single provider when the multi-provider status isn't present. */
function aiChainLabel(status: any): string {
  const chain: ProviderId[] | undefined = status?.ai?.chain;
  if (chain && chain.length) {
    const primary = providerLabel(chain[0]);
    const backups = chain.length - 1;
    return backups > 0 ? `${primary} +${backups} backup${backups === 1 ? "" : "s"}` : primary;
  }
  return status?.provider === "openai" ? "OpenAI" : "Gemini";
}

const NAV = [
  { to: "/", label: "Home", Icon: HomeIcon, end: true },
  { to: "/notes", label: "All Notes", Icon: NotesIcon },
  { to: "/projects", label: "Projects", Icon: FolderIcon },
  { to: "/graph", label: "Graph", Icon: GraphIcon },
  { to: "/insights", label: "Insights", Icon: InsightsIcon },
  { to: "/ask", label: "Ask", Icon: AskIcon },
  { to: "/notebooklm", label: "NotebookLM", Icon: ExportIcon },
  { to: "/settings", label: "Settings", Icon: SettingsIcon },
];

function SidebarContent({ status, onNavigate }: { status: any; onNavigate?: () => void }) {
  const nav = useNavigate();
  const toast = useToast();

  const openToday = async () => {
    try {
      const r = await api.daily();
      onNavigate?.();
      nav(`/note/${encodeURIComponent(r.id)}`);
    } catch {
      toast.push("Couldn't open today's note.", "err");
    }
  };

  return (
    <>
      <div className="px-5 pt-6 pb-4">
        <div className="flex items-center gap-2.5">
          {brandMark(30)}
          <div className="leading-tight">
            <div className="font-serif text-[1.28rem] font-semibold text-ink tracking-tight">
              Second Brain
            </div>
          </div>
        </div>
      </div>

      {/* Today + command palette — the two everyday launchers. */}
      <div className="px-3 pb-2 space-y-1.5">
        <button
          onClick={openToday}
          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-[0.94rem] font-semibold bg-accent text-white hover:bg-accent-hover shadow-soft transition-all active:scale-[0.99] min-h-[42px]"
        >
          <TodayIcon size={19} strokeWidth={1.9} /> Today
        </button>
        <button
          onClick={() => {
            onNavigate?.();
            openPalette();
          }}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-[0.88rem] font-medium text-ink-soft bg-paper-200/60 border border-line hover:bg-paper-200 hover:text-ink transition-all min-h-[40px]"
        >
          <CommandIcon size={16} />
          <span className="flex-1 text-left">Quick find…</span>
          <kbd className="text-[0.7rem] font-semibold text-ink-faint bg-card border border-line rounded px-1.5 py-0.5">
            ⌘K
          </kbd>
        </button>
      </div>

      <nav className="flex-1 px-3 space-y-0.5">
        {NAV.map(({ to, label, Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            onClick={onNavigate}
            className={({ isActive }) =>
              `flex items-center gap-3 px-3 py-2.5 rounded-xl text-[0.94rem] font-medium transition-all duration-150 ${
                isActive
                  ? "bg-accent-faint text-accent shadow-sm"
                  : "text-ink-soft hover:text-ink hover:bg-paper-200"
              }`
            }
          >
            {({ isActive }) => (
              <>
                <Icon size={19} strokeWidth={isActive ? 2 : 1.75} />
                {label}
              </>
            )}
          </NavLink>
        ))}
      </nav>

      {/* AI status pill */}
      <div className="px-4 pb-5 pt-3">
        <div className="rounded-xl bg-paper-200/70 border border-line px-3.5 py-3">
          <div className="flex items-center gap-2 text-[0.8rem]">
            <span
              className={`h-2 w-2 rounded-full ${status?.aiEnabled ? "bg-[#3f8a56]" : "bg-ink-faint"}`}
            />
            <span className="font-medium text-ink-soft">
              {status?.aiEnabled ? "AI is on" : "AI is off"}
            </span>
          </div>
          <div className="mt-1 text-[0.72rem] leading-snug text-ink-faint">
            {status?.aiEnabled ? `${aiChainLabel(status)} · ${status.noteCount ?? 0} notes` : "Add a free key in Settings"}
          </div>
        </div>
      </div>
    </>
  );
}

/** Shared "open today's daily note" for top-bar affordances. */
function openTodayGlobal(nav: ReturnType<typeof useNavigate>, toast: ReturnType<typeof useToast>) {
  return async () => {
    try {
      const r = await api.daily();
      nav(`/note/${encodeURIComponent(r.id)}`);
    } catch {
      toast.push("Couldn't open today's note.", "err");
    }
  };
}

export function Shell({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<any>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [quickCapture, setQuickCapture] = useState(false);
  const location = useLocation();
  const nav = useNavigate();
  const toast = useToast();

  useEffect(() => {
    api.status().then(setStatus).catch(() => {});
  }, [location.pathname]);

  // Any route change closes the drawer.
  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  // Global quick-capture: opened from the command palette (⌘K → "Quick capture")
  // or any Home affordance via the command bus.
  useEffect(() => onQuickCapture(() => setQuickCapture(true)), []);

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* Narrow screens: top bar with menu button */}
      <header className="md:hidden shrink-0 flex items-center gap-3 px-4 py-3 border-b border-line bg-paper-100/60 backdrop-blur-sm">
        <button
          onClick={() => setMenuOpen(true)}
          aria-label="Open menu"
          className="p-2 -ml-2 rounded-xl text-ink-soft hover:text-ink hover:bg-paper-200 transition-colors"
        >
          <MenuIcon size={22} />
        </button>
        <div className="flex items-center gap-2">
          {brandMark(26)}
          <span className="font-serif text-[1.15rem] font-semibold text-ink tracking-tight">
            Second Brain
          </span>
        </div>
        {/* Quick-find + Today on the mobile top bar (≥40px tap targets). */}
        <div className="ml-auto flex items-center gap-1.5">
          <button
            onClick={openTodayGlobal(nav, toast)}
            aria-label="Open today's note"
            className="h-10 w-10 flex items-center justify-center rounded-xl text-ink-soft hover:text-ink hover:bg-paper-200 transition-colors"
          >
            <TodayIcon size={20} />
          </button>
          <button
            onClick={() => openPalette()}
            aria-label="Quick find"
            className="h-10 flex items-center gap-1.5 px-2.5 rounded-xl text-ink-soft hover:text-ink hover:bg-paper-200 transition-colors"
          >
            <CommandIcon size={18} />
            <kbd className="text-[0.66rem] font-semibold text-ink-faint bg-paper-200 border border-line rounded px-1 py-0.5">
              ⌘K
            </kbd>
          </button>
        </div>
      </header>

      {/* Narrow screens: slide-over drawer */}
      {menuOpen && (
        <div className="md:hidden fixed inset-0 z-40">
          <div
            className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]"
            onClick={() => setMenuOpen(false)}
          />
          <aside className="absolute left-0 top-0 h-full w-[264px] flex flex-col bg-paper-100 border-r border-line shadow-soft-lg animate-fade-in">
            <button
              onClick={() => setMenuOpen(false)}
              aria-label="Close menu"
              className="absolute right-3 top-5 p-2 rounded-xl text-ink-soft hover:text-ink hover:bg-paper-200 transition-colors"
            >
              <XIcon size={20} />
            </button>
            <SidebarContent status={status} onNavigate={() => setMenuOpen(false)} />
          </aside>
        </div>
      )}

      {/* Wide screens: fixed sidebar */}
      <aside className="hidden md:flex w-[236px] shrink-0 h-full flex-col border-r border-line bg-paper-100/60 backdrop-blur-sm">
        <SidebarContent status={status} />
      </aside>

      {/* Main. Pages that need full height (Graph) use h-full flex-col;
          scrolling pages manage their own overflow inside. */}
      <main className="flex-1 min-h-0 md:h-full min-w-0 overflow-hidden">{children}</main>

      {/* Global command palette + quick switcher (⌘K / ⌘P). */}
      <CommandPalette />

      {/* Global quick-capture paste box (⌘-accessible via the palette). */}
      {quickCapture && (
        <QuickCapture
          aiEnabled={!!status?.aiEnabled}
          onClose={() => setQuickCapture(false)}
          onSaved={() => api.status().then(setStatus).catch(() => {})}
        />
      )}
    </div>
  );
}
