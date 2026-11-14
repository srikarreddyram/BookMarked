import { ChevronLeft, ChevronRight, Heart, MessageSquareText, RotateCcw } from "lucide-react";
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
  const [sessions, setSessions] = useState(false);
  return (
    <div className="fade-in">
      <PageHeader title="Diary">
        {view === "timeline" && (
          <>
            <Select
              aria-label="Year"
              value={year}
              onChange={setYear}
              options={[{ value: 0, label: "All years" }, ...(years.data ?? []).map((y) => ({ value: y, label: String(y) }))]}
            />
            <Select aria-label="Show" value={sessions ? 1 : 0} onChange={(v) => setSessions(!!v)} options={[{ value: 0, label: "Finished books" }, { value: 1, label: "Everything (starts & sessions)" }]} />
          </>
        )}
      </PageHeader>
      <Tabs value={view} onChange={setView} items={[{ value: "timeline", label: "Timeline" }, { value: "calendar", label: "Calendar" }]} />
      <div className="pt-8">{view === "timeline" ? <Timeline year={year || null} sessions={sessions} /> : <Calendar />}</div>
    </div>
  );
}

const KIND_LABEL: Record<DiaryEntry["kind"], string> = { finished: "Finished", started: "Started", dnf: "Abandoned", session: "Session" };

/** The reading log: one row per entry, a month block on the left like a paper diary. */
function Timeline({ year, sessions }: { year: number | null; sessions: boolean }) {
  const q = useDbQuery(["diary", year, sessions], () => diary({ year, includeSessions: sessions }));
  const rows = useMemo(() => (q.data ?? []).filter((e) => sessions || e.kind === "finished" || e.kind === "dnf"), [q.data, sessions]);
  if (q.data && !rows.length) return <Empty>Nothing logged yet. Finish a book and it appears here.</Empty>;
  let prevMonth = "";
  return (
    <table className="w-full border-collapse text-left">
      <thead>
        <tr className="label border-b border-line text-[10.5px]">
          <th className="w-[72px] py-2 font-semibold">Month</th>
          <th className="w-10 font-semibold">Day</th>
          <th className="font-semibold">Book</th>
          <th className="hidden w-[96px] font-semibold sm:table-cell">Rating</th>
          <th className="w-8 text-center font-semibold" title="Favourite">♥</th>
          <th className="hidden w-8 text-center font-semibold sm:table-cell" title="Re-read">↻</th>
          <th className="hidden w-8 text-center font-semibold sm:table-cell" title="Review">✎</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((e, i) => {
          const monthKey = !e.date || e.precision === "unknown" ? "?" : e.precision === "year" ? e.date.slice(0, 4) : e.date.slice(0, 7);
          const showMonth = monthKey !== prevMonth;
          prevMonth = monthKey;
          const muted = e.kind !== "finished";
          return (
            <tr key={i} className={cn("group border-b border-line hover:bg-hover/40", showMonth && i > 0 && "border-t border-t-line-strong")}>
              <td className="align-top">
                {showMonth && (
                  <div className="my-2.5 w-[56px] rounded-[3px] bg-elev-2 py-1 text-center leading-tight">
                    {monthKey === "?" ? (
                      <span className="text-[11px] text-faint">Undated</span>
                    ) : monthKey.length === 4 ? (
                      <span className="tabular text-[13px] font-semibold text-soft">{monthKey}</span>
                    ) : (
                      <>
                        <div className="text-[10.5px] font-semibold uppercase text-faint">{monthName(Number(monthKey.slice(5, 7)), true)}</div>
                        <div className="tabular text-[13px] font-semibold text-soft">{monthKey.slice(0, 4)}</div>
                      </>
                    )}
                  </div>
                )}
              </td>
              <td className="tabular align-middle text-[18px] font-semibold text-muted">{e.precision === "day" && e.date ? Number(e.date.slice(8, 10)) : ""}</td>
              <td className="py-2">
                <div className="flex items-center gap-3">
                  <Link to={`/book/${e.work_id}`} className={cn("poster w-8 shrink-0", e.kind === "session" && "opacity-60")}>
                    <Cover coverId={e.primary_cover_id} title={e.title} size="S" />
                  </Link>
                  <div className="min-w-0">
                    <Link to={`/book/${e.work_id}`} className={cn("block truncate text-[14px] font-semibold hover:text-accent-strong", muted ? "text-muted" : "text-ink")}>
                      {e.title}
                    </Link>
                    <div className="truncate text-[11.5px] text-faint">
                      {e.kind !== "finished" && <span className={cn("mr-1.5", e.kind === "dnf" && "text-danger")}>{KIND_LABEL[e.kind]}</span>}
                      {e.kind === "session" ? [e.pages && `${e.pages} pages`, e.minutes && `${e.minutes} min`].filter(Boolean).join(" · ") : firstAuthor(e.authors)}
                    </div>
                  </div>
                </div>
              </td>
              <td className="hidden sm:table-cell">{e.kind === "finished" && <Stars value={e.rating} size={11} />}</td>
              <td className="text-center">{e.kind === "finished" && e.liked ? <Heart size={11} className="inline fill-danger text-danger" /> : null}</td>
              <td className="hidden text-center sm:table-cell">{e.reread > 0 ? <RotateCcw size={11} className="inline text-muted" /> : null}</td>
              <td className="hidden text-center sm:table-cell">
                {e.has_review > 0 && e.kind === "finished" ? (
                  <Link to={`/book/${e.work_id}`} aria-label="Read review">
                    <MessageSquareText size={12} className="inline text-muted hover:text-ink" />
                  </Link>
                ) : null}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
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
