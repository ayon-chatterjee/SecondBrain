import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { Button, Card, Spinner, useToast } from "../components/ui";
import { ExportIcon, FolderIcon, CheckIcon } from "../components/Icons";

export default function NotebookLMPage() {
  const toast = useToast();
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<{ folder: string; files: string[]; noteCount: number; fileCount: number } | null>(null);
  const [push, setPush] = useState<{ python: string | null; pythonOk: boolean; message: string } | null>(null);

  useEffect(() => {
    api.pushStatus().then(setPush).catch(() => {});
  }, []);

  const doExport = async () => {
    setExporting(true);
    try {
      const r = await api.exportNotebookLM();
      setResult(r);
      toast.push(`Bundled ${r.noteCount} notes into ${r.fileCount} file${r.fileCount === 1 ? "" : "s"}`, "ok");
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Export failed.", "err");
    } finally {
      setExporting(false);
    }
  };

  const openFolder = async () => {
    if (!result) return;
    try {
      await api.openFolder(result.folder);
    } catch {
      toast.push("Couldn't open the folder automatically. Find it in the exports/ folder.", "info");
    }
  };

  return (
    <div className="h-full overflow-y-auto">
    <div className="max-w-3xl mx-auto px-8 py-10 animate-fade-up">
      <div className="mb-8">
        <h1 className="font-serif text-[2rem] font-semibold text-ink tracking-tight">Send to NotebookLM</h1>
        <p className="text-ink-soft mt-1 max-w-xl">
          Google's NotebookLM can read all your notes and answer questions about them. We'll bundle
          everything into a few tidy files you can upload in one go.
        </p>
      </div>

      {/* Main export card */}
      <Card className="p-7 mb-6">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-2xl bg-accent-faint flex items-center justify-center shrink-0">
            <ExportIcon className="text-accent" size={24} />
          </div>
          <div className="flex-1">
            <h2 className="font-semibold text-ink text-lg mb-1">Export bundle</h2>
            <p className="text-ink-soft text-sm mb-5">
              The dependable way. Creates a folder of combined <code className="text-accent bg-accent-faint px-1.5 py-0.5 rounded text-[0.85em]">.md</code> files
              (NotebookLM's free plan allows up to 50 sources), ready to drag in.
            </p>
            <Button onClick={doExport} disabled={exporting}>
              {exporting ? <Spinner size={16} /> : <ExportIcon size={16} />}
              {exporting ? "Bundling…" : "Create export bundle"}
            </Button>
          </div>
        </div>

        {result && (
          <div className="mt-6 pt-6 border-t border-line animate-fade-up">
            <div className="flex items-center gap-2 text-[#2f6b45] font-medium text-sm mb-4">
              <CheckIcon size={17} /> Bundle ready — {result.fileCount} file{result.fileCount === 1 ? "" : "s"} from {result.noteCount} notes
            </div>

            <div className="bg-paper-100 rounded-xl border border-line p-4 mb-5">
              <div className="text-[0.78rem] font-semibold text-ink-faint uppercase tracking-wide mb-2">
                3 steps to upload
              </div>
              <ol className="space-y-2 text-sm text-ink">
                <Step n={1}>
                  Open{" "}
                  <a href="https://notebooklm.google.com" target="_blank" rel="noopener noreferrer" className="text-accent font-medium underline">
                    notebooklm.google.com
                  </a>{" "}
                  and create (or open) a notebook.
                </Step>
                <Step n={2}>Click <strong>+ Add</strong> → <strong>Upload files</strong>.</Step>
                <Step n={3}>Select every file in the folder below and upload.</Step>
              </ol>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <Button variant="soft" onClick={openFolder}>
                <FolderIcon size={16} /> Open the folder
              </Button>
              <span className="text-[0.78rem] text-ink-faint font-mono truncate">{result.folder}</span>
            </div>
          </div>
        )}
      </Card>

      {/* Experimental push */}
      <Card className="p-7 border-dashed">
        <div className="flex items-center gap-2 mb-1">
          <h2 className="font-semibold text-ink text-lg">Direct push</h2>
          <span className="text-[0.68rem] font-semibold text-accent bg-accent-faint px-2 py-0.5 rounded-md uppercase tracking-wide">
            Experimental
          </span>
        </div>
        <p className="text-ink-soft text-sm mb-4 max-w-xl">
          Google offers no official consumer API for NotebookLM, so there's no fully reliable way to
          push notes automatically. A community tool called <code className="text-accent bg-accent-faint px-1.5 py-0.5 rounded text-[0.85em]">notebooklm-py</code> can
          do it using your browser cookies, but it can break whenever Google changes their site.
          <strong className="text-ink"> The export bundle above is the path we recommend.</strong>
        </p>
        {push && (
          <div className="bg-paper-100 rounded-xl border border-line p-4 text-sm text-ink-soft">
            <p className="leading-relaxed">{push.message}</p>
            {push.python && (
              <p className="mt-2 text-[0.78rem] text-ink-faint">
                Detected on your machine: <span className="font-mono">{push.python}</span>
                {push.pythonOk ? " ✓" : " — needs 3.10 or newer"}
              </p>
            )}
          </div>
        )}
      </Card>
    </div>
    </div>
  );
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <span className="shrink-0 w-5 h-5 rounded-full bg-accent text-white text-[0.72rem] font-bold flex items-center justify-center mt-0.5">
        {n}
      </span>
      <span className="leading-relaxed">{children}</span>
    </li>
  );
}
