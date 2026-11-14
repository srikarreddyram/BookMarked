import { useQuery } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import { useParams } from "react-router-dom";
import { Cover, Stars } from "../components/book";
import { Avatar, EventItem, SocialCover, useOpenBook } from "../components/social";
import { cn, Empty, Section, Tabs } from "../components/ui";
import { fmtDate } from "../lib/format";
import { social } from "../lib/social";
import { RelationButton } from "./Friends";

type Tab = "overview" | "reviews" | "lists" | "activity";

export default function Person() {
  const username = useParams().username!;
  const profile = useQuery({ queryKey: ["social", "profile", username], queryFn: () => social.profile(username) });
  const [tab, setTab] = useState<Tab>("overview");
  if (profile.error) return <Empty>{(profile.error as Error).message}</Empty>;
  const p = profile.data;
  if (!p) return null;
  const year = new Date().getFullYear();
  return (
    <div className="fade-in">
      <header className="flex flex-wrap items-end gap-5 border-b border-line pb-6 pt-6 md:gap-8 md:pb-8 md:pt-10">
        <Avatar name={p.display_name} username={p.username} size={112} />
        <div className="min-w-0 flex-1">
          <div className="label mb-2">Reader</div>
          <h1 className="display text-[32px] leading-[1] md:text-[52px]">{p.display_name}</h1>
          <div className="mt-3 text-[14px] text-muted">
            @{p.username} · joined {fmtDate(p.joined)}
            {p.relation === "self" && <span className="ml-2 text-faint">· this is how your friends see you</span>}
          </div>
          {p.bio && <p className="prose-literary mt-3 max-w-[640px] text-[16px]">{p.bio}</p>}
        </div>
        <RelationButton username={p.username} name={p.display_name} relation={p.relation} />
      </header>

      {!p.visible ? (
        <div className="flex items-center gap-3 py-16 text-[14px] text-muted">
          <Lock size={16} />
          {p.profile_visibility === "private" ? "This profile is private." : `Only ${p.display_name}'s friends can see their reading.`}
        </div>
      ) : (
        <>
          {p.counts && (
            <p className="prose-literary mt-8 max-w-[820px] text-[20px]">
              {p.display_name} has read <strong>{p.counts.read} books</strong>
              {p.counts.read_year ? (
                <>
                  , <strong>{p.counts.read_year}</strong> of them in {year}
                </>
              ) : null}
              . {p.counts.reading} on the go, {p.counts.want} on the want-to-read shelf, {p.counts.reviews} shared {p.counts.reviews === 1 ? "review" : "reviews"}.
            </p>
          )}
          <Tabs
            className="mt-8"
            value={tab}
            onChange={setTab}
            items={[
              { value: "overview", label: "Overview" },
              { value: "reviews", label: "Reviews" },
              { value: "lists", label: "Lists" },
              { value: "activity", label: "Activity" },
            ]}
          />
          <div className="pt-8">
            {tab === "overview" && (
              <>
                {!!p.reading?.length && (
                  <Section title="Reading now">
                    <BookGrid books={p.reading} />
                  </Section>
                )}
                {!!p.favourites?.length && (
                  <Section title="Favourites">
                    <BookGrid books={p.favourites} />
                  </Section>
                )}
                <Section title="Recently read">
                  {p.recent?.length ? <BookGrid books={p.recent} /> : <Empty>Nothing shared yet.</Empty>}
                </Section>
              </>
            )}
            {tab === "reviews" && <Reviews username={username} />}
            {tab === "lists" && <Lists username={username} />}
            {tab === "activity" && <Activity username={username} />}
          </div>
        </>
      )}
    </div>
  );
}

function BookGrid({ books }: { books: { book_key: string; title: string; author: string | null; cover_id: number | null; rating: number | null }[] }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(122px,1fr))] gap-x-6 gap-y-7">
      {books.map((b) => (
        <SocialCover key={b.book_key} book={b} />
      ))}
    </div>
  );
}

function Reviews({ username }: { username: string }) {
  const q = useQuery({ queryKey: ["social", "reviews", username], queryFn: () => social.reviews(username) });
  const open = useOpenBook();
  const [reveal, setReveal] = useState<Set<string>>(new Set());
  if (q.data && !q.data.length) return <Empty>No reviews shared with you.</Empty>;
  return (
    <div className="max-w-[820px]">
      {q.data?.map((r) => (
        <article key={r.client_id} className="flex gap-6 border-b border-line py-7">
          <button onClick={() => open(r.book_key, r.book_title)} className="w-20 shrink-0 self-start">
            <Cover coverId={r.cover_id} title={r.book_title} author={r.book_author} />
          </button>
          <div className="min-w-0 flex-1">
            <button onClick={() => open(r.book_key, r.book_title)} className="font-serif text-[21px] text-ink hover:underline">
              {r.book_title}
            </button>
            <div className="mt-1 flex items-center gap-3 text-[12px] text-faint">
              <span>{r.book_author}</span>
              <Stars value={r.rating} size={11} />
              <span>{fmtDate(r.review_date)}</span>
              {r.spoilers ? <span className="text-danger">Spoilers</span> : null}
            </div>
            {r.title && <h3 className="mt-3 font-serif text-[18px] text-soft">{r.title}</h3>}
            <div
              className={cn("prose-literary mt-2 text-[16px]", r.spoilers && !reveal.has(r.client_id) && "spoiler")}
              onClick={() => setReveal(new Set(reveal).add(r.client_id))}
            >
              <ReactMarkdown>{r.body}</ReactMarkdown>
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}

function Lists({ username }: { username: string }) {
  const q = useQuery({ queryKey: ["social", "lists", username], queryFn: () => social.lists(username) });
  if (q.data && !q.data.length) return <Empty>No lists shared with you.</Empty>;
  return (
    <div>
      {q.data?.map((l) => (
        <Section key={l.client_id} title={l.name} note={`${l.items.length} books${l.ranked ? " · ranked" : ""}`}>
          {l.description && <p className="prose-literary -mt-1 mb-5 max-w-[720px] text-[15.5px]">{l.description}</p>}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-x-5 gap-y-6">
            {l.items.map((it, i) => (
              <div key={it.book_key + i} className="relative">
                {!!l.ranked && <span className="tabular absolute -left-1 -top-2 z-10 rounded-full bg-bg px-1.5 font-serif text-[13px] text-muted ring-1 ring-line">{i + 1}</span>}
                <SocialCover book={{ ...it, rating: null }} />
              </div>
            ))}
          </div>
        </Section>
      ))}
    </div>
  );
}

function Activity({ username }: { username: string }) {
  const q = useQuery({ queryKey: ["social", "activity", username], queryFn: () => social.activity(username) });
  if (q.data && !q.data.events.length) return <Empty>No shared activity.</Empty>;
  return <ul className="max-w-[760px]">{q.data?.events.map((e) => <EventItem key={e.id} e={e} showUser={false} />)}</ul>;
}
