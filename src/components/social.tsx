import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { fmtRelative } from "../lib/format";
import { workIdForKey, type FeedEvent, type SocialBook } from "../lib/social";
import { Cover, Stars } from "./book";
import { cn } from "./ui";

const TONES = ["#2f6f62", "#7a3e2e", "#3d4f7a", "#6b4a7a", "#7a6a2e", "#2e5f7a", "#7a2e4f", "#4a6b3d"];

export function Avatar({ name, username, size = 36, className }: { name: string; username: string; size?: number; className?: string }) {
  const h = [...username].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join("") || username[0]?.toUpperCase();
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full font-serif text-[#f3ede2] ring-1 ring-white/10", className)}
      style={{ width: size, height: size, background: TONES[h % TONES.length], fontSize: size * 0.4 }}
      aria-hidden
    >
      {initials}
    </span>
  );
}

/** Opens the local copy of a shared book (every install has the same catalogue). */
export function useOpenBook() {
  const nav = useNavigate();
  return async (key: string | null, title?: string | null) => {
    if (!key) return;
    const id = await workIdForKey(key);
    if (id) nav(`/book/${id}`);
    else toast(`“${title ?? "This book"}” isn't in your catalogue.`);
  };
}

export function SocialCover({ book, className }: { book: Pick<SocialBook, "book_key" | "title" | "author" | "cover_id"> & { rating?: number | null }; className?: string }) {
  const open = useOpenBook();
  return (
    <button onClick={() => open(book.book_key, book.title)} className={cn("group block w-full text-left", className)} title={book.title}>
      <div className="cover-hover">
        <Cover coverId={book.cover_id} title={book.title} author={book.author} />
      </div>
      <div className="mt-2 line-clamp-2 font-serif text-[14px] leading-snug text-ink">{book.title}</div>
      <div className="flex h-4 items-center gap-2 text-[11.5px] text-muted">
        {book.rating != null ? <Stars value={book.rating} size={10} /> : <span className="truncate">{book.author}</span>}
      </div>
    </button>
  );
}

const VERB: Record<FeedEvent["kind"], string> = {
  joined: "joined Bookmarked",
  started: "started reading",
  finished: "finished",
  rated: "rated",
  reviewed: "reviewed",
  listed: "made a list",
  abandoned: "set aside",
};

export function EventItem({ e, showUser = true }: { e: FeedEvent; showUser?: boolean }) {
  const open = useOpenBook();
  const hasBook = !!e.book_key;
  return (
    <li className="flex gap-4 border-b border-line py-5">
      {showUser && (
        <Link to={`/people/${e.user.username}`} className="pt-0.5">
          <Avatar name={e.user.display_name} username={e.user.username} size={38} />
        </Link>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-[14px] leading-relaxed text-soft">
          {showUser && (
            <Link to={`/people/${e.user.username}`} className="font-medium text-ink hover:underline">
              {e.user.display_name}
            </Link>
          )}{" "}
          {VERB[e.kind]}{" "}
          {hasBook && (
            <button onClick={() => open(e.book_key, e.title)} className="font-serif text-[15.5px] italic text-ink hover:underline">
              {e.title}
            </button>
          )}
          {e.kind === "listed" && <span className="font-serif text-[15.5px] italic text-ink">“{e.title}”</span>}
          {e.kind === "joined" && typeof e.detail === "object" && e.detail && (
            <span className="text-muted">
              {" "}
              with {e.detail.books} books, {e.detail.read} read
            </span>
          )}
          {e.kind === "listed" && typeof e.detail === "string" && <span className="text-muted"> · {e.detail} books</span>}
        </p>
        <div className="mt-1 flex items-center gap-3 text-[12px] text-faint">
          {e.author && <span>{e.author}</span>}
          {e.rating != null && (e.kind === "finished" || e.kind === "rated" || e.kind === "reviewed") && <Stars value={e.rating} size={11} />}
          <span>{fmtRelative(e.at)}</span>
        </div>
      </div>
      {hasBook && (
        <button onClick={() => open(e.book_key, e.title)} className="w-12 shrink-0">
          <Cover coverId={e.cover_id} title={e.title ?? ""} author={e.author} size="S" />
        </button>
      )}
    </li>
  );
}
