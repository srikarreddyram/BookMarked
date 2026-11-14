import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

/**
 * Single-series bar chart. One hue (accent), no legend (the section title names
 * the series), recessive grid and axes, 4px rounded data-ends, per-bar hover tooltip.
 */
export function Bars<T extends Record<string, unknown>>({
  data,
  x,
  y,
  height = 200,
  format = (v) => String(v),
  xFormat,
  unit,
  tableLabel,
}: {
  data: T[];
  x: keyof T & string;
  y: keyof T & string;
  height?: number;
  format?: (v: number) => string;
  xFormat?: (v: T[keyof T]) => string;
  unit: string;
  tableLabel: string;
}) {
  return (
    <figure>
      <div style={{ height }} aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: -18 }} barCategoryGap="22%">
            <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="0" />
            <XAxis
              dataKey={x as never}
              tickLine={false}
              axisLine={{ stroke: "var(--line-strong)" }}
              tick={{ fill: "var(--text-faint)", fontSize: 11 }}
              tickFormatter={xFormat as never}
              interval="preserveStartEnd"
            />
            <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: "var(--text-faint)", fontSize: 11 }} width={52} tickFormatter={(v: number) => (v >= 1000 ? `${Math.round(v / 100) / 10}k` : String(v))} />
            <Tooltip
              cursor={{ fill: "var(--bg-hover)" }}
              content={({ active, payload, label }) =>
                active && payload?.length ? (
                  <div className="rounded-sm border border-line bg-elev-2 px-2.5 py-1.5 text-[12px] shadow-lg shadow-black/30">
                    <div className="text-muted">{xFormat ? xFormat(label as T[keyof T]) : String(label)}</div>
                    <div className="tabular text-ink">
                      {format(Number(payload[0].value))} {unit}
                    </div>
                  </div>
                ) : null
              }
            />
            <Bar dataKey={y as never} fill="var(--accent)" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <details className="mt-1">
        <summary className="cursor-pointer text-[11px] text-faint hover:text-muted">Table view</summary>
        <table className="mt-2 text-[12px]">
          <caption className="sr-only">{tableLabel}</caption>
          <tbody>
            {data.map((d, i) => (
              <tr key={i} className="border-b border-line">
                <td className="py-1 pr-6 text-muted">{xFormat ? xFormat(d[x]) : String(d[x])}</td>
                <td className="tabular text-soft">{format(Number(d[y]))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

/** Ranked typographic list with a thin magnitude rule. Used instead of pie charts. */
export function RankList({ items, unit, link }: { items: { id?: number; name: string; n: number }[]; unit: string; link?: (id: number) => string }) {
  const max = Math.max(1, ...items.map((i) => i.n));
  return (
    <ol>
      {items.map((it, i) => (
        <li key={i} className="grid grid-cols-[22px_minmax(0,1fr)_40px] items-center gap-3 border-b border-line py-2">
          <span className="tabular font-serif text-[15px] text-faint">{i + 1}</span>
          <div className="min-w-0">
            {link && it.id ? (
              <a href={`#${link(it.id)}`} className="block truncate text-[13.5px] text-soft hover:text-ink">
                {it.name}
              </a>
            ) : (
              <span className="block truncate text-[13.5px] text-soft">{it.name}</span>
            )}
            <div className="mt-1 h-[2px] bg-line">
              <div className="h-full bg-accent/70" style={{ width: `${(it.n / max) * 100}%` }} />
            </div>
          </div>
          <span className="tabular text-right text-[12px] text-muted" title={`${it.n} ${unit}`}>
            {it.n}
          </span>
        </li>
      ))}
    </ol>
  );
}
