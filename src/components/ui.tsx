import { createContext, useContext, useState, useCallback, ReactNode, type MouseEvent } from "react";
import { GlobeIcon, PlayIcon, NotesIcon } from "./Icons";
import type { NoteType } from "../../shared/types";

// ---- Note type badge ----

export function NoteTypeDot({ type, size = 8 }: { type: NoteType; size?: number }) {
  const color = type === "youtube" ? "#c0413a" : type === "web" ? "#3f7fc9" : "#c96f3f";
  return (
    <span
      className="inline-block rounded-full shrink-0"
      style={{ width: size, height: size, background: color }}
    />
  );
}

export function NoteTypeIcon({ type, className }: { type: NoteType; className?: string }) {
  if (type === "youtube") return <PlayIcon className={className} size={16} />;
  if (type === "web") return <GlobeIcon className={className} size={16} />;
  return <NotesIcon className={className} size={16} />;
}

export function typeLabel(type: NoteType): string {
  if (type === "youtube") return "YouTube";
  if (type === "web") return "Web clip";
  return "Note";
}

// ---- Toast ----

interface ToastAction {
  label: string;
  onClick: () => void;
}
interface Toast {
  id: number;
  message: string;
  tone: "ok" | "err" | "info";
  action?: ToastAction;
}
const ToastCtx = createContext<{
  push: (m: string, tone?: Toast["tone"], opts?: { action?: ToastAction; duration?: number }) => void;
}>({
  push: () => {},
});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback(
    (message: string, tone: Toast["tone"] = "info", opts?: { action?: ToastAction; duration?: number }) => {
      const id = Date.now() + Math.random();
      setToasts((t) => [...t, { id, message, tone, action: opts?.action }]);
      // Toasts with an action linger a little longer so it's easy to click.
      const ms = opts?.duration ?? (opts?.action ? 7000 : 4200);
      setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms);
    },
    []
  );
  const dismiss = (id: number) => setToasts((t) => t.filter((x) => x.id !== id));
  return (
    <ToastCtx.Provider value={{ push }}>
      {children}
      <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex flex-col gap-2 items-center pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto animate-fade-up rounded-xl px-4 py-3 text-sm font-medium shadow-soft-lg max-w-md flex items-center gap-3 ${
              t.tone === "ok"
                ? "bg-[#2f6b45] text-white"
                : t.tone === "err"
                ? "bg-[#a5352f] text-white"
                : "bg-ink text-paper"
            }`}
          >
            <span>{t.message}</span>
            {t.action && (
              <button
                onClick={() => {
                  t.action!.onClick();
                  dismiss(t.id);
                }}
                className="shrink-0 font-semibold underline underline-offset-2 hover:opacity-80"
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---- Buttons ----

export function Button({
  children,
  onClick,
  variant = "primary",
  className = "",
  disabled,
  type = "button",
  title,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "primary" | "ghost" | "soft" | "danger";
  className?: string;
  disabled?: boolean;
  type?: "button" | "submit";
  title?: string;
}) {
  const styles = {
    primary:
      "bg-accent text-white hover:bg-accent-hover shadow-soft disabled:opacity-50 disabled:cursor-not-allowed",
    soft: "bg-accent-faint text-accent hover:bg-accent-soft border border-accent-soft",
    ghost: "text-ink-soft hover:text-ink hover:bg-paper-200",
    danger: "text-[#a5352f] hover:bg-[#f6e3e0]",
  }[variant];
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-all duration-150 active:scale-[0.98] ${styles} ${className}`}
    >
      {children}
    </button>
  );
}

// ---- Card ----

export function Card({
  children,
  className = "",
  onClick,
  hover = false,
}: {
  children: ReactNode;
  className?: string;
  onClick?: (e: MouseEvent<HTMLDivElement>) => void;
  hover?: boolean;
}) {
  return (
    <div
      onClick={onClick}
      className={`bg-card rounded-2xl border border-line shadow-card ${
        hover ? "transition-all duration-200 hover:shadow-soft-lg hover:-translate-y-0.5 cursor-pointer" : ""
      } ${className}`}
    >
      {children}
    </div>
  );
}

// ---- Spinner ----

export function Spinner({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className="animate-spin"
      style={{ animationDuration: "0.7s" }}
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" fill="none" opacity="0.2" />
      <path d="M12 3a9 9 0 0 1 9 9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" fill="none" />
    </svg>
  );
}
