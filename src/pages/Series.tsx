import { Check } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Cover, Stars } from "../components/book";
import { cn, Empty, Progress, Tabs } from "../components/ui";
import { firstAuthor } from "../lib/format";
import { useDbQuery } from "../lib/hooks";
import { getSeries } from "../lib/repo/catalogue";
import { STATUS_LABEL } from "../lib/types";

export default function Series() {
  const id = Number(useParams().id);
  const s = useDbQuery(["series", id], () => getSeries(id));
  const hasReadingOrder = !!s.data?.works.some((w) => w.reading_order != null);
  const [order, setOrder] = useState<"reading" | "publication">("reading");
  const works = useMemo(() => {
    const list = [...(s.data?.works ?? [])];
    if (order === "publication" || !hasReadingOrder) list.sort((a, b) => (a.publication_order ?? 999) - (b.publication_order ?? 999));
    return list;
  }, [s.data, order, hasReadingOrder]);

  if (s.isLoading) return null;
  if (!s.data) return <Empty>Series not found.</Empty>;
  const d = s.data;
  return (
    <div className="fade-in">
      <header className="border-b border-line pb-6 pt-4">
        <div className="label mb-3">Series</div>
        <h1 className="display text-[48px]">{d.name}</h1>
        <div className="mt-2 text-[14px] text-muted">
          {d.authors.map((a, i) => (
            <span key={a.id}>
              <Link to={`/author/${a.id}`} className="text-soft hover:text-ink hover:underline">
                {a.name}
              </Link>
              {i < d.authors.length - 1 ? ", " : ""}
            </span>
          ))}
          {d.description && <span className="text-faint"> · {d.description}</span>}
        </div>
        <div className="mt-6 max-w-[520px]">
          <p className="font-serif text-[19px] text-soft">
            <span className="text-ink">{d.read}</span> of {d.works.length} read
            <span className="text-muted"> · {Math.round(d.completion * 100)}% complete</span>
          </p>
          <Progress value={d.completion * 100} className="mt-2" />
        </div>
      </header>

      <Tabs
        className="mt-6"
        value={hasReadingOrder ? order : "publication"}
        onChange={setOrder}
        items={hasReadingOrder ? [{ value: "reading", label: "Reading order" }, { value: "publication", label: "Publication order" }] : [{ value: "publication", label: "Publication order" }]}
      />
      {!hasReadingOrder && <p className="mt-3 text-[12px] text-faint">No reading order is recorded for this series; showing publication order.</p>}

      <ol className="mt-2">
        {works.map((w, i) => {
          const n = order === "reading" && hasReadingOrder ? w.reading_order : w.publication_order;
          return (
            <li key={w.id} className="flex items-center gap-5 border-b border-line py-4">
              <span className="tabular w-10 text-right font-serif text-[26px] text-faint">{n != null ? (Number.isInteger(n) ? n : n.toFixed(1)) : i + 1}</span>
              <Link to={`/book/${w.id}`} className="w-14 shrink-0 cover-hover">
                <Cover coverId={w.primary_cover_id} title={w.title} author={firstAuthor(w.authors)} size="S" />
              </Link>
              <div className="min-w-0 flex-1">
                <Link to={`/book/${w.id}`} className="block truncate font-serif text-[19px] text-ink hover:underline">
                  {w.title}
                </Link>
                <div className="text-[12.5px] text-muted">
                  {firstAuthor(w.authors)}
                  {w.first_publish_year ? ` · ${w.first_publish_year}` : ""}
                </div>
              </div>
              <Stars value={w.rating} size={11} />
              <span className={cn("w-28 text-right text-[12px]", w.reading_status === "read" ? "text-accent" : "text-faint")}>
                {w.reading_status === "read" && <Check size={12} className="mr-1 inline" />}
                {w.reading_status ? STATUS_LABEL[w.reading_status] : "Not started"}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="mt-6 text-[11.5px] text-faint">Series membership and order from Wikidata (P179, P1545).</p>
    </div>
  );
}
