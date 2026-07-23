import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { MAX_SECONDS, blobToBase64, formatClock, startRecording, type RecorderHandle } from "../lib/recorder";
import { MicIcon, StopIcon } from "./Icons";
import { Spinner, useToast } from "./ui";

type State = "idle" | "recording" | "processing";

/**
 * A mic button that records speech, sends it for transcription + cleanup, and
 * hands the finished text back via onInsert. Used in the editor toolbar and on
 * the Home quick-capture card. `mode` selects the transcription style:
 *  - "dictation": clean text to drop into an existing note
 *  - "voice-note": a fuller note (used from Home to spin up a new note)
 */
export function MicButton({
  context,
  onInsert,
  mode = "dictation",
  labelWhenIdle,
}: {
  context?: string;
  onInsert: (text: string, title?: string) => void;
  mode?: "dictation" | "voice-note";
  labelWhenIdle?: string;
}) {
  const toast = useToast();
  const [state, setState] = useState<State>("idle");
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const handleRef = useRef<RecorderHandle | null>(null);

  const process = useCallback(
    async (blob: Blob) => {
      setState("processing");
      try {
        if (!blob.size) {
          toast.push("That recording was empty — try again.", "info");
          setState("idle");
          return;
        }
        const audioBase64 = await blobToBase64(blob);
        const r = await api.transcribe({
          audioBase64,
          mime: "audio/wav",
          context: context?.slice(-500),
          mode,
        });
        if (r.ok && r.text && r.text.trim()) {
          onInsert(r.text.trim(), r.title);
          // Quiet "via <provider>" note when a fallback provider transcribed.
          if (r.viaLabel && r.viaLabel !== "Gemini") {
            toast.push(`Transcribed via ${r.viaLabel}`, "ok");
          }
        } else {
          toast.push(r.message || "Couldn't turn that into text.", r.aiEnabled === false ? "info" : "err");
        }
      } catch {
        toast.push("Couldn't reach the transcriber — is the app running?", "err");
      } finally {
        setState("idle");
        setLevel(0);
        setSeconds(0);
      }
    },
    [context, mode, onInsert, toast]
  );

  const begin = useCallback(async () => {
    setSeconds(0);
    setLevel(0);
    try {
      handleRef.current = await startRecording({
        onTick: setSeconds,
        onLevel: setLevel,
        onError: (m) => {
          toast.push(m, "err");
          setState("idle");
        },
        onAutoStop: (blob) => {
          handleRef.current = null;
          toast.push("Reached the 5-minute limit — wrapping up.", "info");
          process(blob);
        },
      });
      setState("recording");
    } catch {
      setState("idle");
    }
  }, [process, toast]);

  const finish = useCallback(async () => {
    const h = handleRef.current;
    if (!h) return;
    handleRef.current = null;
    const blob = await h.stop();
    process(blob);
  }, [process]);

  const cancel = useCallback(() => {
    handleRef.current?.cancel();
    handleRef.current = null;
    setState("idle");
    setLevel(0);
    setSeconds(0);
  }, []);

  // Esc cancels an in-progress recording.
  useEffect(() => {
    if (state !== "recording") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state, cancel]);

  // Release the mic if the component unmounts mid-recording.
  useEffect(() => () => handleRef.current?.cancel(), []);

  if (state === "processing") {
    return (
      <span className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-accent bg-accent-faint border border-accent-soft">
        <Spinner size={15} /> Transcribing…
      </span>
    );
  }

  if (state === "recording") {
    const near = seconds >= MAX_SECONDS - 20;
    return (
      <span className="inline-flex items-center gap-2 rounded-xl pl-2.5 pr-1.5 py-1.5 text-sm font-semibold text-white bg-[#c0413a] shadow-soft">
        <span className="relative flex h-2.5 w-2.5">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-70" />
          <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-white" />
        </span>
        <span className={near ? "tabular-nums text-amber-100" : "tabular-nums"}>{formatClock(seconds)}</span>
        {/* level meter */}
        <span className="w-10 h-1.5 bg-white/30 rounded-full overflow-hidden hidden sm:block">
          <span
            className="block h-full bg-white rounded-full transition-[width] duration-100"
            style={{ width: `${Math.round(level * 100)}%` }}
          />
        </span>
        <button
          onClick={finish}
          title="Stop and transcribe"
          className="ml-0.5 inline-flex items-center gap-1 rounded-lg bg-white/20 hover:bg-white/30 px-2 py-1 transition-colors"
        >
          <StopIcon size={13} /> Stop
        </button>
        <button
          onClick={cancel}
          title="Discard (Esc)"
          className="rounded-lg hover:bg-white/20 px-1.5 py-1 transition-colors text-white/90"
        >
          Cancel
        </button>
      </span>
    );
  }

  return (
    <button
      onClick={begin}
      title="Dictate — speak and it becomes text (works inside Second Brain)"
      className="inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-accent bg-accent-faint hover:bg-accent-soft border border-accent-soft transition-all active:scale-[0.98]"
    >
      <MicIcon size={15} /> {labelWhenIdle || "Dictate"}
    </button>
  );
}
