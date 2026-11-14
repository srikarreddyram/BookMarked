import { ExternalLink } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Backdrop } from "../components/backdrop";
import { BookTile, CoverRow, Portrait } from "../components/book";
import { Button, cn, Empty, Section, Select } from "../components/ui";
import { lifeDate } from "../lib/format";
import { useDbQuery } from "../lib/hooks";
import { openExternal } from "../lib/platform";
import { authorStats, authorWorks, getAuthor } from "../lib/repo/catalogue";
import { groupAuthorWorks, type AuthorGroupBy, type AuthorSort, type AuthorWork } from "../lib/authorGroups";
import { getSetting, setSetting } from "../lib/repo/settings";

export default function Author() {
  const id = Number(useParams().id);
  const a = useDbQuery(["author", id], () => getAuthor(id));
  const works = useDbQuery(["author-works", id], () => authorWorks(id));
  const stats = useDbQuery(["author-stats", id], () => authorStats(id));
  const [bioOpen, setBioOpen] = useState(false);

  if (a.isLoading) return null;
  if (!a.data) return <Empty>Author not found.</Empty>;
  const au = a.data;
  const born = lifeDate(au.birth_date);
  const died = lifeDate(au.death_date);
  const favourites = (works.data ?? []).filter((w) => w.is_favourite || (w.rating ?? 0) >= 4.5);

  const signature = [...(works.data ?? [])].sort((a, b) => b.popularity - a.popularity)[0];
  return (
    <div className="fade-in">
      <Backdrop coverId={signature?.primary_cover_id} height={560} />
      <header className="grid grid-cols-[96px_minmax(0,1fr)] gap-5 border-b border-white/10 pb-8 pt-6 md:grid-cols-[200px_minmax(0,1fr)] md:gap-12 md:pb-10 md:pt-14">
        <figure>
          <Portrait author={au} className="aspect-[4/5] w-full rounded-xs shadow-2xl shadow-black/50" initialsClass="text-[52px]" />
          {au.portrait_attribution && au.portrait_url && <figcaption className="mt-2 text-[10.5px] leading-snug text-faint">{au.portrait_attribution}</figcaption>}
        </figure>
        <div className="min-w-0">
          <div className="label mb-3">Author</div>
          <h1 className="display selectable text-[32px] leading-[1.02] md:text-[60px] md:leading-[1]">{au.name}</h1>
          <div className="mt-3 text-[14px] text-muted">
            {[born && died ? `${born} – ${died}` : born ? `Born ${born}` : null, au.nationality, au.occupation].filter(Boolean).join(" · ")}
          </div>
          {au.biography ? (
            <div className="mt-5 max-w-[680px]">
              <div className={cn("prose-literary selectable", !bioOpen && "line-clamp-5")}>
                <ReactMarkdown components={{ a: ({ children }) => <span>{children}</span> }}>{au.biography}</ReactMarkdown>
              </div>
              {au.biography.length > 420 && (
                <button className="mt-1 text-[12.5px] text-muted hover:text-ink" onClick={() => setBioOpen(!bioOpen)}>
                  {bioOpen ? "Less" : "More"}
                </button>
              )}
            </div>
          ) : null}
          {stats.data && (
            <p className="mt-5 font-serif text-[17px] text-soft">
              {stats.data.in_catalogue} {stats.data.in_catalogue === 1 ? "work" : "works"} in the catalogue.{" "}
              {stats.data.read ? (
                <>
                  You've read <span className="text-ink">{stats.data.read}</span>
                  {stats.data.avg_rating ? <>, rated on average <span className="text-ink">{stats.data.avg_rating.toFixed(1)}</span></> : null}.{" "}
                  {stats.data.unread} unread.
                </>
              ) : (
                <span className="text-muted">You haven't read any yet.</span>
              )}
            </p>
          )}
          <div className="mt-5 flex gap-2">
            {au.wikipedia_url && (
              <Button size="sm" variant="outline" onClick={() => openExternal(au.wikipedia_url!)}>
                Wikipedia <ExternalLink size={12} />
              </Button>
            )}
            {au.open_library_key && (
              <Button size="sm" variant="outline" onClick={() => openExternal(`https://openlibrary.org/authors/${au.open_library_key}`)}>
                Open Library <ExternalLink size={12} />
              </Button>
            )}
            {au.wikidata_id && (
              <Button size="sm" variant="outline" onClick={() => openExternal(`https://www.wikidata.org/wiki/${au.wikidata_id}`)}>
                Wikidata <ExternalLink size={12} />
              </Button>
            )}
          </div>
        </div>
      </header>

      {favourites.length > 0 && (
        <Section title="Your favourites" className="mt-10">
          <CoverRow works={favourites} />
        </Section>
      )}

      <WorksBrowser works={works.data ?? []} deathYear={au.death_date ? Number(au.death_date.match(/\d{4}/)?.[0]) || null : null} />
    </div>
  );
}

const GROUPS: { value: AuthorGroupBy; label: string }[] = [
  { value: "era", label: "Era" },
  { value: "series", label: "Series" },
  { value: "status", label: "Your status" },
  { value: "rating", label: "Your rating" },
  { value: "none", label: "None" },
];
const SORTS: { value: AuthorSort; label: string }[] = [
  { value: "oldest", label: "Oldest first" },
  { value: "newest", label: "Newest first" },
  { value: "popular", label: "Most read" },
  { value: "title", label: "Title" },
  { value: "rating", label: "Your rating" },
];

/** All works by the author, grouped and ordered the way the reader chooses (remembered across authors). */
function WorksBrowser({ works, deathYear }: { works: AuthorWork[]; deathYear: number | null }) {
  const [groupBy, setGroupBy] = useState<AuthorGroupBy>("era");
  const [sort, setSort] = useState<AuthorSort>("oldest");
  useEffect(() => {
    getSetting<{ groupBy: AuthorGroupBy; sort: AuthorSort }>("author-view", { groupBy: "era", sort: "oldest" })
      .then((v) => {
        setGroupBy(v.groupBy);
        setSort(v.sort);
      })
      .catch(() => {});
  }, []);
  const remember = (g: AuthorGroupBy, s: AuthorSort) => setSetting("author-view", { groupBy: g, sort: s }).catch(() => {});
  const groups = useMemo(() => groupAuthorWorks(works, groupBy, sort, { deathYear }), [works, groupBy, sort, deathYear]);
  const seriesCount = new Set(works.map((w) => w.series_id).filter(Boolean)).size;
  if (!works.length) return null;
  return (
    <div className="mt-12">
      <div className="mb-8 flex flex-wrap items-end gap-x-8 gap-y-3 border-b border-line pb-3">
        <h2 className="display text-[28px]">
          Works <span className="tabular font-sans text-[14px] text-faint">{works.length}</span>
        </h2>
        <div className="flex items-center gap-1" role="radiogroup" aria-label="Group works by">
          <span className="label mr-2">Group by</span>
          {GROUPS.map((g) => (
            <button
              key={g.value}
              role="radio"
              aria-checked={groupBy === g.value}
              onClick={() => {
                setGroupBy(g.value);
                remember(g.value, sort);
              }}
              className={cn(
                "h-7 rounded-full px-3 text-[12.5px] transition-colors",
                groupBy === g.value ? "bg-ink text-bg" : "text-muted hover:bg-hover hover:text-ink",
              )}
            >
              {g.label}
              {g.value === "series" && seriesCount > 0 && <span className="tabular ml-1 opacity-60">{seriesCount}</span>}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <span className="label">Order</span>
          <Select
            aria-label="Order works"
            value={sort}
            onChange={(v) => {
              setSort(v);
              remember(groupBy, v);
            }}
            options={SORTS}
          />
        </div>
      </div>
      {groupBy === "series" && !seriesCount && <p className="-mt-4 mb-6 text-[12.5px] text-faint">No series are recorded for this author on Wikidata.</p>}
      {groups.map((g) => (
        <section key={g.key} className="mb-12">
          <div className="mb-5 flex items-baseline gap-4">
            <h3 className="display text-[24px] text-ink">
              {g.seriesId ? (
                <Link to={`/series/${g.seriesId}`} className="hover:underline decoration-line-strong underline-offset-4">
                  {g.title}
                </Link>
              ) : (
                g.title
              )}
            </h3>
            {g.note && <span className="tabular text-[12.5px] text-muted">{g.note}</span>}
            <span className="tabular text-[12px] text-faint">{g.works.length}</span>
            {g.seriesId && g.read != null && (
              <div className="ml-auto h-[3px] w-32 self-center bg-line" title={`${g.read} of ${g.works.length} read`}>
                <div className="h-full bg-accent" style={{ width: `${(g.read / g.works.length) * 100}%` }} />
              </div>
            )}
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(100px,1fr))] gap-x-4 gap-y-6 md:grid-cols-[repeat(auto-fill,minmax(128px,1fr))] md:gap-x-6 md:gap-y-7">
            {g.works.map((w) => (
              <BookTile key={w.id} work={w} sub={g.badge(w)} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
