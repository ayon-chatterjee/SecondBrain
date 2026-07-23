import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { CalendarIcon, ChevronRightIcon, ArrowLeftIcon } from "./Icons";
import { useToast } from "./ui";

/** Parse a daily-note id → its date, or null if it isn't a daily note. */
export function dailyDateOf(id: string): string | null {
  const m = id.match(/^Daily\/(\d{4}-\d{2}-\d{2})\.md$/);
  return m ? m[1] : null;
}

function shift(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function pretty(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/**
 * Header strip for a daily note: previous/next-day arrows and a calendar popover
 * (month grid, dots on days that already have a note). Navigating to a day opens
 * or creates that day's note.
 */
export function DailyNav({ date }: { date: string }) {
  const nav = useNavigate();
  const toast = useToast();
  const [showCal, setShowCal] = useState(false);
  const [dates, setDates] = useState<Set<string>>(new Set());
  const [today, setToday] = useState<string>("");
  const [view, setView] = useState<{ y: number; m: number }>(() => {
    const [y, m] = date.split("-").map(Number);
    return { y, m: m - 1 };
  });
  const wrapRef = useRef<HTMLDivElement>(null);

  const loadDots = () =>
    api
      .dailyDates()
      .then((r) => {
        setDates(new Set(r.dates));
        setToday(r.today);
      })
      .catch(() => {});

  useEffect(() => {
    loadDots();
  }, [date]);

  useEffect(() => {
    if (!showCal) return;
    loadDots();
    const [y, m] = date.split("-").map(Number);
    setView({ y, m: m - 1 });
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setShowCal(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setShowCal(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showCal]);

  const go = async (target: string) => {
    try {
      const r = await api.daily(target);
      setShowCal(false);
      nav(`/note/${encodeURIComponent(r.id)}`);
    } catch {
      toast.push("Couldn't open that day.", "err");
    }
  };

  // Build the month grid for the popover.
  const grid = useMemo(() => {
    const first = new Date(view.y, view.m, 1);
    const startDow = (first.getDay() + 6) % 7; // Monday-first
    const daysInMonth = new Date(view.y, view.m + 1, 0).getDate();
    const cells: (string | null)[] = [];
    for (let i = 0; i < startDow; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      const mm = String(view.m + 1).padStart(2, "0");
      const dd = String(d).padStart(2, "0");
      cells.push(`${view.y}-${mm}-${dd}`);
    }
    return cells;
  }, [view]);

  const monthLabel = new Date(view.y, view.m, 1).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });

  return (
    <div ref={wrapRef} className="relative inline-flex items-center gap-1 mb-4">
      <button
        onClick={() => go(shift(date, -1))}
        title="Previous day"
        aria-label="Previous day"
        className="h-10 w-10 flex items-center justify-center rounded-xl text-ink-soft hover:text-ink hover:bg-paper-200 transition-colors"
      >
        <ArrowLeftIcon size={18} />
      </button>

      <button
        onClick={() => setShowCal((v) => !v)}
        className="h-10 inline-flex items-center gap-2 px-3 rounded-xl text-[0.9rem] font-medium text-ink-soft bg-paper-200/70 border border-line hover:bg-paper-200 hover:text-ink transition-colors"
      >
        <CalendarIcon size={16} className="text-accent" />
        <span className="hidden sm:inline">{pretty(date)}</span>
        <span className="sm:hidden">{date}</span>
      </button>

      <button
        onClick={() => go(shift(date, 1))}
        title="Next day"
        aria-label="Next day"
        className="h-10 w-10 flex items-center justify-center rounded-xl text-ink-soft hover:text-ink hover:bg-paper-200 transition-colors"
      >
        <ChevronRightIcon size={18} />
      </button>

      {showCal && (
        <div className="absolute left-0 top-full mt-2 z-40 w-[19rem] bg-card rounded-2xl border border-line shadow-soft-lg p-3.5 animate-fade-up">
          <div className="flex items-center justify-between mb-2.5">
            <button
              onClick={() => setView((v) => (v.m === 0 ? { y: v.y - 1, m: 11 } : { y: v.y, m: v.m - 1 }))}
              className="h-8 w-8 flex items-center justify-center rounded-lg text-ink-soft hover:bg-paper-200 transition-colors"
              aria-label="Previous month"
            >
              <ArrowLeftIcon size={16} />
            </button>
            <span className="text-sm font-semibold text-ink">{monthLabel}</span>
            <button
              onClick={() => setView((v) => (v.m === 11 ? { y: v.y + 1, m: 0 } : { y: v.y, m: v.m + 1 }))}
              className="h-8 w-8 flex items-center justify-center rounded-lg text-ink-soft hover:bg-paper-200 transition-colors"
              aria-label="Next month"
            >
              <ChevronRightIcon size={16} />
            </button>
          </div>
          <div className="grid grid-cols-7 gap-0.5 mb-1 text-[0.66rem] font-semibold text-ink-faint text-center">
            {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
              <span key={i}>{d}</span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-0.5">
            {grid.map((cell, i) =>
              cell === null ? (
                <span key={i} />
              ) : (
                <button
                  key={i}
                  onClick={() => go(cell)}
                  className={`relative h-9 rounded-lg text-[0.82rem] flex items-center justify-center transition-colors ${
                    cell === date
                      ? "bg-accent text-white font-semibold"
                      : cell === today
                      ? "bg-accent-faint text-accent font-semibold hover:bg-accent-soft"
                      : "text-ink hover:bg-paper-200"
                  }`}
                >
                  {Number(cell.slice(-2))}
                  {dates.has(cell) && cell !== date && (
                    <span className="absolute bottom-1 h-1 w-1 rounded-full bg-accent" />
                  )}
                </button>
              )
            )}
          </div>
          <button
            onClick={() => go(today)}
            className="mt-2.5 w-full text-center text-[0.8rem] font-semibold text-accent hover:text-accent-hover py-1.5 rounded-lg hover:bg-accent-faint transition-colors"
          >
            Jump to today
          </button>
        </div>
      )}
    </div>
  );
}
