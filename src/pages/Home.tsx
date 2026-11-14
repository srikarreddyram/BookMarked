import { ArrowDown, ArrowUp, Check } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Backdrop } from "../components/backdrop";
import { Cover, Portrait, Shelf, Stars } from "../components/book";
import { Heatmap } from "../components/heatmap";
import { Button, Checkbox, cn, Dialog, Empty, Input, Section } from "../components/ui";
import { firstAuthor, fmtNum, pct } from "../lib/format";
import { useDbMutation, useDbQuery } from "../lib/hooks";
import { catalogueCounts, discoveryShelf } from "../lib/repo/catalogue";
import { activitySince } from "../lib/repo/diary";
import { createList } from "../lib/repo/lists";
import {
  currentlyReading, libraryQuery, recentlyAdded, recentlyFinished, recentReviews, setStatus, updateProgress, type LibraryRow,
} from "../lib/repo/library";
import { DASHBOARD_LABEL, DEFAULT_DASHBOARD, getGoal, getSetting, setGoal, setSetting, withAllSections, type DashboardSection } from "../lib/repo/settings";
import { distributions, favouriteAuthors, favouriteGenres, yearStats } from "../lib/repo/stats";
import { useCoverTone } from "../lib/tone";

const YEAR = new Date().getFullYear();

export default function Home() {
  const nav = useNavigate();
  const layout = useDbQuery(["setting", "dashboard"], async () => withAllSections(await getSetting("dashboard", DEFAULT_DASHBOARD)));
  const reading = useDbQuery(["home", "reading"], currentlyReading);
  const finished = useDbQuery(["home", "finished"], () => recentlyFinished(12));
  const year = useDbQuery(["year-stats", YEAR], () => yearStats(YEAR));
  const counts = useDbQuery(["catalogue-counts"], catalogueCounts);
  const [customise, setCustomise] = useState(false);
  const newList = useDbMutation(() => createList("Untitled list"));

  const today = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const empty = layout.data && reading.data && finished.data && !reading.data.length && !finished.data.length;
  const heroBook = reading.data?.[0] ?? finished.data?.[0];
  const sections = layout.data?.filter((s) => s.visible) ?? [];

  return (
    <div className="fade-in">
      <Backdrop coverId={heroBook?.primary_cover_id} height={640} />
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-2 text-[12.5px] text-muted">
        <span className="label text-soft">{today}</span>
        <nav className="flex flex-wrap items-center gap-x-4 gap-y-1 md:ml-auto md:gap-x-5">
          <QuickAction onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }))}>Add a book</QuickAction>
          <QuickAction onClick={() => nav("/library?status=read")}>Write a review</QuickAction>
          <QuickAction onClick={async () => nav(`/lists/${await newList.mutateAsync(undefined)}`)}>New list</QuickAction>
          <QuickAction onClick={() => nav("/library")}>Library</QuickAction>
          <button onClick={() => setCustomise(true)} className="text-faint hover:text-muted">
            Customise
          </button>
        </nav>
      </div>

      {empty ? (
        <Welcome works={counts.data?.works ?? 0} />
      ) : (
        <>
          {sections[0]?.id === "reading" || !sections.length ? null : <div className="h-10" />}
          {sections.map((s) => (
            <HomeSection key={s.id} id={s.id} reading={reading.data} finishedFallback={finished.data?.[0]} yearBooks={year.data?.books ?? 0} />
          ))}
        </>
      )}

      <CustomiseDialog open={customise} onOpenChange={setCustomise} layout={layout.data ?? DEFAULT_DASHBOARD} />
    </div>
  );
}

function QuickAction({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="text-soft underline decoration-white/20 underline-offset-4 hover:text-ink hover:decoration-white/60">
      {children}
    </button>
  );
}

function Welcome({ works }: { works: number }) {
  const classics = useDbQuery(["discovery", "popular-classics", 16], () => discoveryShelf("popular-classics", 16));
  return (
    <>
      <header className="pb-14 pt-24">
        <h1 className="display max-w-[880px] text-[44px] leading-[0.98] md:text-[72px]">A library of your own.</h1>
        <p className="prose-literary mt-6 max-w-[620px] text-[19px]">
          {fmtNum(works)} books, searchable offline. Mark what you've read and what you want to, rate in half-stars, review, keep a diary
          of every reading, and see your year take shape.
        </p>
        <Button variant="primary" className="mt-8 h-10 px-5 text-[14px]" onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }))}>
          Find your first book
        </Button>
      </header>
      <Section title="Start with a classic" action={{ label: "Browse everything", to: "/search" }}>
        <Shelf works={classics.data} />
      </Section>
    </>
  );
}

function HomeSection({ id, reading, finishedFallback, yearBooks }: { id: DashboardSection; reading: LibraryRow[] | undefined; finishedFallback?: LibraryRow; yearBooks: number }) {
  switch (id) {
    case "reading":
      return <Hero reading={reading} fallback={finishedFallback} yearBooks={yearBooks} />;
    case "goal":
      return <Numbers />;
    case "snapshot":
      return <Activity />;
    case "finished":
      return <Finished />;
    case "upnext":
      return <UpNext />;
    case "added":
      return <Added />;
    case "reviews":
      return <Reviews />;
    case "authors":
      return <Authors />;
    case "genres":
      return <Genres />;
  }
}

// ───────────── Hero ─────────────

function Hero({ reading, fallback, yearBooks }: { reading: LibraryRow[] | undefined; fallback?: LibraryRow; yearBooks: number }) {
  const book = reading?.[0];
  const tone = useCoverTone(book?.primary_cover_id ?? fallback?.primary_cover_id);
  if (!reading) return <div className="h-[420px]" />;
  if (!book) {
    return (
      <section className="pb-16 pt-20">
        <div className="label mb-4" style={{ color: tone?.bright }}>
          Nothing on the go
        </div>
        <h1 className="display max-w-[900px] text-[38px] leading-[1] md:text-[64px]">
          {yearBooks} {yearBooks === 1 ? "book" : "books"} finished in {YEAR}.
        </h1>
        {fallback && (
          <p className="prose-literary mt-4 text-[19px]">
            Last finished: <Link to={`/book/${fallback.id}`} className="italic text-ink hover:underline">{fallback.title}</Link>. What's next?
          </p>
        )}
      </section>
    );
  }
  return (
    <section className="grid grid-cols-[118px_minmax(0,1fr)] items-end gap-5 pb-10 pt-8 md:grid-cols-[230px_minmax(0,1fr)] md:gap-12 md:pb-16 md:pt-14">
      <Link to={`/book/${book.id}`} className="cover-hover block">
        <Cover coverId={book.primary_cover_id} title={book.title} author={firstAuthor(book.authors)} size="L" />
      </Link>
      <div className="min-w-0 pb-1">
        <div className="label mb-4" style={{ color: tone?.bright ?? "var(--accent-strong)" }}>
          Continue reading
        </div>
        <Link to={`/book/${book.id}`} className="display block text-[30px] leading-[1] text-ink hover:underline decoration-white/20 underline-offset-8 md:text-[60px] md:leading-[0.98]">
          {book.title}
        </Link>
        <div className="mt-2 text-[14px] text-soft md:mt-3 md:text-[16px]">{firstAuthor(book.authors)}</div>
        <div className="hidden md:block">
          <HeroProgress book={book} accent={tone?.bright} />
        </div>
        {reading.length > 1 && (
          <div className="mt-8 flex items-center gap-4">
            <span className="label">Also reading</span>
            {reading.slice(1, 6).map((b) => (
              <Link key={b.id} to={`/book/${b.id}`} className="w-9" title={`${b.title} · ${pct(b.current_page, b.total_pages)}%`}>
                <Cover coverId={b.primary_cover_id} title={b.title} size="S" />
              </Link>
            ))}
          </div>
        )}
      </div>
      <div className="col-span-2 md:hidden">
        <HeroProgress book={book} accent={tone?.bright} />
      </div>
    </section>
  );
}

function HeroProgress({ book, accent }: { book: LibraryRow; accent?: string }) {
  const [page, setPage] = useState("");
  const progress = useDbMutation((p: number) => updateProgress(book.personal_book_id!, p), {
    success: (r) => (r.finished ? "That's the last page. Mark it as finished when you're ready." : "Progress saved"),
  });
  const finish = useDbMutation(() => setStatus(book.personal_book_id!, "read"), { success: `Finished “${book.title}”` });
  const p = pct(book.current_page, book.total_pages);
  return (
    <div className="mt-1 max-w-[620px] md:mt-8">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="tabular font-serif text-[28px] leading-none text-ink md:text-[34px]">
          {p}
          <span className="text-[18px] text-muted">%</span>
        </span>
        <span className="tabular text-[13px] text-muted">
          {book.total_pages ? `page ${book.current_page} of ${book.total_pages}` : `page ${book.current_page}`}
          {book.total_pages ? ` · ${book.total_pages - book.current_page} to go` : ""}
        </span>
      </div>
      <div className="mt-3 h-[5px] overflow-hidden rounded-full bg-white/10">
        <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${p}%`, background: accent ?? "var(--accent)" }} />
      </div>
      <form
        className="mt-4 flex flex-wrap items-center gap-2 md:mt-5"
        onSubmit={(e) => {
          e.preventDefault();
          const n = Number(page);
          if (page !== "" && Number.isFinite(n) && n >= 0) progress.mutate(n);
          setPage("");
        }}
      >
        <Input type="number" min={0} value={page} onChange={(e) => setPage(e.target.value)} placeholder="I'm on page…" className="h-9 w-[132px] border-white/15 bg-black/25 backdrop-blur md:w-40" aria-label="Current page" />
        <Button variant="primary" className="h-9" disabled={!page}>
          Update
        </Button>
        <Button type="button" variant="ghost" className="h-9 text-soft" onClick={() => finish.mutate(undefined)}>
          <Check size={14} /> I finished it
        </Button>
      </form>
    </div>
  );
}

// ───────────── Numbers strip ─────────────

function Numbers() {
  const y = useDbQuery(["year-stats", YEAR], () => yearStats(YEAR));
  const goal = useDbQuery(["goal", YEAR], () => getGoal(YEAR));
  const dist = useDbQuery(["distributions", 0], () => distributions(null));
  const [draft, setDraft] = useState("");
  const save = useDbMutation((n: number) => setGoal(YEAR, n, goal.data?.target_pages ?? null), { success: "Goal set" });
  const target = goal.data?.target_books;
  const done = y.data?.books ?? 0;
  const dayOfYear = Math.floor((Date.now() - new Date(YEAR, 0, 1).getTime()) / 864e5) + 1;
  const expected = target ? Math.round((target * dayOfYear) / 365) : 0;
  const figures: { value: string; unit?: string; label: string; note?: string }[] = [
    { value: String(done), unit: target ? `/${target}` : undefined, label: `Books in ${YEAR}`, note: target ? (done >= target ? "goal reached" : done >= expected ? "on schedule" : `${expected - done} behind schedule`) : undefined },
    { value: fmtNum(y.data?.pages ?? 0), label: "Pages read", note: y.data?.missing_pages ? `${y.data.missing_pages} without page counts` : undefined },
    { value: String(dist.data?.streak.current ?? 0), unit: dist.data?.streak.current === 1 ? " day" : " days", label: "Current streak", note: dist.data?.streak.longest ? `longest ${dist.data.streak.longest}` : undefined },
    { value: y.data?.avg_rating ? y.data.avg_rating.toFixed(1) : "—", label: "Average rating", note: y.data?.avg_rating ? `across ${YEAR}` : "nothing rated yet" },
  ];
  return (
    <section className="mb-14">
      <div className="grid grid-cols-2 border-y border-line md:grid-cols-4">
        {figures.map((f, i) => (
          <div key={f.label} className={cn("py-5 md:py-6", i % 2 ? "border-l border-line pl-4 md:px-7" : "pr-4 md:pr-7", i >= 2 && "border-t border-line md:border-t-0", i === 2 && "md:border-l md:pl-7")}>
            <div className="label">{f.label}</div>
            <div className="tabular mt-3 font-serif text-[34px] leading-none text-ink md:text-[46px]">
              {f.value}
              {f.unit && <span className="text-[22px] text-faint">{f.unit}</span>}
            </div>
            <div className="mt-2 h-4 text-[12px] text-muted">{f.note}</div>
          </div>
        ))}
      </div>
      {target ? (
        <div className="h-[3px] bg-line">
          <div className="h-full bg-accent" style={{ width: `${pct(done, target)}%` }} />
        </div>
      ) : (
        <form
          className="mt-4 flex items-center gap-3 text-[13px] text-muted"
          onSubmit={(e) => {
            e.preventDefault();
            if (Number(draft) > 0) save.mutate(Number(draft));
          }}
        >
          Set a goal: read
          <Input type="number" min={1} value={draft} onChange={(e) => setDraft(e.target.value)} className="h-7 w-16" aria-label="Goal" />
          books in {YEAR}
          <Button size="sm" disabled={!draft}>
            Save
          </Button>
        </form>
      )}
    </section>
  );
}

function Activity() {
  const from = new Date();
  from.setDate(from.getDate() - 7 * 30);
  const q = useDbQuery(["activity", from.toISOString().slice(0, 10)], () => activitySince(from.toISOString().slice(0, 10)));
  const total = q.data?.reduce((s, d) => s + d.pages, 0) ?? 0;
  const active = q.data?.filter((d) => d.sessions || d.finished).length ?? 0;
  return (
    <Section title="Reading activity" note={q.data ? `${active} days with reading · ${fmtNum(total)} pages logged in 30 weeks` : undefined} action={{ label: "Diary", to: "/diary" }}>
      <div className="overflow-x-auto">{q.data && <Heatmap days={q.data} weeks={30} />}</div>
    </Section>
  );
}

function Finished() {
  const q = useDbQuery(["home", "finished"], () => recentlyFinished(12));
  return (
    <Section title="Recently finished" action={{ label: "Diary", to: "/diary" }}>
      <Shelf works={q.data} empty={<Empty>Books you finish appear here.</Empty>} />
    </Section>
  );
}

function UpNext() {
  const q = useDbQuery(["home", "upnext"], async () => (await libraryQuery({ status: "want_to_read" }, "date_added", true)).slice(0, 14));
  return (
    <Section title="Up next" note="your want-to-read shelf" action={{ label: "See all", to: "/library?status=want_to_read" }}>
      <Shelf works={q.data} width={128} empty={<Empty>Mark books as Want to read and they'll queue up here.</Empty>} />
    </Section>
  );
}

function Added() {
  const q = useDbQuery(["home", "added"], () => recentlyAdded(12));
  return (
    <Section title="Recently added" action={{ label: "Library", to: "/library" }}>
      <Shelf works={q.data} width={128} empty={<Empty>Nothing added yet.</Empty>} />
    </Section>
  );
}

function Reviews() {
  const q = useDbQuery(["home", "reviews"], () => recentReviews(4));
  return (
    <Section title="Recent reviews">
      {q.data && !q.data.length ? (
        <Empty>Your reviews are private and stay on this computer. Write one from any book's page.</Empty>
      ) : (
        <div className="grid grid-cols-1 gap-x-12 lg:grid-cols-2">
          {q.data?.map((r) => (
            <article key={r.id} className="flex gap-5 border-b border-line py-6">
              <Link to={`/book/${r.work_id}`} className="w-[72px] shrink-0 cover-hover">
                <Cover coverId={r.primary_cover_id} title={r.title_work} />
              </Link>
              <div className="min-w-0">
                <Link to={`/book/${r.work_id}`} className="block truncate font-serif text-[19px] text-ink hover:underline">
                  {r.title_work}
                </Link>
                <div className="mt-1 flex items-center gap-2 text-[12px] text-muted">
                  <Stars value={r.rating_snapshot ?? r.rating} size={11} />
                  <span>{firstAuthor(r.authors)}</span>
                </div>
                {r.title && <div className="mt-2 text-[13.5px] font-medium text-soft">{r.title}</div>}
                <p className={`mt-1.5 line-clamp-3 font-serif text-[15.5px] leading-relaxed ${r.contains_spoilers ? "italic text-faint" : "text-muted"}`}>
                  {r.contains_spoilers ? "Contains spoilers." : r.review_body.replace(/[#*_>`]/g, "")}
                </p>
              </div>
            </article>
          ))}
        </div>
      )}
    </Section>
  );
}

function Authors() {
  const q = useDbQuery(["home", "fav-authors"], () => favouriteAuthors(6));
  return (
    <Section title="Favourite authors" note="by books read, weighted by your ratings">
      {q.data && !q.data.length ? (
        <Empty>Read a few books and your authors will gather here.</Empty>
      ) : (
        <div className="grid grid-cols-3 gap-4 md:grid-cols-6 md:gap-6">
          {q.data?.map((a) => {
            return (
              <Link key={a.id} to={`/author/${a.id}`} className="group text-center">
                <Portrait author={a} className="mx-auto aspect-square w-full max-w-[120px] rounded-full ring-1 ring-line transition-transform duration-150 group-hover:-translate-y-0.5" initialsClass="text-[30px]" />
                <div className="mt-3 truncate font-serif text-[15.5px] text-ink group-hover:underline">{a.name}</div>
                <div className="tabular text-[11.5px] text-faint">
                  {a.n} {a.n === 1 ? "book" : "books"}
                  {a.avg ? ` · ${a.avg}★` : ""}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </Section>
  );
}

function Genres() {
  const q = useDbQuery(["home", "fav-genres"], () => favouriteGenres(14));
  const max = Math.max(1, ...(q.data ?? []).map((g) => g.n));
  return (
    <Section title="Favourite genres" note="subject headings of books you've read">
      {q.data && !q.data.length ? (
        <Empty>Nothing yet.</Empty>
      ) : (
        <p className="max-w-[980px] font-serif leading-[1.7] text-soft">
          {q.data?.map((g, i) => (
            <span key={g.id}>
              <Link
                to={`/subject/${g.id}`}
                className="hover:text-ink hover:underline decoration-line-strong underline-offset-4"
                style={{ fontSize: 16 + (g.n / max) * 16, opacity: 0.55 + (g.n / max) * 0.45 }}
              >
                {g.name}
              </Link>
              {i < q.data!.length - 1 && <span className="mx-2.5 text-faint">·</span>}
            </span>
          ))}
        </p>
      )}
    </Section>
  );
}

function CustomiseDialog({
  open,
  onOpenChange,
  layout,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  layout: { id: DashboardSection; visible: boolean }[];
}) {
  const save = useDbMutation((l: typeof layout) => setSetting("dashboard", l));
  const move = (i: number, d: number) => {
    const next = [...layout];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x);
    save.mutate(next);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Customise Home" description="Choose and order the sections you care about.">
      <ul className="divide-y divide-line">
        {layout.map((s, i) => (
          <li key={s.id} className="flex items-center gap-2 py-2">
            <Checkbox
              checked={s.visible}
              onChange={(v) => save.mutate(layout.map((x) => (x.id === s.id ? { ...x, visible: v } : x)))}
              label={s.id === "reading" ? "Continue reading" : s.id === "goal" ? "By the numbers & goal" : DASHBOARD_LABEL[s.id]}
            />
            <div className="ml-auto flex">
              <button aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className="p-1 text-muted hover:text-ink disabled:opacity-30">
                <ArrowUp size={14} />
              </button>
              <button aria-label="Move down" disabled={i === layout.length - 1} onClick={() => move(i, 1)} className="p-1 text-muted hover:text-ink disabled:opacity-30">
                <ArrowDown size={14} />
              </button>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex justify-end">
        <Button variant="ghost" onClick={() => save.mutate(DEFAULT_DASHBOARD)}>
          Reset
        </Button>
      </div>
    </Dialog>
  );
}
