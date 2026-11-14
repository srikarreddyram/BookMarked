import { Link } from "react-router-dom";
import { useState } from "react";
import { Bars, RankList } from "../components/charts";
import { Heatmap } from "../components/heatmap";
import { activitySince } from "../lib/repo/diary";
import { Empty, PageHeader, Section, Select } from "../components/ui";
import { fmtNum, monthName } from "../lib/format";
import { useDbQuery } from "../lib/hooks";
import { booksPerYear, distributions, generalStats, readingYears, yearStats } from "../lib/repo/stats";

export default function Stats() {
  const years = useDbQuery(["reading-years"], readingYears);
  const [year, setYear] = useState<number | 0>(0);
  const g = useDbQuery(["general-stats"], generalStats);
  const perYear = useDbQuery(["books-per-year"], booksPerYear);
  const y = useDbQuery(["year-stats", year], () => yearStats(year), !!year);
  const dist = useDbQuery(["distributions", year], () => distributions(year || null));

  if (g.data && g.data.books_read === 0)
    return (
      <div className="fade-in">
        <PageHeader title="Statistics" />
        <Empty>Statistics are calculated from what you record. Finish a book and they begin.</Empty>
      </div>
    );

  return (
    <div className="fade-in">
      <PageHeader title="Statistics" sub="Calculated only from what you've recorded. Nothing is estimated.">
        <Select
          aria-label="Period"
          value={year}
          onChange={setYear}
          options={[{ value: 0, label: "All time" }, ...(years.data ?? []).map((v) => ({ value: v, label: String(v) }))]}
        />
        {!!year && (
          <Link to={`/wrapped/${year}`} className="inline-flex h-8 items-center rounded-sm border border-line-strong px-3.5 text-[13px] text-soft hover:text-ink">
            {year} in review
          </Link>
        )}
      </PageHeader>

      {g.data && !year && (
        <p className="prose-literary mb-12 max-w-[820px] text-[21px] leading-[1.55]">
          You've finished <strong>{fmtNum(g.data.books_read)} books</strong> and <strong>{fmtNum(g.data.pages_read)} pages</strong>, by{" "}
          <strong>{g.data.authors_read} authors</strong>
          {g.data.series_completed ? (
            <>
              , and completed <strong>{g.data.series_completed} series</strong>
            </>
          ) : null}
          . {g.data.currently_reading} on the go, {g.data.want_to_read} waiting on the shelf
          {g.data.dnf ? `, ${g.data.dnf} set aside` : ""}.
          {g.data.avg_rating ? (
            <>
              {" "}
              Across {g.data.rated} ratings you average <strong>{g.data.avg_rating.toFixed(2)}</strong>.
            </>
          ) : null}
          {g.data.reads_missing_pages ? <span className="block pt-2 font-sans text-[12px] text-faint">{g.data.reads_missing_pages} finished books have no page count and are left out of page totals.</span> : null}
        </p>
      )}

      {y.data && !!year && (
        <p className="prose-literary mb-12 max-w-[820px] text-[21px] leading-[1.55]">
          In {year} you finished <strong>{y.data.books} books</strong> and <strong>{fmtNum(y.data.pages)} pages</strong>, about{" "}
          {y.data.avg_per_month} a month.
          {y.data.avg_rating ? (
            <>
              {" "}
              Your average rating was <strong>{y.data.avg_rating.toFixed(2)}</strong>.
            </>
          ) : null}
          {y.data.without_month ? <span className="block pt-2 font-sans text-[12px] text-faint">{y.data.without_month} reads have only a year recorded; they count in the total but not in the monthly chart.</span> : null}
        </p>
      )}

      {!!year && <YearHeatmap year={year} />}

      <div className="grid grid-cols-1 gap-x-14 lg:grid-cols-2">
        {year && y.data ? (
          <>
            <Section title="Books per month">
              <Bars data={y.data.months} x="month" y="books" unit="books" xFormat={(m) => monthName(Number(m), true)} tableLabel={`Books finished per month in ${year}`} />
            </Section>
            <Section title="Pages per month">
              <Bars data={y.data.months} x="month" y="pages" unit="pages" format={fmtNum} xFormat={(m) => monthName(Number(m), true)} tableLabel={`Pages per month in ${year}`} />
            </Section>
          </>
        ) : (
          <>
            <Section title="Books per year">
              {perYear.data && <Bars data={perYear.data} x="year" y="books" unit="books" tableLabel="Books finished per year" />}
            </Section>
            <Section title="Pages per year">
              {perYear.data && <Bars data={perYear.data} x="year" y="pages" unit="pages" format={fmtNum} tableLabel="Pages per year" />}
            </Section>
          </>
        )}
        <Section title="Your ratings">
          {dist.data && dist.data.ratings.length ? (
            <Bars data={dist.data.ratings} x="rating" y="n" unit="books" xFormat={(r) => `${Number(r).toFixed(1)}★`} tableLabel="Rating distribution" />
          ) : (
            <Empty>No ratings yet.</Empty>
          )}
        </Section>
        <Section title="Publication decade">
          {dist.data && dist.data.decades.length ? (
            <Bars data={dist.data.decades} x="decade" y="n" unit="books" xFormat={(d) => `${d}s`} tableLabel="Books by publication decade" />
          ) : (
            <Empty>No data.</Empty>
          )}
        </Section>
        <Section title="Most-read authors">
          <RankList items={(year ? y.data?.top_authors : dist.data?.authors) ?? []} unit="books" link={(id) => `/author/${id}`} />
        </Section>
        <Section title="Most-read genres" note="Open Library subject headings">
          <RankList items={(year ? y.data?.top_genres : dist.data?.genres) ?? []} unit="books" link={(id) => `/subject/${id}`} />
        </Section>
      </div>

      {dist.data && (
        <Section title="Habits">
          <dl className="grid grid-cols-1 gap-x-14 md:grid-cols-2">
            <Fact label="Reading streak">
              {dist.data.streak.longest ? (
                <>
                  Longest run of <strong>{dist.data.streak.longest} consecutive days</strong>
                  {dist.data.streak.current ? <>; current run {dist.data.streak.current}</> : null}.
                </>
              ) : (
                "Log sessions to build streaks."
              )}
            </Fact>
            <Fact label="Time to finish">
              {dist.data.avg_completion_days != null ? (
                <>
                  <strong>{dist.data.avg_completion_days} days</strong> on average, from {dist.data.completion_sample} reads with exact start and finish dates.
                  {dist.data.fastest && (
                    <>
                      {" "}
                      Fastest:{" "}
                      <Link to={`/book/${dist.data.fastest.work_id}`} className="italic hover:underline">
                        {dist.data.fastest.title}
                      </Link>{" "}
                      in {dist.data.fastest.days} {dist.data.fastest.days === 1 ? "day" : "days"}.
                    </>
                  )}
                </>
              ) : (
                "Needs reads with exact start and finish dates."
              )}
            </Fact>
            <Fact label="Longest books">
              {dist.data.longest.map((b, i) => (
                <span key={b.work_id}>
                  <Link to={`/book/${b.work_id}`} className="italic hover:underline">
                    {b.title}
                  </Link>{" "}
                  <span className="tabular text-muted">({fmtNum(b.pages)})</span>
                  {i < dist.data!.longest.length - 1 ? ", " : ""}
                </span>
              ))}
            </Fact>
            <Fact label="Shortest books">
              {dist.data.shortest.map((b, i) => (
                <span key={b.work_id}>
                  <Link to={`/book/${b.work_id}`} className="italic hover:underline">
                    {b.title}
                  </Link>{" "}
                  <span className="tabular text-muted">({fmtNum(b.pages)})</span>
                  {i < dist.data!.shortest.length - 1 ? ", " : ""}
                </span>
              ))}
            </Fact>
          </dl>
        </Section>
      )}

      {y.data && !!year && y.data.highest_rated.length > 0 && (
        <Section title={`Highest rated in ${year}`}>
          <ol className="columns-1 md:columns-2">
            {y.data.highest_rated.map((b, i) => (
              <li key={b.work_id} className="flex items-baseline gap-3 border-b border-line py-2">
                <span className="tabular w-5 font-serif text-faint">{i + 1}</span>
                <Link to={`/book/${b.work_id}`} className="truncate font-serif text-[16px] text-ink hover:underline">
                  {b.title}
                </Link>
                <span className="tabular ml-auto text-[12px] text-gold">{b.rating.toFixed(1)}</span>
              </li>
            ))}
          </ol>
        </Section>
      )}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="border-b border-line py-4">
      <dt className="label mb-1.5">{label}</dt>
      <dd className="font-serif text-[16.5px] leading-relaxed text-soft [&_strong]:font-semibold [&_strong]:text-ink">{children}</dd>
    </div>
  );
}

function YearHeatmap({ year }: { year: number }) {
  const q = useDbQuery(["activity-year", year], () => activitySince(`${year}-01-01`));
  const now = new Date();
  const end = year < now.getFullYear() ? new Date(year, 11, 31) : now;
  const weeks = Math.ceil((end.getTime() - new Date(year, 0, 1).getTime()) / (7 * 864e5)) + 1;
  return (
    <Section title={`Every reading day of ${year}`}>
      <div className="overflow-x-auto">{q.data && <Heatmap days={q.data.filter((d) => d.date.startsWith(String(year)))} weeks={Math.min(53, weeks)} end={end} />}</div>
    </Section>
  );
}
