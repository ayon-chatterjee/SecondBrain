import { useEffect, useRef } from "react";
import { Crepe } from "@milkdown/crepe";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";

/**
 * Milkdown Crepe WYSIWYG editor. Reads and writes real markdown, so the vault
 * stays plain-text and Obsidian-compatible. onChange is debounced by the parent.
 *
 * `docKey` forces a full re-mount when the loaded note changes (Crepe holds its
 * own document state internally).
 *
 * Crepe re-serializes markdown on mount, and normalizes some Obsidian-only
 * syntax it doesn't understand (e.g. it escapes ![[embeds]] and [!callouts]).
 * To avoid silently rewriting a note the moment it's opened, we suppress the
 * initial mount "echo": onChange only fires after the user actually interacts
 * with the editor. Real edits still flow through untouched.
 */
export function CrepeEditor({
  initialMarkdown,
  docKey,
  onChange,
}: {
  initialMarkdown: string;
  docKey: string;
  onChange: (md: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const crepeRef = useRef<Crepe | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // Becomes true once the user has actually interacted with this document.
  const interactedRef = useRef(false);

  useEffect(() => {
    let destroyed = false;
    const el = hostRef.current;
    if (!el) return;

    interactedRef.current = false;
    const markInteracted = () => {
      interactedRef.current = true;
    };
    // Any of these signals a genuine edit intent (not Crepe's mount echo).
    el.addEventListener("keydown", markInteracted, true);
    el.addEventListener("beforeinput", markInteracted, true);
    el.addEventListener("drop", markInteracted, true);

    const crepe = new Crepe({
      root: el,
      defaultValue: initialMarkdown,
      features: {
        // Keep the surface calm and friendly; disable heavier features.
        [Crepe.Feature.Latex]: false,
        [Crepe.Feature.Table]: true,
        [Crepe.Feature.Toolbar]: true,
        [Crepe.Feature.BlockEdit]: true,
        [Crepe.Feature.ImageBlock]: true,
        [Crepe.Feature.LinkTooltip]: true,
        [Crepe.Feature.Placeholder]: true,
      },
      featureConfigs: {
        [Crepe.Feature.Placeholder]: {
          text: "Start writing… type “/” for headings, lists and more.",
        },
      },
    });

    crepe.on((listener) => {
      listener.markdownUpdated((_ctx, md) => {
        // Ignore the mount-time re-serialization; only save real user edits so
        // Obsidian-only syntax (embeds/callouts) isn't clobbered on open.
        if (!destroyed && interactedRef.current) onChangeRef.current(md);
      });
    });

    crepe
      .create()
      .then(() => {
        if (destroyed) crepe.destroy();
        else crepeRef.current = crepe;
      })
      .catch((e) => console.error("Crepe failed to start:", e));

    return () => {
      destroyed = true;
      crepeRef.current = null;
      el.removeEventListener("keydown", markInteracted, true);
      el.removeEventListener("beforeinput", markInteracted, true);
      el.removeEventListener("drop", markInteracted, true);
      crepe.destroy().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey]);

  return <div ref={hostRef} className="crepe-host" />;
}
