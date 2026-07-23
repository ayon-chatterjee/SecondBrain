import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { Button, Card, Spinner, useToast } from "../components/ui";
import {
  InsightsIcon,
  CalendarIcon,
  SparkIcon,
  NotesIcon,
  HistoryIcon,
  CheckIcon,
  LinkIcon,
  ChevronRightIcon,
} from "../components/Icons";

// Shapes mirror the api helpers (kept loose to avoid churn if the server grows).
type OnThisDay = Awaited<ReturnType<typeof api.onThisDay>>;
type Resurface = Awaited<ReturnType<typeof api.resurface>>;
type ReportsList = Awaited<ReturnType<typeof api.intelReports>>;
type GeneratedReport = NonNullable<Awaited<ReturnType<typeof api.intelReport>>["report"]>;
type Encyclopedia = Awaited<ReturnType<typeof api.encyclopedia>>;

export default function InsightsPage() {
  const nav = useNavigate();
  const toast = useToast();

  const [status, setStatus] = useState<any>(null);
  const [otd, setOtd] = useState<OnThisDay | null>(null);
  const [forgotten, setForgotten] = useState<Resurface | null>(null);
  const [reports, setReports] = useState<ReportsList | null>(null);
  const [encyc, setEncyc] = useState<Encyclopedia | null>(null);

  // Freshly-generated report content (has bullets) keyed by period, layered on
  // top of the saved list.
  const [freshReport, setFreshReport] = useState<Record<string, GeneratedReport>>({});
  const [generating, setGenerating] = useState<"week" | "month" | null>(null);
  const [buildingEncyc, setBuildingEncyc] = useState(false);

  const openNote = (id: string) => nav(`/note/${encodeURIComponent(id)}`);

  const buildEncyclopedia = async () => {
    if (buildingEncyc) return;
    setBuildingEncyc(true);
    try {
      const r = await api.rebuildEncyclopedia();
      if (r.ok && r.aiEnabled !== false) {
        toast.push(
          r.queued
            ? `Building ${r.queued} encyclopedia page${r.queued === 1 ? "" : "s"} in the background — check back shortly.`
            : "Your encyclopedia is already up to date.",
          "ok"
        );
        // Refresh the list a moment later so freshly-written pages appear.
        setTimeout(() => api.encyclopedia().then(setEncyc).catch(() => {}), 1500);
      } else {
        toast.push(r.notice || r.error || "Add a free AI key in Settings to build your encyclopedia.", "err");
      }
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Couldn't build the encyclopedia.", "err");
    } finally {
      setBuildingEncyc(false);
    }
  };

  useEffect(() => {
    api.status().then(setStatus).catch(() => {});
    api.onThisDay().then(setOtd).catch(() => {});
    api.resurface({ limit: 5 }).then(setForgotten).catch(() => {});
    api.intelReports().then(setReports).catch(() => {});
    api.encyclopedia().then(setEncyc).catch(() => {});
  }, []);

  const aiEnabled = !!status?.aiEnabled;
  const dueCount: number = status?.intel?.study?.due ?? 0;
  const totalCards: number = status?.intel?.study?.total ?? 0;

  const generate = async (period: "week" | "month") => {
    if (generating) return;
    setGenerating(period);
    try {
      const r = await api.intelReport(period);
      if (r.ok && r.report) {
        setFreshReport((m) => ({ ...m, [period]: r.report! }));
        toast.push(
          `Your ${period === "week" ? "weekly" : "monthly"} report is ready.`,
          "ok",
          { action: { label: "Open note", onClick: () => openNote(r.report!.id) } }
        );
        // Refresh the saved list so the note link is present after reload too.
        api.intelReports().then(setReports).catch(() => {});
      } else {
        toast.push(r.error || "Couldn't generate that report.", "err");
      }
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Couldn't generate that report.", "err");
    } finally {
      setGenerating(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-5xl w-full mx-auto px-5 sm:px-8 pt-6 sm:pt-8 pb-14 animate-fade-up">
        {/* Header */}
        <header className="mb-6">
          <div className="flex items-center gap-2.5 mb-1.5">
            <span className="h-9 w-9 rounded-xl bg-accent-faint flex items-center justify-center">
              <InsightsIcon className="text-accent" size={20} />
            </span>
            <h1 className="font-serif text-[1.9rem] sm:text-[2.2rem] leading-tight font-semibold text-ink tracking-tight">
              Insights
            </h1>
          </div>
          <p className="text-ink-soft text-[1.02rem]">
            A quiet look back at your thinking — what you’ve been working on, what’s worth
            revisiting, and the ideas you may have forgotten.
          </p>
        </header>

        {/* Knowledge stats */}
        <StatRow
          stats={[
            { label: "Notes", value: status?.noteCount ?? "—" },
            { label: "Things indexed", value: status?.entities?.entityCount ?? "—" },
            {
              label: "Reports written",
              value: reports ? reports.reports.length : "—",
            },
            { label: "Study cards", value: totalCards },
            { label: "Encyclopedia", value: encyc ? encyc.pages.length : "—" },
          ]}
        />

        {/* Two-column masonry-ish grid on wide screens. */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 mt-6">
          {/* This week report */}
          <ReportCard
            period="week"
            title="This week"
            aiEnabled={aiEnabled}
            saved={reports?.reports.find((r) => r.period === "week")}
            fresh={freshReport.week}
            generating={generating === "week"}
            onGenerate={() => generate("week")}
            onOpen={openNote}
          />

          {/* This month report */}
          <ReportCard
            period="month"
            title="This month"
            aiEnabled={aiEnabled}
            saved={reports?.reports.find((r) => r.period === "month")}
            fresh={freshReport.month}
            generating={generating === "month"}
            onGenerate={() => generate("month")}
            onOpen={openNote}
          />

          {/* On This Day */}
          <Card className="p-6 lg:col-span-1">
            <CardHead icon={<CalendarIcon size={18} className="text-accent" />} title="On this day" />
            {otd === null ? (
              <Loading />
            ) : otd.count === 0 ? (
              <Empty
                text="Nothing from earlier years lands on today’s date yet. As your notes gather history, memories will surface here."
              />
            ) : (
              <div className="space-y-4">
                {otd.groups.map((g) => (
                  <div key={g.bucket}>
                    <p className="text-[0.72rem] font-semibold text-ink-faint uppercase tracking-wide mb-1.5">
                      {g.label}
                    </p>
                    <div className="space-y-1.5">
                      {g.notes.map((n) => (
                        <RowLink key={n.id} onClick={() => openNote(n.id)} title={n.title} sub={n.ago} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Forgotten ideas */}
          <Card className="p-6 lg:col-span-1">
            <CardHead
              icon={<SparkIcon size={18} className="text-accent" />}
              title="Ideas worth revisiting"
            />
            {forgotten === null ? (
              <Loading />
            ) : forgotten.notes.length === 0 ? (
              <Empty text="Every well-connected idea is still fresh in your recent notes — nothing’s been left to gather dust yet." />
            ) : (
              <div className="space-y-1.5">
                {forgotten.notes.map((n) => (
                  <RowLink key={n.id} onClick={() => openNote(n.id)} title={n.title} sub={n.why} />
                ))}
              </div>
            )}
          </Card>

          {/* Due for review */}
          <Card className="p-6 lg:col-span-2">
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:justify-between">
              <div>
                <CardHead
                  icon={<HistoryIcon size={18} className="text-accent" />}
                  title="Due for review"
                />
                {totalCards === 0 ? (
                  <p className="text-sm text-ink-soft max-w-md">
                    Turn any note into flashcards to remember it for good — open a note and choose
                    “Make flashcards”. They’ll show up here for review.
                  </p>
                ) : dueCount === 0 ? (
                  <p className="text-sm text-ink-soft">
                    You’re all caught up — no cards due right now. Nice work.
                  </p>
                ) : (
                  <p className="text-sm text-ink-soft">
                    <span className="font-semibold text-ink">{dueCount}</span>{" "}
                    {dueCount === 1 ? "card is" : "cards are"} ready for a quick review.
                  </p>
                )}
              </div>
              <Button
                variant={dueCount > 0 ? "primary" : "soft"}
                onClick={() => nav("/study")}
                title={totalCards === 0 ? "Make flashcards from a note to start studying" : "Open study mode"}
                className="shrink-0"
              >
                <CheckIcon size={16} />
                {dueCount > 0 ? `Review ${dueCount}` : "Study mode"}
              </Button>
            </div>
          </Card>

          {/* Your encyclopedia */}
          <Card className="p-6 lg:col-span-2">
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:justify-between">
              <div className="min-w-0">
                <CardHead
                  icon={<NotesIcon size={18} className="text-accent" />}
                  title={
                    encyc && encyc.pages.length > 0
                      ? `Your encyclopedia — ${encyc.pages.length} concept${encyc.pages.length === 1 ? "" : "s"}`
                      : "Your encyclopedia"
                  }
                />
                {encyc === null ? (
                  <Loading />
                ) : encyc.pages.length === 0 ? (
                  <p className="text-sm text-ink-soft max-w-md">
                    As the people, ideas and things in your notes recur, this builds a living page for each
                    one — what it is, why it matters to you, and where it shows up.{" "}
                    {aiEnabled ? "Build the first pages now." : "Add a free AI key in Settings to start."}
                  </p>
                ) : (
                  <>
                    <p className="text-sm text-ink-soft mb-2.5">
                      Living pages your notes wrote — open one, or browse the folder in Notes.
                      {encyc.status.stale > 0 && (
                        <span className="text-ink-faint">
                          {" "}
                          {encyc.status.stale} page{encyc.status.stale === 1 ? "" : "s"} out of date.
                        </span>
                      )}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {encyc.pages.slice(0, 8).map((p) => (
                        <button
                          key={p.id}
                          onClick={() => openNote(p.id)}
                          className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper-100 px-3 py-1 text-[0.82rem] text-ink hover:border-accent-soft hover:bg-card transition-all"
                          title={p.mentionCount ? `${p.mentionCount} notes` : undefined}
                        >
                          {p.entity}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {encyc && encyc.pages.length > 0 && (
                  <Button variant="soft" onClick={() => nav("/notes")} title="Browse all encyclopedia notes">
                    Browse
                  </Button>
                )}
                {aiEnabled && (
                  <Button
                    variant={encyc && encyc.pages.length > 0 ? "soft" : "primary"}
                    onClick={buildEncyclopedia}
                    disabled={buildingEncyc}
                    title="Generate or refresh encyclopedia pages"
                  >
                    {buildingEncyc ? <Spinner /> : <SparkIcon size={16} />}
                    {encyc && encyc.pages.length > 0 ? "Update" : "Build"}
                  </Button>
                )}
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

// ---------------- Report card ----------------

function ReportCard({
  period,
  title,
  aiEnabled,
  saved,
  fresh,
  generating,
  onGenerate,
  onOpen,
}: {
  period: "week" | "month";
  title: string;
  aiEnabled: boolean;
  saved?: ReportsList["reports"][number];
  fresh?: GeneratedReport;
  generating: boolean;
  onGenerate: () => void;
  onOpen: (id: string) => void;
}) {
  const noteId = fresh?.id || saved?.id;
  const label = period === "week" ? "weekly review" : "monthly review";

  // Prefer fresh bullets; else fall back to the saved note's title only.
  const bullets: string[] = fresh
    ? [
        ...fresh.content.themes.slice(0, 3).map((t) => t),
        ...fresh.content.achievements.slice(0, 2),
      ].slice(0, 4)
    : [];

  return (
    <Card className="p-6 flex flex-col">
      <CardHead
        icon={<InsightsIcon size={18} className="text-accent" />}
        title={title}
        sub={period === "week" ? "your last 7 days" : "your last month"}
      />

      {!aiEnabled && !saved ? (
        <div className="flex-1">
          <p className="text-sm text-ink-soft">
            Reports read back over your recent notes and pull out themes, decisions and what you
            learned. Add a free AI key in Settings to generate one.
          </p>
        </div>
      ) : fresh || saved ? (
        <div className="flex-1">
          <button
            onClick={() => noteId && onOpen(noteId)}
            className="group text-left w-full"
          >
            <span className="font-serif text-[1.1rem] font-semibold text-ink group-hover:text-accent transition-colors leading-snug block">
              {fresh?.label || saved?.title}
            </span>
          </button>
          {bullets.length > 0 && (
            <ul className="mt-2.5 space-y-1.5">
              {bullets.map((b, i) => (
                <li key={i} className="text-[0.86rem] text-ink-soft flex gap-2">
                  <span className="text-accent mt-1.5 h-1 w-1 rounded-full bg-accent shrink-0" />
                  <span className="line-clamp-2">{b}</span>
                </li>
              ))}
            </ul>
          )}
          {fresh && (
            <p className="mt-2 text-[0.76rem] text-ink-faint">
              Based on {fresh.noteCount} note{fresh.noteCount === 1 ? "" : "s"}
              {fresh.via ? ` · via ${fresh.via}` : ""}.
            </p>
          )}
        </div>
      ) : (
        <div className="flex-1">
          <p className="text-sm text-ink-soft">
            No {label} yet. Generate one and it’ll be saved as a note you can keep.
          </p>
        </div>
      )}

      {/* Actions */}
      <div className="mt-4 flex items-center gap-2.5">
        {(aiEnabled || saved) && (
          <Button onClick={onGenerate} disabled={generating || !aiEnabled} className="shrink-0">
            {generating ? <Spinner size={16} /> : <SparkIcon size={16} />}
            {generating ? "Writing…" : saved || fresh ? "Regenerate" : "Generate now"}
          </Button>
        )}
        {noteId && (
          <button
            onClick={() => onOpen(noteId)}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-accent hover:text-accent-hover"
          >
            Open note <ChevronRightIcon size={15} />
          </button>
        )}
        {!aiEnabled && !saved && (
          <span className="text-[0.78rem] text-ink-faint">Add a key to generate reports</span>
        )}
      </div>
    </Card>
  );
}

// ---------------- Small building blocks ----------------

function StatRow({ stats }: { stats: { label: string; value: number | string }[] }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      {stats.map((s) => (
        <div
          key={s.label}
          className="bg-paper-100 rounded-2xl border border-line px-4 py-3.5 text-center"
        >
          <div className="font-serif text-[1.6rem] font-semibold text-ink leading-none">
            {s.value}
          </div>
          <div className="mt-1 text-[0.74rem] font-medium text-ink-faint uppercase tracking-wide">
            {s.label}
          </div>
        </div>
      ))}
    </div>
  );
}

function CardHead({
  icon,
  title,
  sub,
}: {
  icon: React.ReactNode;
  title: string;
  sub?: string;
}) {
  return (
    <div className="flex items-baseline gap-2.5 mb-3">
      <span className="translate-y-0.5">{icon}</span>
      <h2 className="font-serif text-[1.25rem] font-semibold text-ink">{title}</h2>
      {sub && <span className="text-[0.78rem] text-ink-faint">{sub}</span>}
    </div>
  );
}

function RowLink({ onClick, title, sub }: { onClick: () => void; title: string; sub?: string }) {
  return (
    <button
      onClick={onClick}
      className="group w-full text-left px-3 py-2 rounded-xl bg-paper-100 border border-line hover:bg-card hover:border-accent-soft transition-all flex items-center gap-2.5"
    >
      <NotesIcon size={15} className="text-ink-faint shrink-0" />
      <span className="flex-1 min-w-0">
        <span className="block text-[0.9rem] font-medium text-ink group-hover:text-accent transition-colors truncate">
          {title}
        </span>
        {sub && <span className="block text-[0.74rem] text-ink-faint truncate">{sub}</span>}
      </span>
      <LinkIcon size={13} className="text-ink-faint opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
    </button>
  );
}

function Loading() {
  return (
    <div className="flex items-center gap-2 text-ink-soft text-sm py-6">
      <Spinner size={16} /> Looking back…
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="text-sm text-ink-soft py-1">{text}</p>;
}
