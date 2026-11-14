import { Download } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { Cover, Stars } from "../components/book";
import { Button, Empty, Select } from "../components/ui";
import { firstAuthor, fmtDate, fmtNum, monthName } from "../lib/format";
import { useDbQuery } from "../lib/hooks";
import { saveFile } from "../lib/platform";
import { readingYears, wrapped, type Wrapped as W } from "../lib/repo/stats";

/** Slides render at a fixed 1080×1350 (4:5) design size and are scaled to fit the page. */
const SW = 1080;
const SH = 1350;

export default function Wrapped() {
  const year = Number(useParams().year);
  const nav = useNavigate();
  const years = useDbQuery(["reading-years"], readingYears);
  const q = useDbQuery(["wrapped", year], () => wrapped(year));
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  const [busy, setBusy] = useState(false);

  const capture = async (el: HTMLElement) => {
    const { toPng } = await import("html-to-image");
    return toPng(el, { width: SW, height: SH, pixelRatio: 1, style: { transform: "none" }, cacheBust: false, backgroundColor: "#14181C" });
  };
  const exportPng = async () => {
    setBusy(true);
    try {
      const els = refs.current.filter(Boolean) as HTMLElement[];
      for (let i = 0; i < els.length; i++) {
        const data = await capture(els[i]);
        const saved = await saveFile(`bookmarked-${year}-${i + 1}.png`, { base64: data.split(",")[1] }, [{ name: "PNG image", extensions: ["png"] }]);
        if (!saved) break;
      }
    } catch (e) {
      toast.error(`Export failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const exportPdf = async () => {
    setBusy(true);
    try {
      const { jsPDF } = await import("jspdf");
      const pdf = new jsPDF({ orientation: "portrait", unit: "px", format: [SW, SH], hotfixes: ["px_scaling"] });
      const els = refs.current.filter(Boolean) as HTMLElement[];
      for (let i = 0; i < els.length; i++) {
        if (i) pdf.addPage([SW, SH], "portrait");
        pdf.addImage(await capture(els[i]), "PNG", 0, 0, SW, SH);
      }
      const b64 = pdf.output("datauristring").split(",")[1];
      const saved = await saveFile(`bookmarked-${year}-in-review.pdf`, { base64: b64 }, [{ name: "PDF", extensions: ["pdf"] }]);
      if (saved) toast(`Saved ${saved.split("/").pop()}`);
    } catch (e) {
      toast.error(`Export failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  if (q.data && q.data.stats.books === 0) return <Empty>No finished books recorded in {year}.</Empty>;
  const w = q.data;

  return (
    <div className="fade-in">
      <div className="mb-8 flex items-center gap-3 border-b border-line pb-5">
        <Link to="/stats" className="label hover:text-ink">
          ← Statistics
        </Link>
        <Select aria-label="Year" value={year} onChange={(y) => nav(`/wrapped/${y}`)} options={(years.data ?? [year]).map((y) => ({ value: y, label: String(y) }))} className="ml-4" />
        <div className="ml-auto flex gap-2">
          <Button onClick={exportPng} disabled={busy || !w}>
            <Download size={14} /> PNG pages
          </Button>
          <Button variant="primary" onClick={exportPdf} disabled={busy || !w}>
            <Download size={14} /> PDF
          </Button>
        </div>
      </div>
      {w && (
        <div className="flex flex-col items-center gap-10">
          {slides(w).map((s, i) => (
            <Scaled key={i}>
              <div ref={(el) => void (refs.current[i] = el)} style={{ width: SW, height: SH }} className="relative overflow-hidden bg-[#14181C] text-[#F1F1F1]">
                {s}
                <div className="absolute bottom-12 left-16 right-16 flex justify-between text-[18px] uppercase tracking-[0.2em] text-[#6b7680]">
                  <span className="font-serif normal-case italic tracking-normal">Bookmarked</span>
                  <span>
                    {w.year} · {i + 1}/{slides(w).length}
                  </span>
                </div>
              </div>
            </Scaled>
          ))}
        </div>
      )}
    </div>
  );
}

function Scaled({ children }: { children: ReactNode }) {
  const scale = 560 / SW;
  return (
    <div style={{ width: SW * scale, height: SH * scale }} className="shrink-0 overflow-hidden rounded-xs shadow-2xl shadow-black/40">
      <div style={{ transform: `scale(${scale})`, transformOrigin: "top left" }}>{children}</div>
    </div>
  );
}

const Eyebrow = ({ children }: { children: ReactNode }) => <div className="text-[22px] font-semibold uppercase tracking-[0.22em] text-[#16A085]">{children}</div>;
const Big = ({ children, size = 150 }: { children: ReactNode; size?: number }) => (
  <div className="font-serif font-medium leading-[0.95] tracking-[-0.02em]" style={{ fontSize: size }}>
    {children}
  </div>
);

function slides(w: W): ReactNode[] {
  const s = w.stats;
  const out: ReactNode[] = [];

  out.push(
    <div className="flex h-full flex-col px-16 pt-24">
      <Eyebrow>A year in reading</Eyebrow>
      <Big size={300}>{w.year}</Big>
      <div className="mt-auto mb-40 grid grid-cols-6 gap-4 opacity-90">
        {w.covers.slice(0, 18).map((c) => (
          <Cover key={c.work_id} coverId={c.primary_cover_id} title="" size="M" />
        ))}
      </div>
    </div>,
  );

  out.push(
    <div className="flex h-full flex-col justify-center px-16">
      <Eyebrow>The count</Eyebrow>
      <Big size={220}>{s.books}</Big>
      <div className="mt-2 font-serif text-[56px] text-[#c9cfd5]">{s.books === 1 ? "book finished" : "books finished"}</div>
      <div className="mt-20 h-px bg-[#2a323b]" />
      <Big size={140}>{fmtNum(s.pages)}</Big>
      <div className="mt-2 font-serif text-[44px] text-[#c9cfd5]">pages turned</div>
      <div className="mt-10 text-[26px] text-[#9aa4ae]">
        About {s.avg_per_month} books a month{s.missing_pages ? ` · ${s.missing_pages} without page counts excluded` : ""}
      </div>
    </div>,
  );

  if (w.favourite) {
    out.push(
      <div className="flex h-full flex-col px-16 pt-24">
        <Eyebrow>Book of the year</Eyebrow>
        <div className="mt-12 flex gap-14">
          <div className="w-[420px] shrink-0">
            <Cover coverId={w.favourite.primary_cover_id} title={w.favourite.title} author={firstAuthor(w.favourite.authors)} size="L" />
          </div>
          <div className="flex flex-col justify-end pb-6">
            <div className="font-serif text-[76px] leading-[1.02]">{w.favourite.title}</div>
            <div className="mt-5 text-[32px] text-[#9aa4ae]">{firstAuthor(w.favourite.authors)}</div>
            {w.favourite.rating != null && <Stars value={w.favourite.rating} size={44} className="mt-8" />}
          </div>
        </div>
      </div>,
    );
  }

  out.push(
    <div className="flex h-full flex-col justify-center gap-24 px-16">
      {w.most_read_author && (
        <div>
          <Eyebrow>Most read</Eyebrow>
          <Big size={110}>{w.most_read_author.name}</Big>
          <div className="mt-4 text-[30px] text-[#9aa4ae]">
            {w.most_read_author.n} {w.most_read_author.n === 1 ? "book" : "books"}
          </div>
        </div>
      )}
      {w.highest_rated_author && (
        <div>
          <Eyebrow>Highest rated</Eyebrow>
          <Big size={96}>{w.highest_rated_author.name}</Big>
          <div className="mt-4 text-[30px] text-[#9aa4ae]">
            {w.highest_rated_author.avg.toFixed(2)} average across {w.highest_rated_author.n} books
          </div>
        </div>
      )}
      {s.top_genres[0] && (
        <div>
          <Eyebrow>Favourite genre</Eyebrow>
          <Big size={96}>{s.top_genres[0].name}</Big>
        </div>
      )}
    </div>,
  );

  const max = Math.max(1, ...s.months.map((m) => m.books));
  out.push(
    <div className="flex h-full flex-col px-16 pt-24">
      <Eyebrow>Month by month</Eyebrow>
      <div className="mt-6 font-serif text-[56px] leading-tight text-[#c9cfd5]">
        {busiest(s.months)}
        {s.avg_rating ? <> Average rating <span className="text-[#F1F1F1]">{s.avg_rating.toFixed(2)}</span>.</> : null}
      </div>
      <div className="mt-auto mb-44 flex h-[520px] items-end gap-5">
        {s.months.map((m) => (
          <div key={m.month} className="flex flex-1 flex-col items-center justify-end gap-4">
            <div className="text-[24px] tabular-nums text-[#c9cfd5]">{m.books || ""}</div>
            <div className="w-full rounded-t-[6px] bg-[#16A085]" style={{ height: `${(m.books / max) * 400}px`, minHeight: m.books ? 6 : 0 }} />
            <div className="h-px w-full bg-[#3a444f]" />
            <div className="text-[20px] uppercase tracking-[0.1em] text-[#6b7680]">{monthName(m.month, true)[0]}</div>
          </div>
        ))}
      </div>
    </div>,
  );

  const highlights: [string, ReactNode][] = [];
  if (w.longest) highlights.push(["Longest", <>{w.longest.title} <span className="text-[#9aa4ae]">· {fmtNum(w.longest.pages)} pages</span></>]);
  if (w.fastest) highlights.push(["Fastest", <>{w.fastest.title} <span className="text-[#9aa4ae]">· {w.fastest.days} {w.fastest.days === 1 ? "day" : "days"}</span></>]);
  if (w.first_book) highlights.push(["First of the year", <>{w.first_book.title} <span className="text-[#9aa4ae]">· {fmtDate(w.first_book.date)}</span></>]);
  if (w.last_book && w.last_book.work_id !== w.first_book?.work_id) highlights.push(["Most recent", <>{w.last_book.title} <span className="text-[#9aa4ae]">· {fmtDate(w.last_book.date)}</span></>]);
  if (w.dist.streak.longest > 1) highlights.push(["Longest streak", <>{w.dist.streak.longest} days in a row</>]);
  if (highlights.length) {
    out.push(
      <div className="flex h-full flex-col justify-center px-16">
        <Eyebrow>Highlights</Eyebrow>
        <dl className="mt-10">
          {highlights.map(([k, v]) => (
            <div key={k} className="border-t border-[#2a323b] py-9">
              <dt className="text-[20px] font-semibold uppercase tracking-[0.18em] text-[#6b7680]">{k}</dt>
              <dd className="mt-3 font-serif text-[48px] leading-tight">{v}</dd>
            </div>
          ))}
        </dl>
      </div>,
    );
  }
  return out;
}

function busiest(months: { month: number; books: number }[]): string {
  const top = [...months].sort((a, b) => b.books - a.books)[0];
  if (!top || !top.books) return "Finishes without a recorded month aren't charted.";
  return `${monthName(top.month)} was your biggest month, with ${top.books} ${top.books === 1 ? "book" : "books"}.`;
}
