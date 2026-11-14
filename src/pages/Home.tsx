import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, Heart, MessageSquareText, Settings2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Cover, CoverRow, Portrait, Stars } from "../components/book";
import { Avatar } from "../components/social";
import { Button, Checkbox, cn, Dialog, Empty, Input, Section } from "../components/ui";
import { firstAuthor, fmtDate, fmtNum, pct } from "../lib/format";
import { useDbMutation, useDbQuery } from "../lib/hooks";
import { catalogueCounts, discoveryShelf } from "../lib/repo/catalogue";
import { currentlyReading, libraryQuery, recentlyAdded, recentlyFinished, recentReviews, setStatus, updateProgress, type LibraryRow } from "../lib/repo/library";
import { lists } from "../lib/repo/lists";
import { DASHBOARD_LABEL, DEFAULT_DASHBOARD, getGoal, getSetting, setGoal, setSetting, withAllSections, type DashboardSection } from "../lib/repo/settings";
import { distributions, favouriteAuthors, favouriteGenres, generalStats, yearStats } from "../lib/repo/stats";
import { getAccount, social, workIdForKey, type FeedEvent } from "../lib/social";

const YEAR = new Date().getFullYear();

export default function Home() {
  const layout = useDbQuery(["setting", "dashboard"], async () => withAllSections(await getSetting("dashboard", DEFAULT_DASHBOARD)));
  const reading = useDbQuery(["home", "reading"], currentlyReading);
  const finished = useDbQuery(["home", "finished"], () => recentlyFinished(12));
  const account = useQuery({ queryKey: ["account"], queryFn: getAccount });
  const [customise, setCustomise] = useState(false);
  const empty = reading.data && finished.data && !reading.data.length && !finished.data.length;
  const visible = new Set((layout.data ?? DEFAULT_DASHBOARD).filter((s) => s.visible).map((s) => s.id));
  const name = account.data?.user.display_name?.split(" ")[0];

  if (empty) return <Welcome />;

  return (
    <div className="fade-in grid grid-cols-1 gap-x-12 lg:grid-cols-[minmax(0,1fr)_280px]">
      <div className="min-w-0">
        <p className="mb-8 text-[15px] text-muted">
          Welcome back{name ? <>, <span className="text-ink">{name}</span></> : null}. Here's your reading.
          <button onClick={() => setCustomise(true)} className="ml-3 inline-flex translate-y-0.5 text-faint hover:text-muted" aria-label="Customise Home">
            <Settings2 size={14} />
          </button>
        </p>
        {visible.has("reading") && <ReadingNow rows={reading.data} />}
        {visible.has("finished") && (
          <Section title="Recently finished" action={{ label: "Diary", to: "/diary" }}>
            <CoverRow oneRow works={finished.data} empty={<Empty>Books you finish appear here.</Empty>} />
          </Section>
        )}
        {account.data && <FriendsRow />}
        {visible.has("reviews") && <ReviewLog />}
        {visible.has("upnext") && <UpNext />}
        {visible.has("added") && <Added />}
      </div>
      <aside className="space-y-9 border-line lg:border-l lg:pl-10">
        <ProfileCard />
        {visible.has("goal") && <Goal />}
        <RatingsHistogram />
        <DiaryMini />
        {visible.has("authors") && <AuthorsMini />}
        {visible.has("genres") && <GenresMini />}
      </aside>
      <CustomiseDialog open={customise} onOpenChange={setCustomise} layout={layout.data ?? DEFAULT_DASHBOARD} />
    </div>
  );
}

// ───────────── empty library ─────────────

function Welcome() {
  const counts = useDbQuery(["catalogue-counts"], catalogueCounts);
  const classics = useDbQuery(["discovery", "popular-classics", 24], () => discoveryShelf("popular-classics", 24));
  const mystery = useDbQuery(["discovery", "essential-mystery", 12], () => discoveryShelf("essential-mystery", 12));
  return (
    <div className="fade-in">
      <div className="mb-10 max-w-[640px]">
        <h1 className="text-[30px] font-semibold leading-tight tracking-[-0.02em] md:text-[38px]">Track the books you read. Save the ones you want to.</h1>
        <p className="mt-3 text-[15px] text-muted">
          {counts.data ? fmtNum(counts.data.works) : "15,500"} books are already here and work offline. Hover a cover to mark it read, favourite it or
          save it for later.
        </p>
        <Button variant="primary" className="mt-5 h-9" onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }))}>
          Find a book
        </Button>
      </div>
      <Section title="Popular classics" action={{ label: "More", to: "/search?shelf=popular-classics" }}>
        <CoverRow works={classics.data} />
      </Section>
      <Section title="Essential mystery" action={{ label: "More", to: "/search?shelf=essential-mystery" }}>
        <CoverRow oneRow works={mystery.data} />
      </Section>
    </div>
  );
}

// ───────────── main column ─────────────

function ReadingNow({ rows }: { rows: LibraryRow[] | undefined }) {
  if (!rows?.length) return null;
  return (
    <Section title="Reading now" note={rows.length > 1 ? String(rows.length) : undefined}>
      <div className="grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2">
        {rows.map((b) => (
          <ReadingCard key={b.id} book={b} />
        ))}
      </div>
    </Section>
  );
}

function ReadingCard({ book }: { book: LibraryRow }) {
  const [page, setPage] = useState("");
  const progress = useDbMutation((p: number) => updateProgress(book.personal_book_id!, p), {
    success: (r) => (r.finished ? "Last page. Mark it finished when you're ready." : "Progress saved"),
  });
  const finish = useDbMutation(() => setStatus(book.personal_book_id!, "read"), { success: `Finished “${book.title}”` });
  const p = pct(book.current_page, book.total_pages);
  return (
    <div className="flex gap-4">
      <Link to={`/book/${book.id}`} className="poster group w-[76px] shrink-0">
        <Cover coverId={book.primary_cover_id} title={book.title} author={firstAuthor(book.authors)} />
      </Link>
      <div className="min-w-0 flex-1">
        <Link to={`/book/${book.id}`} className="line-clamp-2 text-[15px] font-semibold leading-snug text-ink hover:text-accent-strong">
          {book.title}
        </Link>
        <div className="text-[12.5px] text-muted">{firstAuthor(book.authors)}</div>
        <div className="mt-3 h-1 overflow-hidden rounded-full bg-elev-2">
          <div className="h-full rounded-full bg-accent" style={{ width: `${p}%` }} />
        </div>
        <div className="tabular mt-1.5 text-[11.5px] text-faint">
          {book.total_pages ? `p. ${book.current_page} of ${book.total_pages} · ${p}%` : `p. ${book.current_page}`}
        </div>
        <form
          className="mt-2 flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (page !== "" && Number(page) >= 0) progress.mutate(Number(page));
            setPage("");
          }}
        >
          <Input type="number" min={0} value={page} onChange={(e) => setPage(e.target.value)} placeholder="Page" className="h-7 w-20 text-[12px]" aria-label="Current page" />
          <Button size="sm" variant="ghost" disabled={!page}>
            Update
          </Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => finish.mutate(undefined)} className="ml-auto">
            <Check size={13} /> Done
          </Button>
        </form>
      </div>
    </div>
  );
}

/** Friends' latest books as a cover wall with their avatar and rating. */
function FriendsRow() {
  const nav = useNavigate();
  const q = useQuery({
    queryKey: ["social", "feed"],
    queryFn: () => social.feed(),
    retry: false,
    select: (d) => d.events.filter((e) => e.book_key && ["finished", "rated", "reviewed", "started"].includes(e.kind)).slice(0, 8),
  });
  if (q.error || !q.data?.length) return null;
  const open = async (e: FeedEvent) => {
    const id = await workIdForKey(e.book_key!);
    if (id) nav(`/book/${id}`);
  };
  return (
    <Section title="New from friends" action={{ label: "Activity", to: "/friends" }}>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-x-3 gap-y-4 md:grid-cols-[repeat(auto-fill,minmax(108px,1fr))] md:gap-x-3.5">
        {q.data.map((e) => (
          <button key={e.id} onClick={() => open(e)} className="poster group text-left" title={`${e.user.display_name} · ${e.title}`}>
            <div className="relative">
              <Cover coverId={e.cover_id} title={e.title ?? ""} author={e.author} />
              <span className="absolute -bottom-2 left-1.5">
                <Avatar name={e.user.display_name} username={e.user.username} size={22} className="ring-2 ring-bg" />
              </span>
            </div>
            <div className="mt-3 flex h-3.5 items-center gap-1 text-[10.5px] text-faint">
              {e.rating != null ? <Stars value={e.rating} size={10} /> : <span>{e.kind === "started" ? "Reading" : e.kind}</span>}
              {e.kind === "reviewed" && <MessageSquareText size={10} />}
            </div>
          </button>
        ))}
      </div>
    </Section>
  );
}

function ReviewLog() {
  const q = useDbQuery(["home", "reviews"], () => recentReviews(4));
  if (!q.data?.length) return null;
  return (
    <Section title="Your recent reviews">
      <ul>
        {q.data.map((r) => (
          <li key={r.id} className="flex gap-4 border-b border-line py-4 last:border-0">
            <Link to={`/book/${r.work_id}`} className="poster group w-14 shrink-0">
              <Cover coverId={r.primary_cover_id} title={r.title_work} size="S" />
            </Link>
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <Link to={`/book/${r.work_id}`} className="text-[15px] font-semibold text-ink hover:text-accent-strong">
                  {r.title_work}
                </Link>
                <span className="text-[12.5px] text-faint">{firstAuthor(r.authors)}</span>
              </div>
              <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-faint">
                <Stars value={r.rating_snapshot ?? r.rating} size={11} />
                <span>{fmtDate(r.review_date)}</span>
              </div>
              <p className={cn("mt-1.5 line-clamp-3 font-serif text-[15px] leading-relaxed", r.contains_spoilers ? "italic text-faint" : "text-soft")}>
                {r.contains_spoilers ? "This review may contain spoilers." : r.review_body.replace(/[#*_>`]/g, "")}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function UpNext() {
  const q = useDbQuery(["home", "upnext"], async () => (await libraryQuery({ status: "want_to_read" }, "date_added", true)).slice(0, 16));
  if (q.data && !q.data.length) return null;
  return (
    <Section title="Up next" action={{ label: "Want to read", to: "/library?status=want_to_read" }}>
      <CoverRow oneRow works={q.data} />
    </Section>
  );
}

function Added() {
  const q = useDbQuery(["home", "added"], () => recentlyAdded(16));
  if (q.data && !q.data.length) return null;
  return (
    <Section title="Recently added" action={{ label: "Library", to: "/library" }}>
      <CoverRow oneRow works={q.data} />
    </Section>
  );
}

// ───────────── sidebar ─────────────

function SideTitle({ children, to }: { children: string; to?: string }) {
  return (
    <div className="mb-3 flex items-baseline justify-between border-b border-line pb-1.5">
      <h3 className="label">{children}</h3>
      {to && (
        <Link to={to} className="text-[11px] text-faint hover:text-muted">
          All
        </Link>
      )}
    </div>
  );
}

function ProfileCard() {
  const account = useQuery({ queryKey: ["account"], queryFn: getAccount });
  const g = useDbQuery(["general-stats"], generalStats);
  const y = useDbQuery(["year-stats", YEAR], () => yearStats(YEAR));
  const l = useDbQuery(["lists"], lists);
  const user = account.data?.user;
  const stat = (n: number | undefined, label: string, to: string) => (
    <Link to={to} className="group text-center">
      <div className="tabular text-[19px] font-semibold leading-none text-ink group-hover:text-accent-strong">{n ?? "–"}</div>
      <div className="mt-1 text-[10.5px] text-faint">{label}</div>
    </Link>
  );
  return (
    <div>
      <div className="flex items-center gap-3">
        {user ? (
          <Avatar name={user.display_name} username={user.username} size={44} />
        ) : (
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-elev-2 text-faint">
            <svg width="13" height="18" viewBox="0 0 16 22" aria-hidden>
              <path d="M1 1h14v20l-7-5.2L1 21z" fill="currentColor" />
            </svg>
          </span>
        )}
        <div className="min-w-0">
          <div className="truncate text-[15px] font-semibold text-ink">{user?.display_name ?? "Your library"}</div>
          <div className="truncate text-[12px] text-faint">
            {user ? (
              `@${user.username}`
            ) : (
              <Link to="/settings#account" className="hover:text-muted">
                Create an account to add friends
              </Link>
            )}
          </div>
        </div>
      </div>
      <div className="mt-5 grid grid-cols-4 gap-1">
        {stat(g.data?.books_read, "books", "/library?status=read")}
        {stat(y.data?.books, String(YEAR), "/stats")}
        {stat(g.data?.reviews, "reviews", "/diary")}
        {stat(l.data?.length, "lists", "/lists")}
      </div>
    </div>
  );
}

function Goal() {
  const goal = useDbQuery(["goal", YEAR], () => getGoal(YEAR));
  const y = useDbQuery(["year-stats", YEAR], () => yearStats(YEAR));
  const [draft, setDraft] = useState("");
  const save = useDbMutation((n: number) => setGoal(YEAR, n, goal.data?.target_pages ?? null), { success: "Goal set" });
  const target = goal.data?.target_books;
  const done = y.data?.books ?? 0;
  return (
    <div>
      <SideTitle>{`${YEAR} goal`}</SideTitle>
      {target ? (
        <>
          <div className="flex items-baseline justify-between text-[13px]">
            <span className="text-soft">
              <span className="tabular font-semibold text-ink">{done}</span> of {target} books
            </span>
            <span className="tabular text-[11.5px] text-faint">{pct(done, target)}%</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-elev-2">
            <div className="h-full rounded-full bg-accent" style={{ width: `${pct(done, target)}%` }} />
          </div>
        </>
      ) : (
        <form
          className="flex items-center gap-2 text-[12.5px] text-muted"
          onSubmit={(e) => {
            e.preventDefault();
            if (Number(draft) > 0) save.mutate(Number(draft));
          }}
        >
          Read <Input type="number" min={1} value={draft} onChange={(e) => setDraft(e.target.value)} className="h-7 w-14" aria-label="Books goal" /> books
          <Button size="sm" disabled={!draft}>
            Set
          </Button>
        </form>
      )}
    </div>
  );
}

/** Your half-star ratings as a small bar histogram. */
function RatingsHistogram() {
  const d = useDbQuery(["distributions", 0], () => distributions(null));
  const g = useDbQuery(["general-stats"], generalStats);
  const counts = Array.from({ length: 10 }, (_, i) => d.data?.ratings.find((r) => r.rating === (i + 1) / 2)?.n ?? 0);
  const max = Math.max(1, ...counts);
  if (!g.data?.rated) return null;
  return (
    <div>
      <SideTitle>Ratings</SideTitle>
      <div className="flex items-end gap-2">
        <span className="pb-0.5 text-[10px] text-gold">★</span>
        <div className="flex h-12 flex-1 items-end gap-[3px]">
          {counts.map((n, i) => (
            <div
              key={i}
              title={`${n} × ${((i + 1) / 2).toFixed(1)}★`}
              className="flex-1 rounded-t-[2px] bg-line-strong transition-colors hover:bg-accent"
              style={{ height: `${Math.max(4, (n / max) * 100)}%` }}
            />
          ))}
        </div>
        <span className="pb-0.5 text-[10px] text-gold">★★★★★</span>
      </div>
      <div className="tabular mt-1.5 text-[11.5px] text-faint">
        {g.data.rated} rated · average {g.data.avg_rating?.toFixed(2)}
      </div>
    </div>
  );
}

function DiaryMini() {
  const q = useDbQuery(["home", "finished"], () => recentlyFinished(12));
  const rows = q.data?.slice(0, 6) ?? [];
  if (!rows.length) return null;
  const short = (d: string | null) => {
    if (!d || d.length < 10) return d?.slice(0, 4) ?? "—";
    return fmtDate(d, "day", { short: true }).replace(/ \d{4}$/, "");
  };
  return (
    <div>
      <SideTitle to="/diary">Diary</SideTitle>
      <ul className="space-y-1.5">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center gap-2 text-[12.5px]">
            <span className="tabular w-12 shrink-0 text-[11px] text-faint">{short(r.finish_date)}</span>
            <Link to={`/book/${r.id}`} className="min-w-0 flex-1 truncate text-soft hover:text-ink">
              {r.title}
            </Link>
            {r.is_favourite ? <Heart size={10} className="shrink-0 fill-danger text-danger" /> : null}
            <Stars value={r.rating} size={9} className="shrink-0" />
          </li>
        ))}
      </ul>
    </div>
  );
}

function AuthorsMini() {
  const q = useDbQuery(["home", "fav-authors"], () => favouriteAuthors(5));
  if (!q.data?.length) return null;
  return (
    <div>
      <SideTitle>Favourite authors</SideTitle>
      <ul className="space-y-2.5">
        {q.data.map((a) => (
          <li key={a.id}>
            <Link to={`/author/${a.id}`} className="group flex items-center gap-2.5">
              <Portrait author={a} className="h-8 w-8 shrink-0 rounded-full" initialsClass="text-[11px]" />
              <span className="min-w-0 flex-1 truncate text-[13px] text-soft group-hover:text-ink">{a.name}</span>
              <span className="tabular text-[11px] text-faint">{a.n}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function GenresMini() {
  const q = useDbQuery(["home", "fav-genres"], () => favouriteGenres(12));
  if (!q.data?.length) return null;
  return (
    <div>
      <SideTitle>Genres you read</SideTitle>
      <div className="flex flex-wrap gap-1.5">
        {q.data.map((g) => (
          <Link key={g.id} to={`/subject/${g.id}`} className="rounded-full bg-elev-2 px-2.5 py-1 text-[11.5px] text-muted hover:bg-hover hover:text-ink">
            {g.name}
          </Link>
        ))}
      </div>
    </div>
  );
}

function CustomiseDialog({ open, onOpenChange, layout }: { open: boolean; onOpenChange: (o: boolean) => void; layout: { id: DashboardSection; visible: boolean }[] }) {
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
            <Checkbox checked={s.visible} onChange={(v) => save.mutate(layout.map((x) => (x.id === s.id ? { ...x, visible: v } : x)))} label={DASHBOARD_LABEL[s.id]} />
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
