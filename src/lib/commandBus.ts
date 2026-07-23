// A tiny window-event bus so the global command palette can trigger actions that
// live inside a specific page (chiefly the editor: format, dictate, toggle mode,
// insert-from-link, move-to-project). Pages register handlers while mounted; the
// palette fires an action by name. Keeps the palette decoupled from page state.

export type EditorAction =
  | "toggle-mode" // ⌘E: cycle Write ⇄ Read
  | "save" // ⌘S: save now
  | "format" // AI tidy
  | "dictate" // start voice dictation
  | "insert-link" // open insert-from-link
  | "insert-wikilink" // open [[ link picker
  | "move-project" // open project mover
  // V7-P3 per-note intelligence actions:
  | "make-flashcards" // generate flashcards from this note
  | "quiz-me" // start a quiz for this note
  | "find-gaps" // analyze: knowledge gaps
  | "find-contradictions" // analyze: contradictions
  | "learning-path" // analyze: build a learning path
  | "compare-with"; // analyze: compare with another note

const EVENT = "sb:editor-action";

/** Fire an editor action. Returns true if a handler was listening. */
export function fireEditorAction(action: EditorAction): boolean {
  const ev = new CustomEvent<{ action: EditorAction; handled: boolean }>(EVENT, {
    detail: { action, handled: false },
  });
  window.dispatchEvent(ev);
  return ev.detail.handled;
}

/** Subscribe to editor actions. `handler` should set detail.handled = true. */
export function onEditorAction(handler: (action: EditorAction) => boolean | void): () => void {
  const listener = (e: Event) => {
    const ce = e as CustomEvent<{ action: EditorAction; handled: boolean }>;
    const ok = handler(ce.detail.action);
    if (ok) ce.detail.handled = true;
  };
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}

/** Whether we're currently on an editor route (so mode/save commands make sense). */
export function isOnEditor(): boolean {
  return window.location.pathname.startsWith("/note/");
}

// ---- Command-palette open/close, so any button can summon it ----
const OPEN_EVENT = "sb:open-palette";
export function openPalette(initial?: string): void {
  window.dispatchEvent(new CustomEvent<string | undefined>(OPEN_EVENT, { detail: initial }));
}
export function onOpenPalette(handler: (initial?: string) => void): () => void {
  const listener = (e: Event) => handler((e as CustomEvent<string | undefined>).detail);
  window.addEventListener(OPEN_EVENT, listener);
  return () => window.removeEventListener(OPEN_EVENT, listener);
}

// ---- Quick capture, so the palette / any Home button can summon the paste box ----
const QUICK_CAPTURE_EVENT = "sb:quick-capture";
export function openQuickCapture(): void {
  window.dispatchEvent(new CustomEvent(QUICK_CAPTURE_EVENT));
}
export function onQuickCapture(handler: () => void): () => void {
  const listener = () => handler();
  window.addEventListener(QUICK_CAPTURE_EVENT, listener);
  return () => window.removeEventListener(QUICK_CAPTURE_EVENT, listener);
}
