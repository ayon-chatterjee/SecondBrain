import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, type StudyCard } from "../lib/api";
import { Button, Card, Spinner, useToast } from "../components/ui";
import {
  HistoryIcon,
  SparkIcon,
  CheckIcon,
  ArrowLeftIcon,
  NotesIcon,
  ListIcon,
} from "../components/Icons";

type Grade = "again" | "hard" | "good" | "easy";

const GRADES: { grade: Grade; label: string; hint: string; cls: string; key: string }[] = [
  { grade: "again", label: "Again", hint: "< 1m", cls: "bg-[#f6e3e0] text-[#a5352f] hover:bg-[#efd2ce]", key: "1" },
  { grade: "hard", label: "Hard", hint: "soon", cls: "bg-paper-200 text-ink hover:bg-paper-300", key: "2" },
  { grade: "good", label: "Good", hint: "on track", cls: "bg-accent-faint text-accent hover:bg-accent-soft", key: "3" },
  { grade: "easy", label: "Easy", hint: "later", cls: "bg-[#e3efe6] text-[#2f6b45] hover:bg-[#d4e7da]", key: "4" },
];

export default function StudyPage() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  // Optional ?noteId= to review a single note's cards (from "Study now").
  const noteId = params.get("noteId") || undefined;
  // ?mode=quiz to jump straight into a quiz for that note.
  const initialQuiz = params.get("mode") === "quiz";
  const topic = params.get("topic") || undefined;

  const [tab, setTab] = useState<"review" | "quiz">(initialQuiz ? "quiz" : "review");

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-2xl w-full mx-auto px-5 sm:px-8 pt-6 sm:pt-8 pb-16 animate-fade-up">
        <header className="mb-6">
          <button
            onClick={() => nav(-1)}
            className="flex items-center gap-1.5 text-sm font-medium text-ink-soft hover:text-ink transition-colors mb-3"
          >
            <ArrowLeftIcon size={17} /> Back
          </button>
          <div className="flex items-center gap-2.5 mb-1.5">
            <span className="h-9 w-9 rounded-xl bg-accent-faint flex items-center justify-center">
              <HistoryIcon className="text-accent" size={20} />
            </span>
            <h1 className="font-serif text-[1.9rem] sm:text-[2.2rem] leading-tight font-semibold text-ink tracking-tight">
              Study
            </h1>
          </div>
          <p className="text-ink-soft text-[1.02rem]">
            A calm few minutes with your own notes. Flip a card, be honest about how it went, and the
            spacing takes care of itself.
          </p>
        </header>

        {/* Tabs */}
        <div className="inline-flex bg-paper-200 rounded-xl p-1 border border-line mb-6">
          <TabBtn active={tab === "review"} onClick={() => setTab("review")} Icon={HistoryIcon} label="Flashcards" />
          <TabBtn active={tab === "quiz"} onClick={() => setTab("quiz")} Icon={ListIcon} label="Quiz" />
        </div>

        {tab === "review" ? (
          <ReviewMode noteId={noteId} />
        ) : (
          <QuizMode noteId={noteId} topic={topic} />
        )}
      </div>
    </div>
  );
}

// ---------------- Flashcard review ----------------

function ReviewMode({ noteId }: { noteId?: string }) {
  const toast = useToast();
  const [cards, setCards] = useState<StudyCard[] | null>(null);
  const [idx, setIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [grading, setGrading] = useState(false);
  const [reviewed, setReviewed] = useState(0);
  const [total, setTotal] = useState(0);

  const load = useCallback(() => {
    setCards(null);
    api
      .studyDue(noteId)
      .then((r) => {
        // For a note-scoped session, only cards actually due keep the loop tight,
        // but if none are due yet (freshly made) fall back to all of the note's.
        let list = r.cards;
        if (noteId) {
          const due = list.filter((c) => !c.due || Date.parse(c.due) <= Date.now());
          list = due.length ? due : list;
        }
        setCards(list);
        setTotal(list.length);
        setIdx(0);
        setFlipped(false);
        setReviewed(0);
      })
      .catch(() => {
        setCards([]);
        toast.push("Couldn't load your cards — is the app running?", "err");
      });
  }, [noteId, toast]);

  useEffect(() => load(), [load]);

  const current = cards && idx < cards.length ? cards[idx] : null;

  const grade = useCallback(
    async (g: Grade) => {
      if (!current || grading) return;
      setGrading(true);
      try {
        await api.gradeCard(current.id, g);
        setReviewed((n) => n + 1);
        setFlipped(false);
        setIdx((i) => i + 1);
      } catch {
        toast.push("Couldn't save that grade.", "err");
      } finally {
        setGrading(false);
      }
    },
    [current, grading, toast]
  );

  // Keyboard: space/enter to flip, 1-4 to grade once flipped.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!current) return;
      if (!flipped && (e.key === " " || e.key === "Enter")) {
        e.preventDefault();
        setFlipped(true);
        return;
      }
      if (flipped) {
        const g = GRADES.find((x) => x.key === e.key);
        if (g) {
          e.preventDefault();
          void grade(g.grade);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current, flipped, grade]);

  if (cards === null) {
    return (
      <div className="flex items-center gap-2 text-ink-soft text-sm py-10">
        <Spinner size={16} /> Gathering your cards…
      </div>
    );
  }

  // Done state — either nothing due, or we've reviewed everything.
  if (!current) {
    return (
      <Card className="p-8 text-center">
        <div className="h-14 w-14 rounded-2xl bg-accent-faint flex items-center justify-center mx-auto mb-4">
          <SparkIcon className="text-accent" size={26} />
        </div>
        <h2 className="font-serif text-[1.4rem] font-semibold text-ink mb-1.5">
          All caught up ✨
        </h2>
        <p className="text-ink-soft text-[0.95rem] max-w-sm mx-auto">
          {reviewed > 0
            ? `You reviewed ${reviewed} card${reviewed === 1 ? "" : "s"}. They'll come back around when it's time to remember them again.`
            : total === 0
            ? "No cards are due right now. Open a note and choose “Make flashcards” to start a deck."
            : "Nothing left to review right now — nicely done."}
        </p>
        {reviewed > 0 && (
          <Button variant="soft" onClick={load} className="mt-5">
            Check for more
          </Button>
        )}
      </Card>
    );
  }

  const progress = `${Math.min(reviewed + 1, total)} of ${total}`;

  return (
    <div>
      {/* Progress */}
      <div className="flex items-center justify-between mb-3">
        <span className="text-[0.8rem] font-semibold text-ink-faint uppercase tracking-wide">
          {progress}
        </span>
        {current.sourceLabel && (
          <span className="inline-flex items-center gap-1.5 text-[0.78rem] text-ink-faint">
            <NotesIcon size={13} /> {current.sourceLabel}
          </span>
        )}
      </div>
      <div className="h-1.5 rounded-full bg-paper-200 overflow-hidden mb-6">
        <div
          className="h-full bg-accent transition-all duration-300"
          style={{ width: `${total ? (reviewed / total) * 100 : 0}%` }}
        />
      </div>

      {/* Card */}
      <button
        onClick={() => !flipped && setFlipped(true)}
        className={`w-full text-left ${flipped ? "cursor-default" : "cursor-pointer"}`}
      >
        <Card className="p-8 min-h-[220px] flex flex-col justify-center">
          <p className="text-[0.72rem] font-semibold text-ink-faint uppercase tracking-wide mb-3">
            {flipped ? "Answer" : "Question"}
          </p>
          <p className="font-serif text-[1.3rem] leading-snug text-ink">{current.q}</p>
          {flipped && (
            <div className="mt-5 pt-5 border-t border-line animate-fade-up">
              <p className="text-[1.02rem] leading-relaxed text-ink-soft whitespace-pre-wrap">
                {current.a}
              </p>
            </div>
          )}
        </Card>
      </button>

      {/* Controls */}
      {!flipped ? (
        <div className="mt-5 flex items-center justify-center">
          <Button onClick={() => setFlipped(true)} className="px-8">
            Show answer
            <kbd className="ml-1 text-[0.68rem] font-semibold opacity-70">space</kbd>
          </Button>
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-4 gap-2.5">
          {GRADES.map((g) => (
            <button
              key={g.grade}
              onClick={() => grade(g.grade)}
              disabled={grading}
              className={`rounded-xl py-3 px-2 text-center transition-all active:scale-[0.97] disabled:opacity-50 ${g.cls}`}
            >
              <span className="block text-[0.92rem] font-semibold">{g.label}</span>
              <span className="block text-[0.68rem] opacity-70 mt-0.5">{g.hint}</span>
            </button>
          ))}
        </div>
      )}
      {flipped && (
        <p className="mt-3 text-center text-[0.74rem] text-ink-faint">
          Press 1–4 to grade · honest grades give better spacing
        </p>
      )}
    </div>
  );
}

// ---------------- Quiz mode ----------------

function QuizMode({ noteId, topic }: { noteId?: string; topic?: string }) {
  const toast = useToast();
  const nav = useNavigate();
  const [questions, setQuestions] = useState<
    { q: string; choices: string[]; answerIndex: number }[] | null
  >(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [idx, setIdx] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [score, setScore] = useState(0);
  const [done, setDone] = useState(false);

  const generate = useCallback(async () => {
    if (!noteId && !topic) return;
    setLoading(true);
    setNotice(null);
    setQuestions(null);
    try {
      const r = await api.quiz({ noteId, topic });
      if (r.ok && r.questions && r.questions.length) {
        setQuestions(r.questions);
        setIdx(0);
        setPicked(null);
        setScore(0);
        setDone(false);
      } else if (r.aiEnabled === false || r.notice) {
        setNotice(r.notice || "Add a free AI key in Settings to generate a quiz.");
      } else {
        setNotice(r.error || "Couldn't build a quiz from this note.");
      }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Couldn't build a quiz.");
    } finally {
      setLoading(false);
    }
  }, [noteId, topic]);

  const current = questions && idx < questions.length ? questions[idx] : null;

  const pick = (i: number) => {
    if (picked !== null || !current) return;
    setPicked(i);
    if (i === current.answerIndex) setScore((s) => s + 1);
  };

  const next = () => {
    if (!questions) return;
    if (idx + 1 >= questions.length) {
      setDone(true);
    } else {
      setIdx((n) => n + 1);
      setPicked(null);
    }
  };

  // No target → guide the user.
  if (!noteId && !topic) {
    return (
      <Card className="p-8 text-center">
        <p className="text-ink-soft text-[0.95rem] max-w-sm mx-auto">
          Quizzes are built from a single note. Open a note, then use its ⋯ menu → “Quiz me”, and
          you'll land right here.
        </p>
        <Button variant="soft" onClick={() => nav("/notes")} className="mt-5">
          Browse notes
        </Button>
      </Card>
    );
  }

  if (notice) {
    return (
      <Card className="p-8 text-center">
        <p className="text-ink-soft text-[0.95rem] max-w-sm mx-auto">{notice}</p>
        <div className="flex items-center justify-center gap-2.5 mt-5">
          <Button variant="soft" onClick={generate}>
            Try again
          </Button>
          <Button variant="ghost" onClick={() => nav("/settings")}>
            Open Settings
          </Button>
        </div>
      </Card>
    );
  }

  if (!questions && !loading) {
    return (
      <Card className="p-8 text-center">
        <div className="h-14 w-14 rounded-2xl bg-accent-faint flex items-center justify-center mx-auto mb-4">
          <ListIcon className="text-accent" size={24} />
        </div>
        <h2 className="font-serif text-[1.3rem] font-semibold text-ink mb-1.5">Quiz yourself</h2>
        <p className="text-ink-soft text-[0.95rem] max-w-sm mx-auto mb-5">
          A handful of multiple-choice questions drawn straight from this note. See how much stuck.
        </p>
        <Button onClick={generate}>
          <SparkIcon size={16} /> Generate quiz
        </Button>
      </Card>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-ink-soft text-sm py-10">
        <Spinner size={16} /> Writing your quiz…
      </div>
    );
  }

  if (done && questions) {
    const pct = Math.round((score / questions.length) * 100);
    return (
      <Card className="p-8 text-center">
        <div className="h-14 w-14 rounded-2xl bg-accent-faint flex items-center justify-center mx-auto mb-4">
          <CheckIcon className="text-accent" size={26} />
        </div>
        <h2 className="font-serif text-[1.5rem] font-semibold text-ink mb-1">
          {score} / {questions.length}
        </h2>
        <p className="text-ink-soft text-[0.95rem] mb-5">
          {pct >= 80
            ? "That's a strong recall — this one's sticking."
            : pct >= 50
            ? "A solid start. A review pass would lock in the rest."
            : "Worth another look — try making flashcards from this note."}
        </p>
        <div className="flex items-center justify-center gap-2.5">
          <Button onClick={generate}>Try a new set</Button>
          <Button variant="ghost" onClick={() => nav(-1)}>
            Done
          </Button>
        </div>
      </Card>
    );
  }

  if (!current) return null;

  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <span className="text-[0.8rem] font-semibold text-ink-faint uppercase tracking-wide">
          {idx + 1} of {questions!.length}
        </span>
        <span className="text-[0.8rem] font-semibold text-accent">Score {score}</span>
      </div>
      <div className="h-1.5 rounded-full bg-paper-200 overflow-hidden mb-6">
        <div
          className="h-full bg-accent transition-all duration-300"
          style={{ width: `${(idx / questions!.length) * 100}%` }}
        />
      </div>

      <Card className="p-7">
        <p className="font-serif text-[1.25rem] leading-snug text-ink mb-5">{current.q}</p>
        <div className="space-y-2.5">
          {current.choices.map((choice, i) => {
            const isCorrect = i === current.answerIndex;
            const isPicked = i === picked;
            let cls = "bg-paper-100 border-line hover:border-accent-soft hover:bg-card";
            if (picked !== null) {
              if (isCorrect) cls = "bg-[#e3efe6] border-[#7fb592] text-[#2f6b45]";
              else if (isPicked) cls = "bg-[#f6e3e0] border-[#d9a7a2] text-[#a5352f]";
              else cls = "bg-paper-100 border-line opacity-60";
            }
            return (
              <button
                key={i}
                onClick={() => pick(i)}
                disabled={picked !== null}
                className={`w-full text-left px-4 py-3 rounded-xl border text-[0.95rem] font-medium text-ink transition-all flex items-center gap-3 ${cls}`}
              >
                <span className="h-6 w-6 rounded-full border border-current flex items-center justify-center text-[0.72rem] font-bold shrink-0">
                  {String.fromCharCode(65 + i)}
                </span>
                <span className="flex-1">{choice}</span>
                {picked !== null && isCorrect && <CheckIcon size={16} />}
              </button>
            );
          })}
        </div>
      </Card>

      {picked !== null && (
        <div className="mt-5 flex justify-end">
          <Button onClick={next}>
            {idx + 1 >= questions!.length ? "See score" : "Next question"}
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------- Bits ----------------

function TabBtn({
  active,
  onClick,
  Icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  Icon: (p: any) => JSX.Element;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-[0.86rem] font-medium transition-all ${
        active ? "bg-card text-ink shadow-sm" : "text-ink-soft hover:text-ink"
      }`}
    >
      <Icon size={15} /> {label}
    </button>
  );
}
