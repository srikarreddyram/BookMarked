import { BookCheck, BookmarkPlus, ChevronDown, ExternalLink, Heart, Layers, Pencil, Trash2, Users } from "lucide-react";
import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import { Link, useParams } from "react-router-dom";
import remarkGfm from "remark-gfm";
import { AddToListButton, BookMenuButton, Cover, ShelvesButton, Shelf, StarInput, Stars } from "../components/book";
import { Backdrop } from "../components/backdrop";
import { Avatar } from "../components/social";
import { useQuery } from "@tanstack/react-query";
import { bookKeyForWork, getAccount, social } from "../lib/social";
import {
  Button, Checkbox, cn, Confirm, Dialog, Empty, Field, Input, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Progress, Section,
  Select, Tabs, Textarea,
} from "../components/ui";
import { fmtDate, fmtNum, fmtRelative, langName, pct, SOURCE_LABEL } from "../lib/format";
import { useDbMutation, useDbQuery } from "../lib/hooks";
import { openExternal } from "../lib/platform";
import { authorWorks, getWork, similarWorks } from "../lib/repo/catalogue";
import {
  addNote, addToLibrary, deleteNote, deleteRead, deleteReview, deleteSession, getPersonalBook, logRead, notesFor, rateWork, readsFor,
  removeFromLibrary, reviewsFor, saveReview, sessionsFor, setFavourite, setStatus, today, updatePersonalMeta, updateProgress, updateRead,
} from "../lib/repo/library";
import { cardsByIds } from "../lib/repo/catalogue";
import { STATUS_LABEL, type DatePrecision, type ExternalRating, type PersonalBook, type Read, type ReadingStatus, type Review, type WorkDetail } from "../lib/types";

export default function Book() {
  const id = Number(useParams().id);
  const work = useDbQuery(["work", id], () => getWork(id));
  const pb = useDbQuery(["personal", id], () => getPersonalBook(id));
  const [tab, setTab] = useState<"reading" | "editions" | "details">("reading");
  useEffect(() => setTab("reading"), [id]);

  if (work.isLoading) return <div className="py-20 text-[13px] text-faint">Loading…</div>;
  if (!work.data) return <Empty>This book isn't in the catalogue.</Empty>;
  const w = work.data;
  const p = pb.data;

  return (
    <article className="fade-in">
      <Backdrop coverId={w.primary_cover_id} height={440} />
      <div className="grid grid-cols-1 gap-8 pt-4 md:grid-cols-[200px_minmax(0,1fr)] md:gap-10 md:pt-24 lg:grid-cols-[200px_minmax(0,1fr)_236px]">
        <aside>
          <div className="mx-auto max-w-[180px] md:sticky md:top-24 md:max-w-none">
            <div className="poster">
              <Cover coverId={w.primary_cover_id} title={w.title} author={w.authors[0]?.name} size="L" />
            </div>
            <div className="mt-3 flex justify-center gap-4 text-[11.5px] text-faint md:justify-start">
              {w.popularity > 0 && (
                <span title="Open Library readers who shelved this" className="flex items-center gap-1">
                  <Users size={12} /> {compact(w.popularity)}
                </span>
              )}
              {w.edition_count > 0 && (
                <span title="Known editions" className="flex items-center gap-1">
                  <Layers size={12} /> {compact(w.edition_count)}
                </span>
              )}
            </div>
          </div>
        </aside>

        <div className="min-w-0">
          <header className="pb-5">
            {w.series.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-x-4 text-[12.5px] text-muted">
                {w.series.map((s) => (
                  <Link key={s.id} to={`/series/${s.id}`} className="hover:text-ink">
                    {s.name}
                    {s.reading_order != null ? ` #${formatOrder(s.reading_order)}` : ""}
                  </Link>
                ))}
              </div>
            )}
            <h1 className="selectable font-serif text-[32px] font-semibold leading-[1.05] tracking-[-0.015em] md:text-[44px]">
              {w.title}
              {w.first_publish_year && (
                <Link to={`/search?shelf=decade-${Math.floor(w.first_publish_year / 10) * 10}`} className="ml-3 font-sans text-[18px] font-normal tracking-normal text-muted hover:text-ink md:text-[20px]">
                  {w.first_publish_year}
                </Link>
              )}
            </h1>
            {w.subtitle && <div className="selectable mt-1 font-serif text-[18px] italic text-muted">{w.subtitle}</div>}
            <div className="mt-2 text-[15px] text-muted">
              {w.authors.length ? (
                <>
                  by{" "}
                  {w.authors.map((a, i) => (
                    <span key={a.id}>
                      <Link to={`/author/${a.id}`} className="font-medium text-soft hover:text-accent-strong">
                        {a.name}
                      </Link>
                      {a.role !== "author" && <span className="text-[12px] text-faint"> ({a.role})</span>}
                      {i < w.authors.length - 1 && ", "}
                    </span>
                  ))}
                </>
              ) : (
                "Unknown author"
              )}
            </div>
          </header>

          {w.description ? <Description text={w.description} /> : <p className="font-serif text-[16px] italic text-faint">No description in the catalogue.</p>}

          {w.awards.length > 0 && (
            <div className="mt-5 flex flex-wrap gap-1.5">
              {w.awards.slice(0, 6).map((a, i) => (
                <span key={i} className="rounded-full border border-gold/40 px-2.5 py-0.5 text-[11.5px] text-gold">
                  {a.name}
                  {a.year ? ` ${a.year}` : ""}
                </span>
              ))}
            </div>
          )}

          {w.subjects.length > 0 && (
            <div className="mt-5 flex flex-wrap gap-1.5">
              {w.subjects
                .filter((s) => s.kind === "subject")
                .slice(0, 12)
                .map((s) => (
                  <Link key={s.id} to={`/subject/${s.id}`} className="rounded-full bg-elev-2 px-2.5 py-1 text-[11.5px] text-muted hover:bg-hover hover:text-ink">
                    {s.name}
                  </Link>
                ))}
            </div>
          )}

          <div className="lg:hidden">
            <div className="mt-8 grid gap-4 sm:grid-cols-2">
              <ActionPanel work={w} pb={p} onReview={() => setTab("reading")} />
              <RatingsBox ratings={w.ratings} personal={p?.rating ?? null} />
            </div>
          </div>

          <FriendsOnBook workId={w.id} />

          <Tabs
            className="mt-10"
            value={tab}
            onChange={setTab}
            items={[
              { value: "reading", label: "Your reading" },
              { value: "editions", label: "Editions", count: w.editions.length },
              { value: "details", label: "Details" },
            ]}
          />
          <div className="pt-6">
            {tab === "reading" && <YourReading work={w} pb={p} />}
            {tab === "editions" && <Editions work={w} pb={p} />}
            {tab === "details" && <Details work={w} />}
          </div>
        </div>

        <aside className="hidden lg:block">
          <div className="sticky top-24 space-y-4">
            <ActionPanel work={w} pb={p} onReview={() => setTab("reading")} />
            <RatingsBox ratings={w.ratings} personal={p?.rating ?? null} />
          </div>
        </aside>
      </div>
      <Related work={w} />
    </article>
  );
}

const compact = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

function Related({ work }: { work: WorkDetail }) {
  const author = work.authors[0];
  const more = useDbQuery(["author-works", author?.id], () => authorWorks(author!.id), !!author);
  const similar = useDbQuery(["similar", work.id], () => similarWorks(work.id));
  const others = (more.data ?? []).filter((x) => x.id !== work.id).sort((a, b) => b.popularity - a.popularity).slice(0, 14);
  return (
    <div className="mt-16">
      {others.length > 0 && (
        <Section title={`More by ${author!.name}`} action={{ label: "Author", to: `/author/${author!.id}` }}>
          <Shelf works={others} width={132} />
        </Section>
      )}
      {!!similar.data?.length && (
        <Section title="Readers of this also shelved" note="shared subject headings, weighted by readership">
          <Shelf works={similar.data} width={132} />
        </Section>
      )}
    </div>
  );
}

const formatOrder = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

function Description({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 700;
  return (
    <div className="mt-6 max-w-[680px]">
      <div className={cn("prose-literary selectable", long && !open && "line-clamp-[8]")}>
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ({ children }) => <span>{children}</span> }}>
          {text}
        </ReactMarkdown>
      </div>
      {long && (
        <button onClick={() => setOpen(!open)} className="mt-1 text-[12.5px] text-muted hover:text-ink">
          {open ? "Less" : "More"}
        </button>
      )}
    </div>
  );
}

/** One line per source, never combined (PRD FR-3.2, §5.3). */
function RatingsBox({ ratings, personal }: { ratings: ExternalRating[]; personal: number | null }) {
  const rows = ["openlibrary", "google_books"].map((src) => ({ src, r: ratings.find((x) => x.source === src) }));
  return (
    <section className="rounded-md bg-elev-2/85 p-4 backdrop-blur">
      <h3 className="label mb-3">Ratings</h3>
      <dl className="space-y-3">
        {rows.map(({ src, r }) => {
          const has = r && r.average_rating != null && (r.ratings_count ?? 0) > 0;
          return (
            <div key={src} className="flex items-baseline justify-between gap-2" title={r ? `Updated ${r.updated_at.slice(0, 10)}` : undefined}>
              <dt className="text-[12.5px] text-muted">{SOURCE_LABEL[src]}</dt>
              {has ? (
                <dd className="text-right">
                  <span className="tabular text-[18px] font-semibold text-ink">{r!.average_rating!.toFixed(1)}</span>
                  <span className="tabular ml-1.5 text-[11px] text-faint">{fmtNum(r!.ratings_count)}</span>
                </dd>
              ) : (
                <dd className="text-[12px] text-faint">—</dd>
              )}
            </div>
          );
        })}
        <div className="flex items-baseline justify-between gap-2 border-t border-line pt-3">
          <dt className="text-[12.5px] text-accent-strong">You</dt>
          <dd>{personal != null ? <Stars value={personal} size={13} /> : <span className="text-[12px] text-faint">Not rated</span>}</dd>
        </div>
      </dl>
    </section>
  );
}

const STATUS_ORDER: ReadingStatus[] = ["want_to_read", "reading", "read", "dnf"];

/** The action box: read / favourite / want toggles, rating, status, review, lists. */
function ActionPanel({ work, pb, onReview }: { work: WorkDetail; pb: PersonalBook | undefined; onReview: () => void }) {
  const status = useDbMutation(async (s: ReadingStatus) => {
    if (pb) await setStatus(pb.id, s);
    else await addToLibrary(work.id, s);
  }, { success: (_, s) => STATUS_LABEL[s] });
  const toggleRead = useDbMutation(async () => {
    if (!pb) await addToLibrary(work.id, "read", { precision: "unknown" });
    else await setStatus(pb.id, pb.reading_status === "read" ? "want_to_read" : "read");
  });
  const toggleWant = useDbMutation(async () => {
    if (!pb) await addToLibrary(work.id, "want_to_read");
    else if (pb.reading_status !== "want_to_read") await setStatus(pb.id, "want_to_read");
  });
  const rate = useDbMutation((v: number | null) => rateWork(work.id, v));
  const fav = useDbMutation(async () => {
    const id = pb?.id ?? (await addToLibrary(work.id, "read", { precision: "unknown" }));
    await setFavourite(id, !pb?.is_favourite);
  });
  const [confirm, setConfirm] = useState(false);
  const remove = useDbMutation(() => removeFromLibrary(pb!.id), { success: "Removed from library" });
  const card = useDbQuery(["card", work.id, pb?.updated_at, pb?.rating], async () => (await cardsByIds([work.id]))[0]);
  const isRead = pb?.reading_status === "read";
  const toggle = (on: boolean, color: string) => cn("flex flex-col items-center gap-1.5 py-3 text-[11.5px] transition-colors", on ? color : "text-muted hover:text-ink");

  return (
    <section className="overflow-hidden rounded-md bg-elev-2/85 backdrop-blur">
      <div className="grid grid-cols-3 border-b border-line">
        <button className={toggle(isRead, "text-accent-strong")} onClick={() => toggleRead.mutate(undefined)} aria-pressed={isRead}>
          <BookCheck size={24} strokeWidth={1.6} />
          {isRead ? "Read" : "Mark read"}
        </button>
        <button className={toggle(!!pb?.is_favourite, "text-danger")} onClick={() => fav.mutate(undefined)} aria-pressed={!!pb?.is_favourite}>
          <Heart size={23} strokeWidth={1.6} className={pb?.is_favourite ? "fill-current" : ""} />
          Favourite
        </button>
        <button className={toggle(pb?.reading_status === "want_to_read", "text-sky-300")} onClick={() => toggleWant.mutate(undefined)} aria-pressed={pb?.reading_status === "want_to_read"}>
          <BookmarkPlus size={23} strokeWidth={1.6} />
          Want to read
        </button>
      </div>
      <div className="flex flex-col items-center border-b border-line py-3">
        <span className="mb-1 text-[11.5px] text-faint">{pb?.rating != null ? "Rated" : "Rate"}</span>
        <StarInput value={pb?.rating ?? null} onChange={(v) => rate.mutate(v)} size={24} />
      </div>
      {pb?.reading_status === "reading" && (
        <div className="border-b border-line px-4 py-3">
          <Progress value={pct(pb.current_page, pb.total_pages)} />
          <div className="tabular mt-1.5 text-[11.5px] text-muted">
            {pb.total_pages ? `p. ${pb.current_page} of ${pb.total_pages} · ${pct(pb.current_page, pb.total_pages)}%` : `p. ${pb.current_page}`}
          </div>
        </div>
      )}
      <div className="divide-y divide-line text-[13px]">
        <Menu>
          <MenuTrigger asChild>
            <button className="flex w-full items-center justify-between px-4 py-2.5 text-soft hover:bg-hover hover:text-ink">
              {pb ? STATUS_LABEL[pb.reading_status] : "Add to library…"}
              <ChevronDown size={14} className="text-faint" />
            </button>
          </MenuTrigger>
          <MenuContent align="start">
            {STATUS_ORDER.map((s) => (
              <MenuItem key={s} onSelect={() => status.mutate(s)}>
                <span className="w-3.5">{pb?.reading_status === s ? "•" : ""}</span>
                {STATUS_LABEL[s]}
              </MenuItem>
            ))}
            {pb && (
              <>
                <MenuSeparator />
                <MenuItem danger onSelect={() => setConfirm(true)}>
                  <span className="w-3.5" />
                  Remove from library…
                </MenuItem>
              </>
            )}
          </MenuContent>
        </Menu>
        <button
          className="block w-full px-4 py-2.5 text-left text-soft hover:bg-hover hover:text-ink"
          onClick={async () => {
            if (!pb) await addToLibrary(work.id, "read", { precision: "unknown" });
            onReview();
            setTimeout(() => window.dispatchEvent(new Event("bookmarked:write-review")), 80);
          }}
        >
          Review or log…
        </button>
        <div className="flex items-center px-2 py-1">
          <AddToListButton workId={work.id} />
          {pb && <ShelvesButton personalBookId={pb.id} />}
          {card.data && <BookMenuButton work={card.data} className="ml-auto" />}
        </div>
      </div>
      <Confirm
        open={confirm}
        onOpenChange={setConfirm}
        title="Remove from library?"
        body={<>Your status, rating, reviews, notes and reading history for this book will be deleted. The book stays in the catalogue.</>}
        confirmLabel="Remove"
        onConfirm={() => remove.mutate(undefined)}
      />
    </section>
  );
}

// ───────────────────────── Your reading tab ─────────────────────────

function YourReading({ work, pb }: { work: WorkDetail; pb: PersonalBook | undefined }) {
  const add = useDbMutation(() => addToLibrary(work.id, "want_to_read"));
  if (!pb) {
    return (
      <Empty action={<Button variant="primary" onClick={() => add.mutate(undefined)}>Add to Want to read</Button>}>
        Not in your library yet. Add it to track reading, write a review or keep notes.
      </Empty>
    );
  }
  return (
    <div className="max-w-[720px]">
      {(pb.reading_status === "reading" || pb.reading_status === "want_to_read") && <ProgressForm pb={pb} />}
      <ReviewsBlock pb={pb} />
      <ReadsBlock pb={pb} />
      <SessionsBlock pb={pb} />
      <NotesBlock pb={pb} />
    </div>
  );
}

function ProgressForm({ pb }: { pb: PersonalBook }) {
  const [page, setPage] = useState(String(pb.current_page || ""));
  const [minutes, setMinutes] = useState("");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(today());
  useEffect(() => setPage(String(pb.current_page || "")), [pb.current_page]);
  const save = useDbMutation(
    () => updateProgress(pb.id, Number(page), { minutes: minutes ? Number(minutes) : null, notes: note || null, date }),
    { success: (r) => (r.finished ? "Last page reached" : "Session logged") },
  );
  const finish = useDbMutation(() => setStatus(pb.id, "read"), { success: "Marked as read" });
  return (
    <Section title="Log a reading session">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
          setMinutes("");
          setNote("");
        }}
      >
        <Field label="Now on page">
          <Input type="number" min={0} max={pb.total_pages ?? undefined} value={page} onChange={(e) => setPage(e.target.value)} className="w-28" />
        </Field>
        <Field label="Minutes">
          <Input type="number" min={0} value={minutes} onChange={(e) => setMinutes(e.target.value)} className="w-24" placeholder="—" />
        </Field>
        <Field label="Date">
          <Input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} className="w-40" />
        </Field>
        <div className="min-w-[200px] flex-1">
          <Field label="Note">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
          </Field>
        </div>
        <Button variant="primary" disabled={page === ""}>
          Save
        </Button>
        {pb.total_pages && Number(page) >= pb.total_pages && (
          <Button type="button" variant="outline" onClick={() => finish.mutate(undefined)}>
            Mark as read
          </Button>
        )}
      </form>
      <PageCount pb={pb} />
    </Section>
  );
}

function PageCount({ pb }: { pb: PersonalBook }) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(String(pb.total_pages ?? ""));
  const save = useDbMutation(() => updatePersonalMeta(pb.id, { total_pages: v ? Number(v) : null }));
  if (!edit)
    return (
      <button onClick={() => setEdit(true)} className="mt-3 text-[12px] text-faint hover:text-muted">
        {pb.total_pages ? `${pb.total_pages} pages in your copy` : "Page count unknown"} · change
      </button>
    );
  return (
    <form
      className="mt-3 flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
        setEdit(false);
      }}
    >
      <Input type="number" min={1} value={v} onChange={(e) => setV(e.target.value)} className="h-7 w-24" autoFocus />
      <Button size="sm">Save</Button>
    </form>
  );
}

function ReviewsBlock({ pb }: { pb: PersonalBook }) {
  const reviews = useDbQuery(["reviews", pb.id], () => reviewsFor(pb.id));
  const [editing, setEditing] = useState<Review | "new" | null>(null);
  const [del, setDel] = useState<Review | null>(null);
  useEffect(() => {
    const open = () => setEditing("new");
    window.addEventListener("bookmarked:write-review", open);
    return () => window.removeEventListener("bookmarked:write-review", open);
  }, []);
  const remove = useDbMutation((id: number) => deleteReview(id), { success: "Review deleted" });
  return (
    <Section title="Review" action={<Button size="sm" variant="ghost" onClick={() => setEditing("new")}><Pencil size={13} /> Write a review</Button>}>
      {reviews.data && !reviews.data.length && <Empty>No review yet. Reviews are private and stay on this computer.</Empty>}
      {reviews.data?.map((r) => <ReviewView key={r.id} r={r} onEdit={() => setEditing(r)} onDelete={() => setDel(r)} />)}
      <ReviewEditor pb={pb} review={editing} onClose={() => setEditing(null)} />
      <Confirm
        open={!!del}
        onOpenChange={(o) => !o && setDel(null)}
        title="Delete this review?"
        body="This can't be undone."
        confirmLabel="Delete"
        onConfirm={() => del && remove.mutate(del.id)}
      />
    </Section>
  );
}

function ReviewView({ r, onEdit, onDelete }: { r: Review; onEdit: () => void; onDelete: () => void }) {
  const [reveal, setReveal] = useState(false);
  return (
    <article className="group mb-6 border-b border-line pb-6 last:border-0">
      <div className="mb-2 flex items-center gap-3 text-[12px] text-faint">
        <span>{fmtDate(r.review_date)}</span>
        <Stars value={r.rating_snapshot} size={11} />
        {r.contains_spoilers ? <span className="text-danger">Spoilers</span> : null}
        <span>{r.visibility === "private" ? "Only you" : r.visibility === "public" ? "Public" : "Friends"}</span>
        <div className="ml-auto flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
          <button onClick={onEdit} className="rounded-sm p-1 hover:text-ink" aria-label="Edit review">
            <Pencil size={13} />
          </button>
          <button onClick={onDelete} className="rounded-sm p-1 hover:text-danger" aria-label="Delete review">
            <Trash2 size={13} />
          </button>
        </div>
      </div>
      {r.title && <h3 className="mb-2 font-serif text-[21px] text-ink">{r.title}</h3>}
      <div
        className={cn("prose-literary selectable", r.contains_spoilers && !reveal && "spoiler")}
        onClick={() => setReveal(true)}
        title={r.contains_spoilers && !reveal ? "Click to reveal spoilers" : undefined}
      >
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{r.review_body}</ReactMarkdown>
      </div>
    </article>
  );
}

function ReviewEditor({ pb, review, onClose }: { pb: PersonalBook; review: Review | "new" | null; onClose: () => void }) {
  const existing = review && review !== "new" ? review : null;
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [spoilers, setSpoilers] = useState(false);
  const [date, setDate] = useState(today());
  const [preview, setPreview] = useState(false);
  const [visibility, setVisibility] = useState<Review["visibility"]>("friends");
  useEffect(() => {
    setVisibility(existing?.visibility ?? "friends");
    setTitle(existing?.title ?? "");
    setBody(existing?.review_body ?? "");
    setSpoilers(!!existing?.contains_spoilers);
    setDate(existing?.review_date ?? today());
    setPreview(false);
  }, [review]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useDbMutation(
    () => saveReview(pb.id, { id: existing?.id, title: title || null, review_body: body, contains_spoilers: spoilers, review_date: date, visibility }),
    { success: "Review saved" },
  );
  return (
    <Dialog open={!!review} onOpenChange={(o) => !o && onClose()} title={existing ? "Edit review" : "Write a review"} wide>
      <div className="space-y-4">
        <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)" className="h-10 font-serif text-[18px]" />
        <div className="flex items-center gap-4 text-[12px]">
          <button className={cn(preview ? "text-muted" : "text-ink")} onClick={() => setPreview(false)}>
            Write
          </button>
          <button className={cn(preview ? "text-ink" : "text-muted")} onClick={() => setPreview(true)}>
            Preview
          </button>
          <span className="ml-auto text-faint">Markdown: **bold**, *italic*, &gt; quote, lists</span>
        </div>
        {preview ? (
          <div className="prose-literary min-h-[220px] rounded-sm border border-line px-4 py-3">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{body || "*Nothing to preview.*"}</ReactMarkdown>
          </div>
        ) : (
          <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={11} className="font-serif text-[16px]" placeholder="What did you think?" autoFocus />
        )}
        <div className="flex flex-wrap items-center gap-5">
          <Checkbox checked={spoilers} onChange={setSpoilers} label="Contains spoilers" />
          <Select
            aria-label="Who can see this review"
            value={visibility}
            onChange={setVisibility}
            options={[
              { value: "private", label: "Only me" },
              { value: "friends", label: "Friends" },
              { value: "public", label: "Public" },
            ]}
          />
          <label className="flex items-center gap-2 text-[13px] text-muted">
            Date <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-7 w-40" />
          </label>
          <div className="ml-auto flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!body.trim()}
              onClick={() => {
                save.mutate(undefined);
                onClose();
              }}
            >
              Save review
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

const PRECISIONS: { value: DatePrecision; label: string }[] = [
  { value: "day", label: "Exact day" },
  { value: "month", label: "Month only" },
  { value: "year", label: "Year only" },
  { value: "unknown", label: "Don't remember" },
];

function toPrecision(date: string, p: DatePrecision): string | null {
  if (p === "unknown" || !date) return null;
  return p === "year" ? date.slice(0, 4) : p === "month" ? date.slice(0, 7) : date.slice(0, 10);
}

function ReadsBlock({ pb }: { pb: PersonalBook }) {
  const reads = useDbQuery(["reads", pb.id], () => readsFor(pb.id));
  const [editing, setEditing] = useState<Read | "new" | null>(null);
  const del = useDbMutation((id: number) => deleteRead(id), { success: "Read removed" });
  return (
    <Section
      title="Reading history"
      note={reads.data && reads.data.filter((r) => r.status === "read").length > 1 ? `read ${reads.data.filter((r) => r.status === "read").length} times` : undefined}
      action={<Button size="sm" variant="ghost" onClick={() => setEditing("new")}>Log a past read</Button>}
    >
      {reads.data && !reads.data.length && <Empty>No dated reads yet.</Empty>}
      <ul>
        {reads.data?.map((r) => (
          <li key={r.id} className="group flex items-center gap-4 border-b border-line py-2.5 text-[13.5px]">
            <span className={cn("w-24", r.status === "read" ? "text-accent" : r.status === "dnf" ? "text-danger" : "text-soft")}>
              {r.status === "read" ? "Finished" : r.status === "dnf" ? "Abandoned" : "Reading"}
            </span>
            <span className="tabular text-muted">
              {r.start_date_precision !== "unknown" && r.start_date ? `${fmtDate(r.start_date, r.start_date_precision)} → ` : ""}
              {r.status === "reading" ? "now" : fmtDate(r.finish_date, r.finish_date_precision)}
            </span>
            <div className="ml-auto flex gap-1 opacity-0 group-hover:opacity-100">
              <button className="p-1 text-muted hover:text-ink" onClick={() => setEditing(r)} aria-label="Edit">
                <Pencil size={13} />
              </button>
              <button className="p-1 text-muted hover:text-danger" onClick={() => del.mutate(r.id)} aria-label="Delete">
                <Trash2 size={13} />
              </button>
            </div>
          </li>
        ))}
      </ul>
      <ReadEditor pb={pb} read={editing} onClose={() => setEditing(null)} />
    </Section>
  );
}

function ReadEditor({ pb, read, onClose }: { pb: PersonalBook; read: Read | "new" | null; onClose: () => void }) {
  const existing = read && read !== "new" ? read : null;
  const [status, setStatusV] = useState<Read["status"]>("read");
  const [start, setStart] = useState("");
  const [startP, setStartP] = useState<DatePrecision>("unknown");
  const [finish, setFinish] = useState(today());
  const [finishP, setFinishP] = useState<DatePrecision>("day");
  useEffect(() => {
    setStatusV(existing?.status ?? "read");
    setStart(pad(existing?.start_date) ?? "");
    setStartP(existing?.start_date_precision ?? "unknown");
    setFinish(pad(existing?.finish_date) ?? today());
    setFinishP(existing?.finish_date_precision ?? "day");
  }, [read]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useDbMutation(async () => {
    const r = {
      status,
      start_date: toPrecision(start, startP),
      start_date_precision: start ? startP : ("unknown" as DatePrecision),
      finish_date: status === "reading" ? null : toPrecision(finish, finishP),
      finish_date_precision: status === "reading" ? ("unknown" as DatePrecision) : finishP,
    };
    if (existing) await updateRead(existing.id, r);
    else await logRead(pb.id, r);
  }, { success: "Reading history updated" });
  return (
    <Dialog open={!!read} onOpenChange={(o) => !o && onClose()} title={existing ? "Edit read" : "Log a read"} description="Don't remember the exact date? Choose month, year or unknown. Statistics will only use what you record.">
      <div className="space-y-4">
        <Field label="Outcome">
          <Select value={status} onChange={setStatusV} options={[{ value: "read", label: "Finished" }, { value: "dnf", label: "Did not finish" }, { value: "reading", label: "Still reading" }]} className="w-full" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Started">
            <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label="Precision">
            <Select value={startP} onChange={setStartP} options={PRECISIONS} className="w-full" />
          </Field>
        </div>
        {status !== "reading" && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Finished">
              <Input type="date" value={finish} onChange={(e) => setFinish(e.target.value)} disabled={finishP === "unknown"} />
            </Field>
            <Field label="Precision">
              <Select value={finishP} onChange={setFinishP} options={PRECISIONS} className="w-full" />
            </Field>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              save.mutate(undefined);
              onClose();
            }}
          >
            Save
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Expand "2019" / "2019-05" to a full date for the date input. */
const pad = (d: string | null | undefined) => (!d ? null : d.length === 4 ? `${d}-01-01` : d.length === 7 ? `${d}-01` : d.slice(0, 10));

function SessionsBlock({ pb }: { pb: PersonalBook }) {
  const sessions = useDbQuery(["sessions", pb.id], () => sessionsFor(pb.id));
  const del = useDbMutation((id: number) => deleteSession(id));
  if (!sessions.data?.length) return null;
  const total = sessions.data.reduce((s, x) => s + (x.pages_read ?? 0), 0);
  const mins = sessions.data.reduce((s, x) => s + (x.duration_minutes ?? 0), 0);
  return (
    <Section title="Sessions" note={`${sessions.data.length} · ${fmtNum(total)} pages${mins ? ` · ${Math.round(mins / 6) / 10} h` : ""}`}>
      <ul>
        {sessions.data.slice(0, 30).map((s) => (
          <li key={s.id} className="group flex items-baseline gap-4 border-b border-line py-2 text-[13px]">
            <span className="tabular w-28 text-muted">{fmtDate(s.session_date)}</span>
            <span className="tabular w-28 text-soft">
              {s.start_page ?? "?"} → {s.end_page ?? "?"}
            </span>
            <span className="tabular w-20 text-faint">{s.pages_read != null ? `${s.pages_read} p` : ""}</span>
            <span className="tabular w-16 text-faint">{s.duration_minutes ? `${s.duration_minutes} min` : ""}</span>
            <span className="flex-1 truncate font-serif italic text-muted">{s.notes}</span>
            <button className="p-1 text-muted opacity-0 hover:text-danger group-hover:opacity-100" onClick={() => del.mutate(s.id)} aria-label="Delete session">
              <Trash2 size={12} />
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function NotesBlock({ pb }: { pb: PersonalBook }) {
  const notes = useDbQuery(["notes", pb.id], () => notesFor(pb.id));
  const [draft, setDraft] = useState("");
  const add = useDbMutation(() => addNote(pb.id, draft.trim()));
  const del = useDbMutation((id: number) => deleteNote(id));
  return (
    <Section title="Private notes">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim()) {
            add.mutate(undefined);
            setDraft("");
          }
        }}
        className="mb-4 flex gap-2"
      >
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={2}
          placeholder="A quote, a thought, a page to come back to…"
          className="font-serif text-[15px]"
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.metaKey) (e.currentTarget.form as HTMLFormElement).requestSubmit();
          }}
        />
        <Button variant="outline" disabled={!draft.trim()} className="self-end">
          Add
        </Button>
      </form>
      {notes.data?.map((n) => (
        <div key={n.id} className="group border-b border-line py-3">
          <p className="selectable whitespace-pre-wrap font-serif text-[15.5px] leading-relaxed text-soft">{n.note}</p>
          <div className="mt-1 flex items-center text-[11.5px] text-faint">
            {fmtRelative(n.created_at)}
            <button className="ml-auto p-1 opacity-0 hover:text-danger group-hover:opacity-100" onClick={() => del.mutate(n.id)} aria-label="Delete note">
              <Trash2 size={12} />
            </button>
          </div>
        </div>
      ))}
    </Section>
  );
}

// ───────────────────────── Editions & details ─────────────────────────

function Editions({ work, pb }: { work: WorkDetail; pb: PersonalBook | undefined }) {
  const choose = useDbMutation(async (editionId: number) => {
    const id = pb?.id ?? (await addToLibrary(work.id));
    await updatePersonalMeta(id, { selected_edition_id: editionId });
  }, { success: "Edition set as your copy" });
  if (!work.editions.length) return <Empty>No edition records in the catalogue.</Empty>;
  return (
    <div>
      <p className="mb-4 text-[12.5px] text-muted">
        {work.editions.length} of {fmtNum(work.edition_count)} known editions are stored locally. Choose yours to use its page count.
      </p>
      <div className="overflow-x-auto"><table className="w-full min-w-[620px] text-left text-[13px]">
        <thead>
          <tr className="label border-b border-line">
            <th className="py-2 font-semibold">Publisher</th>
            <th className="font-semibold">Published</th>
            <th className="font-semibold">Language</th>
            <th className="font-semibold">Pages</th>
            <th className="font-semibold">ISBN</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {work.editions.map((e) => (
            <tr key={e.id} className={cn("border-b border-line", pb?.selected_edition_id === e.id && "bg-hover")}>
              <td className="py-2.5 pr-3 text-soft">
                {e.publisher ?? "—"}
                {e.format && <span className="ml-2 text-[11.5px] text-faint">{e.format}</span>}
              </td>
              <td className="pr-3 text-muted">{e.publication_date ?? "—"}</td>
              <td className="pr-3 text-muted">{langName(e.language)}</td>
              <td className="tabular pr-3 text-muted">{e.page_count ?? "—"}</td>
              <td className="selectable tabular pr-3 text-muted">{e.isbn_13 ?? e.isbn_10 ?? "—"}</td>
              <td className="text-right">
                {pb?.selected_edition_id === e.id ? (
                  <span className="text-[12px] text-accent">Your copy</span>
                ) : (
                  <button className="text-[12px] text-faint hover:text-ink" onClick={() => choose.mutate(e.id)}>
                    This is mine
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
    </div>
  );
}

function Details({ work }: { work: WorkDetail }) {
  const ol = work.open_library_key;
  const wd = work.identifiers.find((i) => i.source === "wikidata")?.external_id;
  const gb = work.editions.find((e) => e.google_books_id)?.google_books_id;
  const langs: string[] = work.languages ? JSON.parse(work.languages) : [];
  const rows: [string, React.ReactNode][] = [
    ["First published", work.first_publish_year ?? "—"],
    ["Typical length", work.page_count ? `${work.page_count} pages (median across editions)` : "—"],
    ["Languages", langs.length ? langs.slice(0, 12).map(langName).join(", ") + (langs.length > 12 ? ` and ${langs.length - 12} more` : "") : langName(work.language)],
    ["Readership", work.popularity ? `${fmtNum(work.popularity)} Open Library readers have shelved it` : "—"],
    ["Places", work.subjects.filter((s) => s.kind === "place").map((s) => s.name).join(", ") || "—"],
    ["People", work.subjects.filter((s) => s.kind === "person").map((s) => s.name).join(", ") || "—"],
    ["Metadata", `${work.metadata_source === "manual" ? "Added by you" : "Open Library"} · updated ${fmtDate(work.metadata_updated_at.slice(0, 10))}`],
  ];
  return (
    <div className="max-w-[720px]">
      <dl className="divide-y divide-line">
        {rows.map(([k, v]) => (
          <div key={k} className="grid grid-cols-[160px_1fr] gap-4 py-2.5 text-[13px]">
            <dt className="text-muted">{k}</dt>
            <dd className="selectable text-soft">{v}</dd>
          </div>
        ))}
      </dl>
      {work.needs_review ? <p className="mt-4 text-[12.5px] text-gold">Flagged in the catalogue: {work.review_reason}</p> : null}
      <div className="mt-6 flex flex-wrap gap-2">
        {ol && <ExternalButton href={`https://openlibrary.org/works/${ol}`}>Open Library</ExternalButton>}
        {gb && <ExternalButton href={`https://books.google.com/books?id=${gb}`}>Google Books</ExternalButton>}
        {wd && <ExternalButton href={`https://www.wikidata.org/wiki/${wd}`}>Wikidata</ExternalButton>}
        <ExternalButton href={`https://www.goodreads.com/search?q=${encodeURIComponent(work.title + " " + (work.authors[0]?.name ?? ""))}`}>Reviews on Goodreads</ExternalButton>
      </div>
      <p className="mt-6 text-[11.5px] text-faint">Bibliographic data from Open Library (CC0) and Wikidata (CC0). Cover images are fetched once from Open Library and cached on this computer.</p>
    </div>
  );
}

function ExternalButton({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Button size="sm" variant="outline" onClick={() => openExternal(href)}>
      {children} <ExternalLink size={12} />
    </Button>
  );
}

/** Friends who have this book, with their rating and any review they've shared with you. */
function FriendsOnBook({ workId }: { workId: number }) {
  const account = useQuery({ queryKey: ["account"], queryFn: getAccount });
  const q = useQuery({
    queryKey: ["social", "book", workId],
    enabled: !!account.data,
    retry: false,
    queryFn: async () => {
      const key = await bookKeyForWork(workId);
      return key ? social.bookFriends(key) : [];
    },
  });
  const [reveal, setReveal] = useState<string | null>(null);
  if (!q.data?.length) return null;
  const label: Record<string, string> = { read: "read it", reading: "is reading it", want_to_read: "wants to read it", dnf: "set it aside" };
  return (
    <section className="mt-8 max-w-[720px]">
      <h3 className="label mb-3">Friends</h3>
      <ul className="space-y-4">
        {q.data.map((f) => (
          <li key={f.user.username} className="flex gap-3">
            <Link to={`/people/${f.user.username}`}>
              <Avatar name={f.user.display_name} username={f.user.username} size={32} />
            </Link>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 text-[13.5px] text-soft">
                <Link to={`/people/${f.user.username}`} className="font-medium text-ink hover:underline">
                  {f.user.display_name}
                </Link>
                {label[f.status] ?? f.status}
                {f.rating != null && <Stars value={f.rating} size={11} />}
                {f.favourite && <Heart size={11} className="fill-danger text-danger" />}
              </div>
              {f.review && (
                <div
                  className={cn("mt-1 line-clamp-4 font-serif text-[15px] leading-relaxed text-muted", f.review.spoilers && reveal !== f.user.username && "spoiler")}
                  onClick={() => setReveal(f.user.username)}
                >
                  {f.review.title && <span className="text-soft">{f.review.title}. </span>}
                  {f.review.body.replace(/[#*_>`]/g, "")}
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
