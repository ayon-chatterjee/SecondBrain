import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { Button, Card, Spinner, NoteTypeIcon, typeLabel, useToast } from "../components/ui";
import {
  SearchIcon,
  PlusIcon,
  LinkIcon,
  SparkIcon,
  NotesIcon,
  GraphIcon,
} from "../components/Icons";
import type { NoteMeta, ExploreResponse } from "../../shared/types";
import { MicButton } from "../components/MicButton";
import { NewNoteButton } from "../components/NewNoteButton";
import { PreviewDrawer } from "../components/PreviewDrawer";
import { EntityChip } from "../components/EntityChip";
import { QueryGraph, type QueryGraphHandle } from "../components/QueryGraph";
import { SuggestedLinks, type SuggestedLink } from "../components/SuggestedLinks";
import { openQuickCapture } from "../lib/commandBus";

// Capture-type chooser options → sent to /api/capture as `captureType`.
const CAPTURE_TYPES: { value: string; label: string }[] = [
  { value: "article", label: "Entire article" },
  { value: "summary", label: "Summary only" },
  { value: "key-ideas", label: "Key ideas" },
  { value: "quotes", label: "Important quotes" },
  { value: "technical", label: "Technical concepts" },
  { value: "faq", label: "FAQ" },
  { value: "pricing", label: "Pricing" },
  { value: "selection", label: "Only selected text" },
];

function greeting(name: string) {
  const h = new Date().getHours();
  const part = h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  const emoji = h < 12 ? "☀️" : h < 18 ? "👋" : "🌙";
  return `${part}${name ? ", " + name : ""} ${emoji}`;
}

export default function ExplorePage() {
  const nav = useNavigate();
  const toast = useToast();
  const [status, setStatus] = useState<any>(null);
  const [recent, setRecent] = useState<NoteMeta[]>([]);
  const [allTitles, setAllTitles] = useState<Set<string>>(new Set());
  // Lowercased entity-name → encyclopedia note id, so a chip can offer
  // "Open encyclopedia page" when one exists (V7-P4).
  const [encycMap, setEncycMap] = useState<Map<string, string>>(new Map());

  const [query, setQuery] = useState("");
  const [data, setData] = useState<ExploreResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<"results" | "map">("results");
  const [expandedIds, setExpandedIds] = useState<string[]>([]);

  const [capture, setCapture] = useState("");
  const [scope, setScope] = useState("");
  const [captureType, setCaptureType] = useState("article");
  const [ingesting, setIngesting] = useState(false);
  // After a capture, the suggested-links approval modal (or null when closed).
  const [linkModal, setLinkModal] = useState<{ noteId: string; title: string; links: SuggestedLink[] } | null>(null);

  const debounce = useRef<number>();
  const reqId = useRef(0);
  const graphRef = useRef<QueryGraphHandle>(null);

  const refresh = () => {
    api.status().then(setStatus).catch(() => {});
    api
      .listNotes()
      .then((r) => {
        setRecent(r.notes.slice(0, 6));
        setAllTitles(new Set(r.notes.map((n) => n.title.toLowerCase())));
      })
      .catch(() => {});
    api
      .encyclopedia()
      .then((r) => setEncycMap(new Map(r.pages.map((p) => [p.entity.toLowerCase(), p.id]))))
      .catch(() => {});
  };
  useEffect(refresh, []);

  const runSearch = (q: string) => {
    setQuery(q);
    window.clearTimeout(debounce.current);
    if (!q.trim()) {
      setData(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    // Instant-debounced: the full explore bundle follows on settle (~320ms) so it
    // feels immediate without spending on every keystroke.
    debounce.current = window.setTimeout(async () => {
      const mine = ++reqId.current;
      try {
        const r = await api.explore(q);
        if (mine !== reqId.current) return; // a newer query superseded this one
        setData(r);
      } catch {
        /* explore never hard-fails server-side; ignore transport blips */
      } finally {
        if (mine === reqId.current) setSearching(false);
      }
    }, 320);
  };

  const looksLikeUrl = (s: string) => /^https?:\/\//i.test(s.trim());

  const handleCapture = async () => {
    const url = capture.trim();
    if (!looksLikeUrl(url)) {
      toast.push("Paste a full web link starting with http:// or https://", "err");
      return;
    }
    setIngesting(true);
    try {
      const r = await api.capture(url, {
        kind: "url",
        captureType,
        scope: scope.trim() || undefined,
      });
      if (r.ok && r.note) {
        toast.push(`Saved “${r.note.title}” to your notes`, "ok");
        if (r.warnings?.length) r.warnings.forEach((w) => toast.push(w, "info"));
        setCapture("");
        setScope("");
        refresh();
        const links = r.suggestedLinks || [];
        if (links.length) {
          // Show the approval modal; the user links (or skips) then we're done.
          setLinkModal({ noteId: r.note.id, title: r.note.title, links });
        } else {
          nav(`/note/${encodeURIComponent(r.note.id)}`);
        }
      } else {
        toast.push(r.message || "Couldn't save that link.", "err");
      }
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Something went wrong.", "err");
    } finally {
      setIngesting(false);
    }
  };

  const createNote = async () => {
    try {
      const r = await api.createNote({ title: "Untitled note" });
      nav(`/note/${encodeURIComponent(r.note.id)}`);
    } catch {
      toast.push("Couldn't create the note.", "err");
    }
  };

  const createFromDictation = async (text: string, title?: string) => {
    try {
      const r = await api.createNote({ title: title?.trim() || "Voice note", body: text });
      toast.push(`Saved “${r.note.title}”`, "ok");
      nav(`/note/${encodeURIComponent(r.note.id)}`);
    } catch {
      toast.push("Couldn't save that voice note.", "err");
    }
  };

  const isQuestion =
    query.trim().length > 0 &&
    /[?]|^(who|what|when|where|why|how|which|is|are|do|does|can|should)\b/i.test(query.trim());

  const showResults = query.trim().length > 0;

  return (
    <div className="h-full flex flex-col">
      {/* Search bar — always at the top; grows into the engine when typing. */}
      <div className="shrink-0 px-5 sm:px-8 pt-6 sm:pt-8 pb-3 max-w-6xl w-full mx-auto">
        {!showResults && (
          <header className="mb-5 animate-fade-up">
            <h1 className="font-serif text-[1.9rem] sm:text-[2.4rem] leading-tight font-semibold text-ink tracking-tight">
              {greeting(status?.displayName || "")}
            </h1>
            <p className="mt-1.5 text-ink-soft text-[1.05rem]">
              Search your mind. One question can bring back everything you’ve forgotten.
            </p>
          </header>
        )}

        <div className="flex items-center gap-3 bg-card rounded-2xl border border-line shadow-soft px-5 py-4 focus-within:shadow-soft-lg focus-within:border-accent-soft transition-all">
          <SearchIcon className="text-ink-faint shrink-0" size={22} />
          <input
            autoFocus
            value={query}
            onChange={(e) => runSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && isQuestion) nav(`/ask?q=${encodeURIComponent(query)}`);
              if (e.key === "Escape") runSearch("");
            }}
            placeholder="Search your notes, or ask a question…"
            className="flex-1 bg-transparent outline-none text-[1.1rem] text-ink placeholder:text-ink-faint"
          />
          {searching && <Spinner size={18} />}
          {isQuestion && !searching && (
            <button
              onClick={() => nav(`/ask?q=${encodeURIComponent(query)}`)}
              className="flex items-center gap-1.5 text-sm font-semibold text-accent bg-accent-faint px-3 py-1.5 rounded-lg hover:bg-accent-soft transition-colors shrink-0"
            >
              <SparkIcon size={15} /> Ask this
            </button>
          )}
        </div>
        {data?.notice && showResults && (
          <p className="mt-2 text-[0.82rem] text-ink-faint px-1">{data.notice}</p>
        )}
        {showResults && !data?.aiEnabled && (
          <p className="mt-2 text-[0.82rem] text-ink-faint px-1">
            Showing word, link, and structure matches. Add a free AI key in Settings to also find notes
            by meaning and surface the ideas you’ve forgotten.
          </p>
        )}
      </div>

      {/* Body: idle dashboard OR results. */}
      {!showResults ? (
        <IdleBody
          status={status}
          recent={recent}
          capture={capture}
          setCapture={setCapture}
          scope={scope}
          setScope={setScope}
          captureType={captureType}
          setCaptureType={setCaptureType}
          ingesting={ingesting}
          handleCapture={handleCapture}
          looksLikeUrl={looksLikeUrl}
          createFromDictation={createFromDictation}
          createNote={createNote}
          openNote={(id) => nav(`/note/${encodeURIComponent(id)}`)}
          onSeeAll={() => nav("/notes")}
        />
      ) : (
        <div className="flex-1 min-h-0 relative">
          {/* Narrow screens: Results ⇄ Map tabs. */}
          <div className="md:hidden shrink-0 flex items-center gap-1 px-5 pb-2">
            <TabButton active={mobileTab === "results"} onClick={() => setMobileTab("results")}>
              <NotesIcon size={15} /> Results
            </TabButton>
            <TabButton active={mobileTab === "map"} onClick={() => setMobileTab("map")}>
              <GraphIcon size={15} /> Map
            </TabButton>
          </div>

          <div className="h-full md:h-full flex flex-col md:flex-row min-h-0">
            {/* Left: results (60%). Hidden on mobile when Map tab is active. */}
            <div
              className={`${
                mobileTab === "map" ? "hidden md:flex" : "flex"
              } md:w-[58%] md:border-r border-line flex-col min-h-0`}
            >
              <div className="flex-1 overflow-y-auto">
                <div className="px-5 sm:px-7 pb-10">
                  <ResultsPane
                    data={data}
                    query={query}
                    searching={searching}
                    onPreview={(id) => setPreview(id)}
                    onEntity={(name) => runSearch(name)}
                    encycMap={encycMap}
                    onOpenEncyclopedia={(id) => setPreview(id)}
                  />
                </div>
              </div>
            </div>

            {/* Right: live query graph (40%). Hidden on mobile unless Map tab. */}
            <div
              className={`${
                mobileTab === "results" ? "hidden md:flex" : "flex"
              } flex-1 md:w-[42%] min-h-0 relative bg-card/40`}
            >
              {data && data.graph.nodes.length > 0 ? (
                <QueryGraph
                  ref={graphRef}
                  graph={data.graph}
                  onPreview={(id) => setPreview(id)}
                  onExpansionChange={setExpandedIds}
                />
              ) : (
                <div className="flex-1 flex items-center justify-center text-center px-6">
                  <p className="text-ink-faint text-sm">
                    {searching ? "Drawing your map…" : "Your search map will appear here."}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Preview drawer over the whole results/graph area. Its graph actions
              (Expand / Center) drive the live map. */}
          <PreviewDrawer
            noteId={preview}
            onClose={() => setPreview(null)}
            knownTitles={allTitles}
            onOpenNote={(id) => setPreview(id)}
            isExpanded={preview ? expandedIds.includes(preview) : false}
            onExpand={(id) => {
              graphRef.current?.toggleExpand(id);
              setMobileTab("map");
            }}
            onCenter={(id) => {
              graphRef.current?.center(id);
              setMobileTab("map");
            }}
          />
        </div>
      )}

      {/* Suggested-links approval modal — shown after a capture that found links. */}
      {linkModal && (
        <SuggestedLinks
          noteId={linkModal.noteId}
          noteTitle={linkModal.title}
          links={linkModal.links}
          onClose={() => {
            const id = linkModal.noteId;
            setLinkModal(null);
            nav(`/note/${encodeURIComponent(id)}`);
          }}
          onApplied={() => refresh()}
        />
      )}
    </div>
  );
}

// ---------------- Idle dashboard ----------------

function IdleBody(props: {
  status: any;
  recent: NoteMeta[];
  capture: string;
  setCapture: (s: string) => void;
  scope: string;
  setScope: (s: string) => void;
  captureType: string;
  setCaptureType: (s: string) => void;
  ingesting: boolean;
  handleCapture: () => void;
  looksLikeUrl: (s: string) => boolean;
  createFromDictation: (text: string, title?: string) => void;
  createNote: () => void;
  openNote: (id: string) => void;
  onSeeAll: () => void;
}) {
  const {
    status,
    recent,
    capture,
    setCapture,
    scope,
    setScope,
    captureType,
    setCaptureType,
    ingesting,
    handleCapture,
    looksLikeUrl,
    createFromDictation,
    createNote,
    openNote,
    onSeeAll,
  } = props;

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-6xl w-full mx-auto px-5 sm:px-8 pb-10 animate-fade-up">
        {/* Quick capture */}
        <Card className="p-6 mb-8">
          <div className="flex items-center gap-2 mb-1">
            <PlusIcon className="text-accent" size={18} />
            <h2 className="font-semibold text-ink text-[1.05rem]">Quick capture</h2>
          </div>
          <p className="text-sm text-ink-soft mb-4">
            Start a fresh note, paste any web / YouTube link, or speak your thoughts and we'll write them
            down. Paste a ChatGPT / Claude / Gemini / Perplexity share link too — we'll import the whole
            conversation.
          </p>
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="flex-1 flex items-center gap-2.5 bg-paper-100 rounded-xl border border-line px-3.5 py-2.5 focus-within:border-accent-soft transition-colors">
              <LinkIcon className="text-ink-faint shrink-0" size={17} />
              <input
                value={capture}
                onChange={(e) => setCapture(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleCapture()}
                placeholder="Paste a link — a web page, YouTube, or a ChatGPT/Claude share link…"
                className="flex-1 bg-transparent outline-none text-[0.95rem] text-ink placeholder:text-ink-faint min-w-0"
              />
            </div>
            <Button onClick={handleCapture} disabled={ingesting} className="shrink-0">
              {ingesting ? <Spinner size={16} /> : <LinkIcon size={16} />}
              {ingesting ? "Reading…" : "Save link"}
            </Button>
            <button
              onClick={() => openQuickCapture()}
              title="Paste anything — a link, text, or an image"
              className="shrink-0 inline-flex items-center justify-center gap-2 rounded-xl px-3.5 py-2.5 text-sm font-semibold border border-line bg-paper-200 text-ink-soft hover:text-ink hover:bg-paper-300 transition-colors active:scale-[0.98]"
            >
              <SparkIcon size={16} className="text-accent" />
              Paste anything
            </button>
            <NewNoteButton variant="soft" className="shrink-0" />
          </div>
          {/* Capture-type chooser + optional scope — once a link is in the box and AI is on. */}
          {looksLikeUrl(capture) && status?.aiEnabled && (
            <div className="mt-3 animate-fade-in">
              <p className="text-[0.8rem] text-ink-faint mb-1.5 px-0.5">What do you want to keep?</p>
              <div className="flex flex-wrap gap-1.5">
                {CAPTURE_TYPES.map((t) => (
                  <button
                    key={t.value}
                    onClick={() => setCaptureType(t.value)}
                    className={`px-3 py-1.5 rounded-full text-[0.82rem] font-medium border transition-colors ${
                      captureType === t.value
                        ? "bg-accent text-white border-accent"
                        : "bg-paper-100 text-ink-soft border-line hover:bg-paper-200"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <div className="mt-2.5 flex items-center gap-2.5 bg-paper-100 rounded-xl border border-line px-3.5 py-2.5 focus-within:border-accent-soft transition-colors">
                <SparkIcon className="text-accent shrink-0" size={16} />
                <input
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleCapture()}
                  placeholder={'Whole thing, or just a part? e.g. 2:15–10:30 or "the pricing section"'}
                  className="flex-1 bg-transparent outline-none text-[0.92rem] text-ink placeholder:text-ink-faint min-w-0"
                />
              </div>
            </div>
          )}
          {status?.aiEnabled && (
            <div className="mt-2.5 flex items-center gap-2">
              <MicButton mode="voice-note" onInsert={createFromDictation} labelWhenIdle="Dictate a note" />
              <span className="text-[0.78rem] text-ink-faint">Speak and it becomes a tidy note.</span>
            </div>
          )}
        </Card>

        {/* Recent notes */}
        <section>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-serif text-[1.4rem] font-semibold text-ink">Recent notes</h2>
            {recent.length > 0 && (
              <button
                onClick={onSeeAll}
                className="text-sm font-semibold text-accent hover:text-accent-hover"
              >
                See all →
              </button>
            )}
          </div>

          {recent.length === 0 ? (
            <Card className="p-10 text-center">
              <div className="mx-auto w-14 h-14 rounded-2xl bg-accent-faint flex items-center justify-center mb-4">
                <NotesIcon className="text-accent" size={26} />
              </div>
              <h3 className="font-semibold text-ink text-lg mb-1">No notes yet</h3>
              <p className="text-ink-soft text-sm max-w-sm mx-auto mb-5">
                Your notebook is empty. Write your first thought, or capture something from the web to get
                going.
              </p>
              <div className="flex justify-center gap-2.5">
                <Button onClick={createNote}>
                  <PlusIcon size={16} /> Write a note
                </Button>
              </div>
            </Card>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {recent.map((n) => (
                <Card key={n.id} hover onClick={() => openNote(n.id)} className="p-5">
                  <div className="flex items-center gap-2 mb-2.5">
                    <NoteTypeIcon type={n.type} className="text-ink-faint" />
                    <span className="text-[0.72rem] font-medium text-ink-faint uppercase tracking-wide">
                      {typeLabel(n.type)}
                    </span>
                  </div>
                  <h3 className="font-serif text-[1.15rem] font-semibold text-ink leading-snug line-clamp-2 mb-2">
                    {n.title}
                  </h3>
                  <div className="flex items-center gap-3 text-[0.78rem] text-ink-faint">
                    <span>{n.wordCount} words</span>
                    {n.outlinks.length > 0 && (
                      <span className="flex items-center gap-1">
                        <LinkIcon size={12} /> {n.outlinks.length}
                      </span>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

// ---------------- Results pane ----------------

function ResultsPane({
  data,
  query,
  searching,
  onPreview,
  onEntity,
  encycMap,
  onOpenEncyclopedia,
}: {
  data: ExploreResponse | null;
  query: string;
  searching: boolean;
  onPreview: (id: string) => void;
  onEntity: (name: string) => void;
  encycMap: Map<string, string>;
  onOpenEncyclopedia: (id: string) => void;
}) {
  if (!data && searching) {
    return (
      <div className="flex items-center gap-2 text-ink-soft py-10">
        <Spinner /> Searching your mind…
      </div>
    );
  }
  if (!data) return null;

  const nothing =
    data.results.length === 0 &&
    data.blocks.length === 0 &&
    data.entities.length === 0 &&
    data.relatedConcepts.length === 0;

  if (nothing) {
    return (
      <div className="py-14 text-center animate-fade-in">
        <div className="mx-auto w-14 h-14 rounded-2xl bg-paper-200 flex items-center justify-center mb-4">
          <SearchIcon className="text-ink-faint" size={26} />
        </div>
        <h3 className="font-semibold text-ink text-lg mb-1">Nothing came back for “{query}”.</h3>
        <p className="text-ink-soft text-sm max-w-sm mx-auto">
          Try a different word, or ask it as a question and let your brain answer.
        </p>
      </div>
    );
  }

  return (
    <div className="animate-fade-in space-y-8 pt-1">
      {/* Ranked results */}
      {data.results.length > 0 && (
        <section>
          <SectionHead
            title="Top matches"
            count={data.results.length}
            hint={data.signals.semantic ? "by meaning, words, links & importance" : "by words, links & importance"}
          />
          <div className="space-y-2.5">
            {data.results.map((r) => (
              <button
                key={r.id}
                onClick={() => onPreview(r.id)}
                className="group w-full text-left bg-card rounded-2xl border border-line shadow-card px-4 py-3.5 hover:shadow-soft hover:border-accent-soft transition-all"
              >
                <div className="flex items-start gap-3">
                  <NoteTypeIcon type={r.type} className="text-ink-faint mt-0.5 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-ink group-hover:text-accent transition-colors">
                        {r.title}
                      </span>
                      {r.matchKinds.map((k) => (
                        <MatchBadge key={k} kind={k} score={r.components.semantic} />
                      ))}
                    </div>
                    {r.snippet && (
                      <p className="text-[0.85rem] text-ink-faint mt-1 line-clamp-2">{r.snippet}</p>
                    )}
                    {/* The "why" chip — visible on every result. */}
                    <p className="mt-1.5 text-[0.78rem] text-ink-soft flex items-center gap-1.5">
                      <SparkIcon size={12} className="text-accent shrink-0" />
                      <span className="truncate">{r.why}</span>
                    </p>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Blocks */}
      {data.blocks.length > 0 && (
        <section>
          <SectionHead title="Passages" count={data.blocks.length} hint="the exact spots that match" />
          <div className="space-y-2.5">
            {data.blocks.map((b, i) => (
              <button
                key={`${b.noteId}-${i}`}
                onClick={() => onPreview(b.noteId)}
                className="group w-full text-left bg-paper-100 rounded-2xl border border-line px-4 py-3 hover:bg-card hover:border-accent-soft transition-all"
              >
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-[0.82rem] font-semibold text-ink truncate">{b.title}</span>
                  {b.heading && (
                    <span className="text-[0.72rem] text-ink-faint truncate">› {b.heading}</span>
                  )}
                </div>
                <p className="text-[0.85rem] text-ink-soft line-clamp-2">{b.excerpt}</p>
                <p className="mt-1 text-[0.74rem] text-ink-faint">{b.why}</p>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Entities */}
      {data.entities.length > 0 && (
        <section>
          <SectionHead title="People, ideas & things" count={data.entities.length} hint="named in your notes" />
          <div className="flex flex-wrap gap-2">
            {data.entities.map((e) => {
              const pageId = encycMap.get(e.name.toLowerCase());
              return (
                <span key={e.name} className="inline-flex items-center">
                  <EntityChip
                    name={e.name}
                    type={e.type}
                    mentionCount={e.mentionCount}
                    title={pageId ? `${e.why} · has an encyclopedia page` : e.why}
                    onClick={() => onEntity(e.name)}
                  />
                  {pageId && (
                    <button
                      onClick={() => onOpenEncyclopedia(pageId)}
                      title={`Open the encyclopedia page for ${e.name}`}
                      className="ml-1 inline-flex items-center gap-1 rounded-full border border-accent-soft/70 bg-accent-faint/60 px-2 py-1 text-[0.72rem] text-accent hover:bg-accent-faint transition-all"
                    >
                      <NotesIcon size={12} /> Page
                    </button>
                  )}
                </span>
              );
            })}
          </div>
        </section>
      )}

      {/* Related concepts — the discovery lever */}
      {data.relatedConcepts.length > 0 && (
        <section>
          <SectionHead
            title="You might have forgotten"
            count={data.relatedConcepts.length}
            hint="related, but not in your results"
            accent
          />
          <div className="space-y-2">
            {data.relatedConcepts.map((rc) => (
              <button
                key={rc.id}
                onClick={() => (rc.kind === "note" ? onPreview(rc.id) : onEntity(rc.title))}
                className="group w-full text-left bg-accent-faint/60 rounded-xl border border-accent-soft/60 px-4 py-2.5 hover:bg-accent-faint transition-all flex items-center gap-3"
              >
                {rc.kind === "note" ? (
                  <NotesIcon size={15} className="text-accent shrink-0" />
                ) : (
                  <SparkIcon size={15} className="text-accent shrink-0" />
                )}
                <span className="flex-1 min-w-0">
                  <span className="font-medium text-ink group-hover:text-accent transition-colors">
                    {rc.title}
                  </span>
                  <span className="block text-[0.75rem] text-ink-faint truncate">{rc.why}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Backlinks of the top result */}
      {data.backlinksOfTop.length > 0 && (
        <section>
          <SectionHead
            title="Links to the top result"
            count={data.backlinksOfTop.length}
            hint="notes that point here"
          />
          <div className="space-y-1.5">
            {data.backlinksOfTop.map((b) => (
              <button
                key={b.id}
                onClick={() => onPreview(b.id)}
                className="w-full text-left px-3.5 py-2.5 rounded-xl bg-card border border-line hover:border-accent-soft transition-colors flex items-center gap-2.5"
              >
                <LinkIcon size={14} className="text-ink-faint shrink-0" />
                <span className="flex-1 min-w-0">
                  <span className="text-[0.9rem] font-medium text-ink">{b.title}</span>
                  {b.context && (
                    <span className="block text-[0.76rem] text-ink-faint truncate">{b.context}</span>
                  )}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 text-sm font-semibold rounded-lg px-3 py-1.5 transition-all ${
        active ? "bg-accent-faint text-accent" : "text-ink-soft hover:text-ink hover:bg-paper-200"
      }`}
    >
      {children}
    </button>
  );
}

function SectionHead({
  title,
  count,
  hint,
  accent,
}: {
  title: string;
  count: number;
  hint?: string;
  accent?: boolean;
}) {
  return (
    <div className="flex items-baseline gap-2.5 mb-3">
      <h2 className={`font-serif text-[1.25rem] font-semibold ${accent ? "text-accent" : "text-ink"}`}>
        {title}
      </h2>
      <span className="text-[0.75rem] font-medium text-ink-faint bg-paper-200 rounded-full px-2 py-0.5">
        {count}
      </span>
      {hint && <span className="text-[0.78rem] text-ink-faint hidden sm:inline">{hint}</span>}
    </div>
  );
}

function MatchBadge({ kind, score }: { kind: "exact" | "semantic" | "entity"; score: number }) {
  const label =
    kind === "exact" ? "Exact" : kind === "semantic" ? `Meaning · ${Math.round(score * 100)}%` : "Entity";
  const cls =
    kind === "exact"
      ? "bg-paper-300 text-ink-soft"
      : kind === "semantic"
      ? "bg-accent-faint text-accent"
      : "bg-[#eef1e7] text-[#5f7048]";
  return (
    <span className={`text-[0.66rem] px-1.5 py-0.5 rounded-md font-medium shrink-0 ${cls}`}>{label}</span>
  );
}
