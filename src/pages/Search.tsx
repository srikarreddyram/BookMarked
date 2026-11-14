import { ScanLine, Search as SearchIcon, X } from "lucide-react";
import { toast } from "sonner";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Backdrop } from "../components/backdrop";
import { BookRow, Cover, CoverRow, Portrait, Shelf } from "../components/book";
import { firstAuthor, lifeDate } from "../lib/format";
import { isMobileApp, scanIsbn } from "../lib/platform";
import { addToLibrary } from "../lib/repo/library";
import { useCoverTone } from "../lib/tone";
import { Button, Empty, Section, Select, Tabs } from "../components/ui";
import { fmtNum, langName } from "../lib/format";
import { useDbQuery } from "../lib/hooks";
import { catalogueCounts, decades, DISCOVERY, discoveryShelf, spotlight, type ShelfKind } from "../lib/repo/catalogue";
import { clearSearchHistory, recentSearches, recordSearch, searchAuthors, searchLanguages, searchWorks, type AuthorHit, type SearchSort } from "../lib/repo/search";
import { CATEGORY_LABEL } from "../lib/types";
import { useDbMutation } from "../lib/hooks";

const PAGE = 40;

export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const shelf = params.get("shelf") as ShelfKind | null;
  const [input, setInput] = useState(q);
  const [sort, setSort] = useState<SearchSort>("relevance");
  const [lang, setLang] = useState<string>("");
  const [decade, setDecade] = useState<number | "">("");
  const [category, setCategory] = useState<string>("");
  const [limit, setLimit] = useState(PAGE);
  const scope = (params.get("in") as "all" | "books" | "authors" | null) ?? "all";
  const setScope = (v: "all" | "books" | "authors") => {
    const next = new URLSearchParams(params);
    if (v === "all") next.delete("in");
    else next.set("in", v);
    setParams(next, { replace: true });
  };
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => setInput(q), [q]);
  useEffect(() => {
    const t = setTimeout(() => {
      if (input !== q) {
        const next = new URLSearchParams(params);
        if (input) next.set("q", input);
        else next.delete("q");
        setParams(next, { replace: true });
      }
    }, 120);
    return () => clearTimeout(t);
  }, [input]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setLimit(PAGE), [q, sort, lang, decade, category]);
  useEffect(() => {
    if (!q) return;
    const t = setTimeout(() => recordSearch(q), 1200);
    return () => clearTimeout(t);
  }, [q]);

  const counts = useDbQuery(["catalogue-counts"], catalogueCounts);
  const filters = { language: lang || null, decade: decade === "" ? null : decade, category: category || null };
  const t0 = useRef(0);
  const results = useDbQuery(["search", q, sort, filters, limit], async () => {
    t0.current = performance.now();
    const r = await searchWorks(q, { sort, filters, limit });
    return { ...r, ms: Math.round(performance.now() - t0.current) };
  }, q.trim().length > 0);
  const authorHits = useDbQuery(["search-authors", q], () => searchAuthors(q, 60), q.trim().length > 0);
  const langs = useDbQuery(["search-langs"], searchLanguages);
  const decs = useDbQuery(["decades"], decades);

  if (shelf) return <ShelfView kind={shelf} />;

  return (
    <div className="fade-in">
      <div className="mb-8 border-b border-line-strong pb-1">
        <div className="flex items-center gap-3">
          <SearchIcon size={22} className="text-faint" strokeWidth={1.5} />
          <input
            ref={inputRef}
            autoFocus
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={`Search ${counts.data ? fmtNum(counts.data.works) : ""} books and ${counts.data ? fmtNum(counts.data.authors) : ""} authors`}
            className="h-14 min-w-0 flex-1 bg-transparent font-serif text-[22px] text-ink outline-none placeholder:text-[16px] placeholder:text-muted md:h-16 md:text-[30px] md:placeholder:text-[22px]"
          />
          {input && (
            <button onClick={() => setInput("")} className="text-faint hover:text-ink" aria-label="Clear">
              <X size={18} />
            </button>
          )}
          {isMobileApp && <ScanButton />}
        </div>
      </div>

      {q.trim() ? (
        <>
          <Tabs
            className="mb-6"
            value={scope}
            onChange={setScope}
            items={[
              { value: "all", label: "All" },
              { value: "books", label: "Books", count: results.data ? Math.min(results.data.total, 400) : undefined },
              { value: "authors", label: "Authors", count: authorHits.data?.authors.length },
            ]}
          />
          {scope === "all" && !!authorHits.data?.authors.length && (
            <section className="mb-10">
              <div className="mb-4 flex items-baseline gap-3">
                <h2 className="label text-soft">Authors</h2>
                {authorHits.data.authors.length > 6 && (
                  <button onClick={() => setScope("authors")} className="ml-auto text-[12px] text-muted hover:text-ink">
                    All {authorHits.data.authors.length} authors
                  </button>
                )}
              </div>
              <div className="grid grid-cols-3 gap-4 md:grid-cols-6 md:gap-6">
                {authorHits.data.authors.slice(0, 6).map((a) => (
                  <Link key={a.id} to={`/author/${a.id}`} className="group min-w-0 text-center">
                    <Portrait author={a} className="mx-auto aspect-square w-full max-w-[112px] rounded-full ring-1 ring-line transition-transform duration-150 group-hover:-translate-y-0.5" initialsClass="text-[28px]" />
                    <div className="mt-3 truncate font-serif text-[15.5px] text-ink group-hover:underline">{a.name}</div>
                    <div className="tabular truncate text-[11.5px] text-faint">
                      {a.work_count} {a.work_count === 1 ? "book" : "books"}
                      {a.read ? ` · ${a.read} read` : ""}
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          )}
          {scope === "authors" ? (
            <AuthorResults hits={authorHits.data?.authors} correction={authorHits.data?.correction ?? null} q={q} />
          ) : (
            <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
              <span className="tabular w-full text-[12.5px] text-muted md:mr-auto md:w-auto">
                {results.data ? (
                  <>
                    {results.data.total >= 400 ? "400+" : results.data.total} {results.data.total === 1 ? "result" : "results"}
                    <span className="text-faint"> · {results.data.ms} ms</span>
                    {results.data.correction && (
                      <span className="ml-3 text-soft">
                        Showing results for <em className="font-serif text-ink">{results.data.correction}</em>
                      </span>
                    )}
                  </>
                ) : (
                  " "
                )}
              </span>
              <Select aria-label="Category" value={category} onChange={setCategory} options={[{ value: "", label: "All categories" }, ...Object.entries(CATEGORY_LABEL).map(([value, label]) => ({ value, label }))]} />
              <Select aria-label="Language" value={lang} onChange={setLang} options={[{ value: "", label: "Any language" }, ...(langs.data ?? []).map((l) => ({ value: l.language, label: langName(l.language) }))]} />
              <Select
                aria-label="Decade"
                value={decade}
                onChange={setDecade}
                options={[{ value: "" as const, label: "Any decade" }, ...(decs.data ?? []).slice().reverse().map((d) => ({ value: d.decade, label: `${d.decade}s` }))]}
              />
              <Select
                aria-label="Sort"
                value={sort}
                onChange={setSort}
                options={[
                  { value: "relevance", label: "Best match" },
                  { value: "popularity", label: "Most read" },
                  { value: "rating", label: "Highest rated" },
                  { value: "year_desc", label: "Newest" },
                  { value: "year_asc", label: "Oldest" },
                  { value: "title", label: "Title" },
                ]}
              />
            </div>
            {results.data && !results.data.works.length ? (
              <Empty>
                Nothing in the local catalogue matches “{q}”. Try fewer words, an author's surname or an ISBN. If it's missing entirely, add it
                by hand from the Library.
              </Empty>
            ) : (
              <div className="border-t border-line">
                {results.data?.works.map((w) => <BookRow key={w.id} work={w} />)}
              </div>
            )}
            {results.data && results.data.works.length >= limit && (
              <div className="mt-6 text-center">
                <Button variant="ghost" onClick={() => setLimit((l) => l + PAGE)}>
                  Show more
                </Button>
              </div>
            )}
            </>
          )}
        </>
      ) : (
        <Discover onPick={(s) => setInput(s)} />
      )}
    </div>
  );
}

function Discover({ onPick }: { onPick: (q: string) => void }) {
  const recent = useDbQuery(["recent-searches"], () => recentSearches(10));
  const decs = useDbQuery(["decades"], decades);
  const clear = useDbMutation(clearSearchHistory);
  return (
    <>
      <Spotlight />
      {!!recent.data?.length && (
        <div className="mb-10 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[13.5px]">
          <span className="label">Recent</span>
          {recent.data.map((r) => (
            <button key={r} onClick={() => onPick(r)} className="text-muted hover:text-ink">
              {r}
            </button>
          ))}
          <button onClick={() => clear.mutate(undefined)} className="ml-auto text-[11.5px] text-faint hover:text-muted">
            Clear history
          </button>
        </div>
      )}
      {DISCOVERY.map((d) => (
        <DiscoveryShelf key={d.kind} kind={d.kind} title={d.title} basis={d.basis} />
      ))}
      <Section title="Books by decade">
        <div className="flex flex-wrap gap-x-5 gap-y-2 font-serif text-[18px]">
          {decs.data
            ?.filter((d) => d.decade >= 1600)
            .map((d) => (
              <Link key={d.decade} to={`/search?shelf=decade-${d.decade}`} className="text-muted hover:text-ink">
                {d.decade}s<sup className="tabular ml-0.5 font-sans text-[10px] text-faint">{d.n}</sup>
              </Link>
            ))}
        </div>
      </Section>
    </>
  );
}

function Spotlight() {
  const day = Math.floor(Date.now() / 864e5);
  const q = useDbQuery(["spotlight", day], () => spotlight(day));
  const tone = useCoverTone(q.data?.primary_cover_id);
  const add = useDbMutation(() => addToLibrary(q.data!.id, "want_to_read"), { success: "Added to Want to read" });
  const w = q.data;
  if (!w) return <div className="h-[380px]" />;
  return (
    <section className="mb-10 grid grid-cols-[110px_minmax(0,1fr)] items-start gap-5 pb-4 pt-4 md:mb-14 md:grid-cols-[210px_minmax(0,1fr)] md:items-center md:gap-12 md:pt-6">
      <Backdrop coverId={w.primary_cover_id} height={620} />
      <Link to={`/book/${w.id}`} className="cover-hover block">
        <Cover coverId={w.primary_cover_id} title={w.title} author={firstAuthor(w.authors)} size="L" />
      </Link>
      <div className="min-w-0">
        <div className="label mb-3" style={{ color: tone?.bright ?? "var(--accent-strong)" }}>
          Today's pick
        </div>
        <Link to={`/book/${w.id}`} className="display block text-[28px] leading-[1.05] text-ink hover:underline decoration-white/20 underline-offset-8 md:text-[52px] md:leading-[1]">
          {w.title}
        </Link>
        <div className="mt-3 flex items-center gap-3 text-[15px] text-soft">
          {firstAuthor(w.authors)}
          {w.first_publish_year && <span className="text-muted">· {w.first_publish_year}</span>}
          {w.ol_rating != null && (
            <span className="tabular text-muted">
              · <span className="text-gold">★</span> {w.ol_rating.toFixed(1)} <span className="text-faint">on Open Library</span>
            </span>
          )}
        </div>
        <p className="prose-literary mt-4 line-clamp-4 max-w-[680px] text-[15px] md:mt-5 md:text-[17px]">{w.description.replace(/[*_#>[\]]/g, "")}</p>
        <div className="mt-6 flex gap-2">
          {w.reading_status ? (
            <span className="inline-flex h-9 items-center text-[13px] text-accent">In your library</span>
          ) : (
            <Button variant="primary" className="h-9" onClick={() => add.mutate(undefined)}>
              Want to read
            </Button>
          )}
          <Link to={`/book/${w.id}`} className="inline-flex h-9 items-center rounded-sm border border-white/20 px-4 text-[13px] text-soft hover:text-ink">
            Read more
          </Link>
        </div>
      </div>
    </section>
  );
}

function DiscoveryShelf({ kind, title, basis }: { kind: ShelfKind; title: string; basis: string }) {
  const q = useDbQuery(["discovery", kind, 18], () => discoveryShelf(kind, 18));
  if (q.data && !q.data.length) return null;
  return (
    <Section title={title} note={basis} action={{ label: "See all", to: `/search?shelf=${kind}` }}>
      <Shelf works={q.data} width={140} />
    </Section>
  );
}

function ShelfView({ kind }: { kind: ShelfKind }) {
  const [limit, setLimit] = useState(60);
  const q = useDbQuery(["discovery", kind, limit], () => discoveryShelf(kind, limit));
  const meta = DISCOVERY.find((d) => d.kind === kind);
  const title = meta?.title ?? (kind.startsWith("decade-") ? `Published in the ${kind.slice(7)}s` : "Browse");
  return (
    <div className="fade-in">
      <div className="mb-8 border-b border-line pb-5">
        <Link to="/search" className="label hover:text-ink">
          ← Search & discover
        </Link>
        <h1 className="display mt-3 text-[40px]">{title}</h1>
        <p className="mt-2 text-[13px] text-muted">{meta?.basis ?? "Ranked by Open Library readership"}</p>
      </div>
      <CoverRow works={q.data ? q.data.slice(0, limit) : undefined} />
      {q.data && q.data.length >= limit && (
        <div className="mt-8 text-center">
          <Button variant="ghost" onClick={() => setLimit((l) => l + 60)}>
            Show more
          </Button>
        </div>
      )}
    </div>
  );
}

function AuthorResults({ hits, correction, q }: { hits: AuthorHit[] | undefined; correction: string | null; q: string }) {
  if (!hits) return null;
  if (!hits.length) return <Empty>No author in the catalogue matches “{q}”. Try a surname, or how the name is spelled on the cover.</Empty>;
  return (
    <div>
      {correction && (
        <p className="mb-3 text-[12.5px] text-soft">
          Showing authors for <em className="font-serif text-ink">{correction}</em>
        </p>
      )}
      <div className="border-t border-line">
        {hits.map((a) => {
          const born = lifeDate(a.birth_date);
          const died = lifeDate(a.death_date);
          const life = born && died ? `${born} – ${died}` : born ? `born ${born}` : died ? `died ${died}` : null;
          return (
            <Link key={a.id} to={`/author/${a.id}`} className="group flex items-center gap-5 border-b border-line py-3.5 hover:bg-hover/50">
              <Portrait author={a} className="h-14 w-14 shrink-0 rounded-full ring-1 ring-line" initialsClass="text-[18px]" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-serif text-[19px] text-ink group-hover:underline decoration-line-strong underline-offset-4">{a.name}</div>
                <div className="truncate text-[12.5px] text-muted">{[life, a.nationality, a.occupation?.split(", ")[0]].filter(Boolean).join(" · ")}</div>
                {a.top_work && <div className="truncate font-serif text-[13.5px] italic text-faint">Best known for {a.top_work}</div>}
              </div>
              <div className="tabular hidden w-28 text-right text-[12.5px] text-muted sm:block">
                {a.work_count} {a.work_count === 1 ? "book" : "books"}
              </div>
              <div className="tabular w-24 text-right text-[12.5px]">{a.read ? <span className="text-accent">{a.read} read</span> : a.in_library ? <span className="text-faint">{a.in_library} in library</span> : null}</div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

/** Phone only: scan a book's barcode and jump straight to it. */
function ScanButton() {
  const nav = useNavigate();
  const go = async () => {
    try {
      const isbn = await scanIsbn();
      if (!isbn) return toast("No ISBN barcode found. Try the barcode on the back cover.");
      const res = await searchWorks(isbn);
      if (res.works.length === 1) nav(`/book/${res.works[0].id}`);
      else nav(`/search?q=${isbn}`);
      if (!res.works.length) toast(`ISBN ${isbn} isn't in the catalogue. You can add the book by hand from the Library.`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <button onClick={go} className="flex h-10 items-center gap-1.5 rounded-full border border-line-strong px-3 text-[13px] text-soft" aria-label="Scan a barcode">
      <ScanLine size={16} /> Scan
    </button>
  );
}
