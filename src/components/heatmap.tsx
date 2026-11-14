import { useMemo } from "react";
import { monthName } from "../lib/format";
import type { ActivityDay } from "../lib/repo/diary";

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Calendar heatmap of reading activity. One hue (accent), four steps by pages
 * read; a finished book always shows at full strength. Weeks run Monday-first.
 */
export function Heatmap({ days, weeks = 26, end = new Date() }: { days: ActivityDay[]; weeks?: number; end?: Date }) {
  const byDate = useMemo(() => new Map(days.map((d) => [d.date, d])), [days]);
  const cols = useMemo(() => {
    const last = new Date(end.getFullYear(), end.getMonth(), end.getDate());
    const start = new Date(last);
    start.setDate(start.getDate() - ((last.getDay() + 6) % 7) - (weeks - 1) * 7);
    const out: { date: Date; key: string }[][] = [];
    for (let w = 0; w < weeks; w++) {
      const col = [];
      for (let i = 0; i < 7; i++) {
        const d = new Date(start);
        d.setDate(start.getDate() + w * 7 + i);
        col.push({ date: d, key: iso(d) });
      }
      out.push(col);
    }
    return out;
  }, [weeks, end]);
  const todayKey = iso(end);
  const level = (a?: ActivityDay) => (!a ? 0 : a.finished ? 4 : a.pages >= 60 ? 3 : a.pages >= 25 ? 2 : 1);
  const FILL = ["var(--line)", "color-mix(in srgb, var(--accent) 35%, var(--line))", "color-mix(in srgb, var(--accent) 60%, var(--line))", "color-mix(in srgb, var(--accent) 85%, var(--line))", "var(--accent-strong)"];
  return (
    <figure>
      <div className="flex gap-[3px]" role="img" aria-label={`Reading activity over the last ${weeks} weeks`}>
        {cols.map((col, ci) => (
          <div key={ci} className="flex flex-col gap-[3px]">
            <div className="h-4 text-[10px] text-faint">{col[0].date.getDate() <= 7 ? monthName(col[0].date.getMonth() + 1, true) : ""}</div>
            {col.map(({ key }) => {
              const a = byDate.get(key);
              const future = key > todayKey;
              return (
                <div
                  key={key}
                  title={future ? "" : `${key}${a ? ` · ${a.pages} pages${a.finished ? ` · finished ${a.finished}` : ""}` : " · no reading logged"}`}
                  className="h-[13px] w-[13px] rounded-[2px]"
                  style={{ background: future ? "transparent" : FILL[level(a)] }}
                />
              );
            })}
          </div>
        ))}
      </div>
      <figcaption className="mt-2 flex items-center gap-2 text-[11px] text-faint">
        Less
        {FILL.map((f, i) => (
          <span key={i} className="h-[10px] w-[10px] rounded-[2px]" style={{ background: f }} />
        ))}
        More · brightest days mark a finished book
      </figcaption>
    </figure>
  );
}
