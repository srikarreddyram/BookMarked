import { ChevronLeft, ChevronRight, MessageSquareText } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Cover, Stars } from "../components/book";
import { cn, Empty, IconButton, PageHeader, Select, Tabs } from "../components/ui";
import { firstAuthor, monthName } from "../lib/format";
import { useDbQuery } from "../lib/hooks";
import { calendarMonth, diary, diaryYears, type DiaryEntry } from "../lib/repo/diary";

export default function Diary() {
  const [view, setView] = useState<"timeline" | "calendar">("timeline");
  const years = useDbQuery(["diary-years"], diaryYears);
  const [year, setYear] = useState<number | 0>(0);
  const [sessions, setSessions] = useState(true);
  return (
    <div className="fade-in">
      <PageHeader title="Diary" sub="Every start, finish and session you've recorded, newest first.">
        {view === "timeline" && (
          <>
            <Select
              aria-label="Year"
              value={year}
              onChange={setYear}
              options={[{ value: 0, label: "All years" }, ...(years.data ?? []).map((y) => ({ value: y, label: String(y) }))]}
            />
            <Select aria-label="Show" value={sessions ? 1 : 0} onChange={(v) => setSessions(!!v)} options={[{ value: 1, label: "With sessions" }, { value: 0, label: "Finishes & starts only" }]} />
          </>
        )}
      </PageHeader>
      <Tabs value={view} onChange={setView} items={[{ value: "timeline", label: "Timeline" }, { value: "calendar", label: "Calendar" }]} />
      <div className="pt-8">{view === "timeline" ? <Timeline year={year || null} sessions={sessions} /> : <Calendar />}</div>
    </div>
  );
}

const KIND_LABEL: Record<DiaryEntry["kind"], string> = { finished: "Finished", started: "Started", dnf: "Abandoned", session: "Read" };

function Timeline({ year, sessions }: { year: number | null; sessions: boolean }) {
  const q = useDbQuery(["diary", year, sessions], () => diary({ year, includeSessions: sessions }));
  const groups = useMemo(() => {
    const out: { key: string; label: string; entries: DiaryEntry[] }[] = [];
    for (const e of q.data ?? []) {
      const key = !e.date || e.precision === "unknown" ? "undated" : e.precision === "year" ? e.date.slice(0, 4) : e.date.slice(0, 7);
      const label =
        key === "undated" ? "Date unknown" : key.length === 4 ? `${key}, month unknown` : `${monthName(Number(key.slice(5, 7)))} ${key.slice(0, 4)}`;
      let g = out.at(-1);
      if (!g || g.key !== key) out.push((g = { key, label, entries: [] }));
      g.entries.push(e);
    }
    return out;
  }, [q.data]);

  if (q.data && !q.data.length) return <Empty>Nothing recorded yet. Finish a book or log a session and it will appear here.</Empty>;
  return (
    <div>
      {groups.map((g) => (
        <section key={g.key} className="mb-10">
          <h2 className="display mb-2 border-b border-line pb-2 text-[26px]">{g.label}</h2>
          <ul>
            {g.entries.map((e, i) => (
              <li key={i} className={cn("flex items-center gap-5 border-b border-line", e.kind === "session" ? "py-2" : "py-3")}>
                <span className="tabular w-8 text-right font-serif text-[22px] text-faint">
                  {e.precision === "day" && e.date ? Number(e.date.slice(8, 10)) : ""}
                </span>
                <span className={cn("label hidden w-20 sm:inline", e.kind === "finished" && "text-accent", e.kind === "dnf" && "text-danger")}>{KIND_LABEL[e.kind]}</span>
                {e.kind !== "session" ? (
                  <Link to={`/book/${e.work_id}`} className="w-9 shrink-0">
                    <Cover coverId={e.primary_cover_id} title={e.title} size="S" />
                  </Link>
                ) : (
                  <span className="w-9 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <Link to={`/book/${e.work_id}`} className={cn("truncate font-serif text-ink hover:underline", e.kind === "session" ? "text-[14.5px] text-soft" : "text-[17px]")}>
                    {e.title}
                  </Link>
                  {e.kind !== "session" && <div className="truncate text-[12px] text-muted">{firstAuthor(e.authors)}</div>}
                  {e.kind === "session" && e.notes && <div className="truncate font-serif text-[13px] italic text-muted">{e.notes}</div>}
                </div>
                {e.kind === "session" ? (
                  <span className="tabular text-[12px] text-faint">
                    {e.pages ? `${e.pages} pages` : ""}
                    {e.minutes ? ` · ${e.minutes} min` : ""}
                  </span>
                ) : (
                  <>
                    {e.has_review > 0 && e.kind === "finished" && <MessageSquareText size={13} className="text-faint" aria-label="Reviewed" />}
                    <span className="w-20 text-right">{e.kind === "finished" && <Stars value={e.rating} size={11} />}</span>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Calendar() {
  const now = new Date();
  const [ym, setYm] = useState({ y: now.getFullYear(), m: now.getMonth() + 1 });
  const q = useDbQuery(["calendar", ym.y, ym.m], () => calendarMonth(ym.y, ym.m));
  const first = new Date(ym.y, ym.m - 1, 1);
  const days = new Date(ym.y, ym.m, 0).getDate();
  const offset = (first.getDay() + 6) % 7; // Monday first
  const cells = Array.from({ length: Math.ceil((offset + days) / 7) * 7 }, (_, i) => i - offset + 1);
  const shift = (d: number) => {
    const t = new Date(ym.y, ym.m - 1 + d, 1);
    setYm({ y: t.getFullYear(), m: t.getMonth() + 1 });
  };
  const todayIso = now.toISOString().slice(0, 10);
  const monthTotals = useMemo(() => {
    let books = 0,
      pages = 0;
    q.data?.forEach((d) => {
      books += d.finished.length;
      pages += d.pages;
    });
    return { books, pages };
  }, [q.data]);
  return (
    <div>
      <div className="mb-5 flex items-center gap-3">
        <IconButton label="Previous month" onClick={() => shift(-1)}>
          <ChevronLeft size={16} />
        </IconButton>
        <h2 className="display w-64 text-center text-[28px]">
          {monthName(ym.m)} {ym.y}
        </h2>
        <IconButton label="Next month" onClick={() => shift(1)}>
          <ChevronRight size={16} />
        </IconButton>
        <span className="tabular ml-auto text-[12.5px] text-muted">
          {monthTotals.books} finished · {monthTotals.pages.toLocaleString()} pages logged in sessions
        </span>
      </div>
      <div className="grid grid-cols-7 border-l border-t border-line">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <div key={d} className="label border-b border-r border-line px-2 py-1.5">
            {d}
          </div>
        ))}
        {cells.map((d, i) => {
          const iso = d >= 1 && d <= days ? `${ym.y}-${String(ym.m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
          const info = iso ? q.data?.get(iso) : undefined;
          return (
            <div key={i} className={cn("min-h-[64px] border-b border-r border-line p-1 md:min-h-[124px] md:p-1.5", !iso && "bg-elev/40")}>
              {iso && (
                <>
                  <div className="flex items-center justify-between">
                    <span className={cn("tabular text-[12px]", iso === todayIso ? "font-semibold text-accent" : "text-faint")}>{d}</span>
                    {info?.sessions ? <span className="tabular text-[10.5px] text-faint" title={`${info.sessions} session(s)`}>{info.pages}p</span> : null}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {info?.finished.map((f) => (
                      <Link key={f.work_id} to={`/book/${f.work_id}`} className="w-[46px]" title={f.title}>
                        <Cover coverId={f.primary_cover_id} title={f.title} size="S" />
                      </Link>
                    ))}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-[11.5px] text-faint">Covers mark day-precise finishes. Page counts come from logged sessions.</p>
    </div>
  );
}
