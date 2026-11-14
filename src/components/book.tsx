import * as ContextMenu from "@radix-ui/react-context-menu";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { useVirtualizer } from "@tanstack/react-virtual";
import { BookCheck, BookmarkPlus, Check, ChevronLeft, ChevronRight, Heart, Library, ListPlus, MoreHorizontal, Plus, Star } from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { firstAuthor } from "../lib/format";
import { useDbMutation, useDbQuery } from "../lib/hooks";
import { coverUrl, portraitUrls, type CoverSize } from "../lib/platform";
import {
  addToLibrary, createShelf, getPersonalBook, rateWork, removeFromLibrary, setFavourite, setShelf, setStatus, shelves, shelvesFor,
} from "../lib/repo/library";
import { addToList, createList, lists, listsContaining, removeFromList } from "../lib/repo/lists";
import { STATUS_LABEL, type ReadingStatus, type WorkCard } from "../lib/types";
import { cn, Confirm, MENU_CLASS, MENU_ITEM } from "./ui";

// ───────────── Cover ─────────────

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/**
 * A book cover. Rounded, softly lifted, hairline-edged. Serves Open Library's
 * large image on high-density screens so covers stay crisp. While loading it
 * shows a quiet shimmer; a designed generative cover appears only when there
 * is no image at all.
 */
export function Cover({
  coverId,
  title,
  author,
  size = "M",
  className,
  rounded = true,
}: {
  coverId: number | null | undefined;
  title: string;
  author?: string | null;
  size?: CoverSize;
  className?: string;
  rounded?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const src = coverUrl(coverId, size);
  const hiDpi = typeof window !== "undefined" && window.devicePixelRatio > 1.25;
  const srcSet = coverId && size !== "L" && hiDpi ? `${coverUrl(coverId, size === "S" ? "M" : "L")} 2x` : undefined;
  useEffect(() => {
    setFailed(false);
    setLoaded(false);
  }, [src]);
  const hasImage = !!src && !failed;
  const radius = !rounded ? "" : size === "S" ? "rounded-[2px]" : size === "M" ? "rounded-[4px]" : "rounded-[5px]";
  return (
    <div className={cn("cover relative aspect-[2/3] w-full overflow-hidden bg-elev-2", radius, className)}>
      {!hasImage && <GenerativeCover title={title} author={author} compact={size === "S"} />}
      {hasImage && !loaded && <div className="absolute inset-0 animate-pulse bg-elev-2" />}
      {hasImage && (
        <img
          src={src!}
          srcSet={srcSet}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={cn("absolute inset-0 h-full w-full object-cover transition-opacity duration-300", loaded ? "opacity-100" : "opacity-0")}
        />
      )}
      {/* Hairline edge + faint top light; no faux spine. */}
      <div
        className="pointer-events-none absolute inset-0 rounded-[inherit]"
        style={{ boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.08)", background: "linear-gradient(180deg, rgba(255,255,255,0.06) 0%, transparent 18%)" }}
      />
    </div>
  );
}

/** Modern, minimal covers for books without an image: colour field, motif, set type. */
const PALETTES: { bg: string; ink: string; mark: string }[] = [
  { bg: "#1f3b4d", ink: "#f3ede2", mark: "#e3a857" }, // ink blue / saffron
  { bg: "#7a2e2a", ink: "#f6ece1", mark: "#f0b49e" }, // oxblood / blush
  { bg: "#2f4a3a", ink: "#eef0e6", mark: "#c9d77a" }, // forest / chartreuse
  { bg: "#d9a441", ink: "#1d1a16", mark: "#7a2e2a" }, // mustard / oxblood
  { bg: "#3a2d4f", ink: "#f2ecf6", mark: "#e58f7b" }, // plum / coral
  { bg: "#e7dfd2", ink: "#1c1f22", mark: "#c4502f" }, // paper / vermilion
  { bg: "#1d6b62", ink: "#f2f0e8", mark: "#f4c68c" }, // teal / apricot
  { bg: "#b5532f", ink: "#fbf3ea", mark: "#2a2622" }, // terracotta / ink
];

function GenerativeCover({ title, author, compact }: { title: string; author?: string | null; compact?: boolean }) {
  const h = hash(title + (author ?? ""));
  const p = PALETTES[h % PALETTES.length];
  const motif = (h >> 3) % 4;
  const long = title.length > 38;
  const longestWord = Math.max(...title.split(/\s+/).map((w) => w.length));
  // Scale type so the longest word fits the measure (~9 characters at full size).
  const fit = Math.min(1, 9 / Math.max(9, longestWord));
  return (
    <div className="@container absolute inset-0 overflow-hidden" style={{ background: p.bg, color: p.ink }} aria-hidden>
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 200 300" preserveAspectRatio="xMidYMid slice">
        {motif === 0 && <circle cx="150" cy="235" r="78" fill={p.mark} opacity="0.9" />}
        {motif === 1 && <rect x="0" y="196" width="200" height="34" fill={p.mark} opacity="0.9" />}
        {motif === 2 && (
          <g fill="none" stroke={p.mark} strokeWidth="2" opacity="0.85">
            {[0, 1, 2, 3, 4].map((i) => (
              <circle key={i} cx="100" cy="250" r={22 + i * 18} />
            ))}
          </g>
        )}
        {motif === 3 && <path d="M0 300 L200 160 L200 300 Z" fill={p.mark} opacity="0.9" />}
      </svg>
      {!compact && (
        <div className="absolute inset-0 flex flex-col p-[11%]">
          <div className="truncate font-semibold uppercase tracking-[0.18em] opacity-75" style={{ fontSize: "max(5px, 6.2cqw)" }}>{author ?? ""}</div>
          <div
            lang="en"
            className={cn("mt-[10%] font-serif font-semibold leading-[1.04] tracking-[-0.01em] [hyphens:auto]", long ? "line-clamp-6" : "line-clamp-5")}
            // Sized from the cover's own width (container units), so it fits at any tile size.
            style={{ fontSize: `${(long ? 11.5 : 15) * fit}cqw` }}
          >
            {title}
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────── Stars ─────────────

export function Stars({ value, size = 12, className }: { value: number | null | undefined; size?: number; className?: string }) {
  if (value == null) return null;
  return (
    <span className={cn("inline-flex items-center text-gold", className)} aria-label={`${value} stars`}>
      {Array.from({ length: 5 }, (_, i) => {
        const fill = Math.max(0, Math.min(1, value - i));
        if (fill === 0) return null;
        return (
          <span key={i} className="relative inline-block" style={{ width: fill === 0.5 ? size / 2 : size, height: size, overflow: "hidden" }}>
            <Star size={size} fill="currentColor" strokeWidth={0} />
          </span>
        );
      })}
    </span>
  );
}

/** Half-star input: hover previews, click left/right half of a star, click same value to clear. */
export function StarInput({ value, onChange, size = 22 }: { value: number | null; onChange: (v: number | null) => void; size?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const shown = hover ?? value ?? 0;
  return (
    <div className="inline-flex items-center" onMouseLeave={() => setHover(null)} role="radiogroup" aria-label="Your rating">
      {Array.from({ length: 5 }, (_, i) => {
        const fill = Math.max(0, Math.min(1, shown - i));
        return (
          <span key={i} className="relative cursor-pointer" style={{ width: size + 2, height: size }}>
            <Star size={size} className="absolute left-0 top-0 text-line-strong" fill="currentColor" strokeWidth={0} />
            <span className="absolute left-0 top-0 overflow-hidden text-gold" style={{ width: fill * size, height: size }}>
              <Star size={size} fill="currentColor" strokeWidth={0} />
            </span>
            {[0.5, 1].map((half) => {
              const v = i + half;
              return (
                <button
                  key={half}
                  type="button"
                  role="radio"
                  aria-checked={value === v}
                  aria-label={`${v} stars`}
                  className="absolute top-0 h-full"
                  style={{ left: half === 0.5 ? 0 : size / 2, width: size / 2 }}
                  onMouseEnter={() => setHover(v)}
                  onClick={() => onChange(value === v ? null : v)}
                />
              );
            })}
          </span>
        );
      })}
      <span className="tabular ml-2 w-7 text-[12px] text-muted">{shown ? shown.toFixed(1) : ""}</span>
    </div>
  );
}

// ───────────── Book actions (shared by dropdown + context menu) ─────────────

type Kit = typeof DropdownKit;
const DropdownKit = {
  Item: Dropdown.Item,
  Sub: Dropdown.Sub,
  SubTrigger: Dropdown.SubTrigger,
  SubContent: Dropdown.SubContent,
  Separator: Dropdown.Separator,
  Portal: Dropdown.Portal,
};
const ContextKit = {
  Item: ContextMenu.Item,
  Sub: ContextMenu.Sub,
  SubTrigger: ContextMenu.SubTrigger,
  SubContent: ContextMenu.SubContent,
  Separator: ContextMenu.Separator,
  Portal: ContextMenu.Portal,
} as unknown as Kit;

function BookMenuItems({ work, kit, onRemove }: { work: WorkCard; kit: Kit; onRemove: () => void }) {
  const nav = useNavigate();
  const status = useDbMutation(async (s: ReadingStatus) => {
    const pb = await getPersonalBook(work.id);
    if (pb) await setStatus(pb.id, s);
    else await addToLibrary(work.id, s);
  }, { success: (_, s) => `${work.title} · ${STATUS_LABEL[s]}` });
  const rate = useDbMutation((v: number | null) => rateWork(work.id, v));
  const fav = useDbMutation(async () => {
    const pb = await getPersonalBook(work.id);
    const id = pb?.id ?? (await addToLibrary(work.id, "read", { precision: "unknown" }));
    await setFavourite(id, !pb?.is_favourite);
  });
  const allLists = useDbQuery(["lists"], lists);
  const inLists = useDbQuery(["lists-containing", work.id], () => listsContaining(work.id));
  const toggleList = useDbMutation(async (listId: number) => {
    if (inLists.data?.includes(listId)) await removeFromList(listId, work.id);
    else await addToList(listId, work.id);
  });
  const newList = useDbMutation(async () => {
    const id = await createList(`Untitled list`);
    await addToList(id, work.id);
    return id;
  }, { success: "Added to a new list" });

  const K = kit;
  return (
    <>
      <K.Item className={MENU_ITEM} onSelect={() => nav(`/book/${work.id}`)}>
        Open
      </K.Item>
      <K.Separator className="my-1 h-px bg-line" />
      {(Object.keys(STATUS_LABEL) as ReadingStatus[]).map((s) => (
        <K.Item key={s} className={MENU_ITEM} onSelect={() => status.mutate(s)}>
          <span className="w-3.5">{work.reading_status === s && <Check size={13} className="text-accent" />}</span>
          {STATUS_LABEL[s]}
        </K.Item>
      ))}
      <K.Separator className="my-1 h-px bg-line" />
      <K.Sub>
        <K.SubTrigger className={MENU_ITEM}>
          <span className="w-3.5" />
          Rate
          <ChevronRight size={13} className="ml-auto" />
        </K.SubTrigger>
        <K.Portal>
          <K.SubContent className={MENU_CLASS} sideOffset={4}>
            {[5, 4.5, 4, 3.5, 3, 2.5, 2, 1.5, 1, 0.5].map((v) => (
              <K.Item key={v} className={MENU_ITEM} onSelect={() => rate.mutate(v)}>
                <span className="w-3.5">{work.rating === v && <Check size={13} className="text-accent" />}</span>
                <Stars value={v} size={11} />
              </K.Item>
            ))}
            {work.rating != null && (
              <>
                <K.Separator className="my-1 h-px bg-line" />
                <K.Item className={MENU_ITEM} onSelect={() => rate.mutate(null)}>
                  <span className="w-3.5" />
                  Clear rating
                </K.Item>
              </>
            )}
          </K.SubContent>
        </K.Portal>
      </K.Sub>
      <K.Sub>
        <K.SubTrigger className={MENU_ITEM}>
          <span className="w-3.5" />
          Add to list
          <ChevronRight size={13} className="ml-auto" />
        </K.SubTrigger>
        <K.Portal>
          <K.SubContent className={cn(MENU_CLASS, "max-h-[320px] overflow-y-auto")} sideOffset={4}>
            {allLists.data?.map((l) => (
              <K.Item
                key={l.id}
                className={MENU_ITEM}
                onSelect={(e: Event) => {
                  e.preventDefault();
                  toggleList.mutate(l.id);
                }}
              >
                <span className="w-3.5">{inLists.data?.includes(l.id) && <Check size={13} className="text-accent" />}</span>
                <span className="truncate">{l.name}</span>
              </K.Item>
            ))}
            {!!allLists.data?.length && <K.Separator className="my-1 h-px bg-line" />}
            <K.Item className={MENU_ITEM} onSelect={() => newList.mutate(undefined)}>
              <Plus size={13} /> New list
            </K.Item>
          </K.SubContent>
        </K.Portal>
      </K.Sub>
      <K.Item className={MENU_ITEM} onSelect={() => fav.mutate(undefined)}>
        <span className="w-3.5" />
        {work.is_favourite ? "Remove from favourites" : "Mark as favourite"}
      </K.Item>
      {work.personal_book_id && (
        <>
          <K.Separator className="my-1 h-px bg-line" />
          <K.Item className={cn(MENU_ITEM, "text-danger data-[highlighted]:text-danger")} onSelect={onRemove}>
            <span className="w-3.5" />
            Remove from library…
          </K.Item>
        </>
      )}
    </>
  );
}

function useRemove(work: WorkCard) {
  const [open, setOpen] = useState(false);
  const remove = useDbMutation(() => removeFromLibrary(work.personal_book_id!), { success: `Removed “${work.title}” from your library` });
  const dialog = (
    <Confirm
      open={open}
      onOpenChange={setOpen}
      title="Remove from library?"
      body={
        <>
          Your status, rating, reviews, notes, sessions and reading history for <em className="font-serif">{work.title}</em> will be deleted.
          The book stays in the catalogue and on any lists.
        </>
      }
      confirmLabel="Remove"
      onConfirm={() => remove.mutate(undefined)}
    />
  );
  return { open: () => setOpen(true), dialog };
}

export function BookMenuButton({ work, className }: { work: WorkCard; className?: string }) {
  const rm = useRemove(work);
  return (
    <>
      <Dropdown.Root>
        <Dropdown.Trigger
          aria-label="Book actions"
          className={cn("inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted hover:bg-hover hover:text-ink", className)}
          onClick={(e) => e.stopPropagation()}
        >
          <MoreHorizontal size={16} />
        </Dropdown.Trigger>
        <Dropdown.Portal>
          <Dropdown.Content align="end" sideOffset={4} className={MENU_CLASS}>
            <BookMenuItems work={work} kit={DropdownKit} onRemove={rm.open} />
          </Dropdown.Content>
        </Dropdown.Portal>
      </Dropdown.Root>
      {rm.dialog}
    </>
  );
}

export function BookContextMenu({ work, children }: { work: WorkCard; children: ReactNode }) {
  const rm = useRemove(work);
  return (
    <>
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className={MENU_CLASS}>
            <BookMenuItems work={work} kit={ContextKit} onRemove={rm.open} />
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {rm.dialog}
    </>
  );
}

/** Hover toggles on a cover: read, favourite, want to read. Never silently deletes data. */
function PosterActions({ work }: { work: WorkCard }) {
  const read = useDbMutation(async () => {
    const pb = await getPersonalBook(work.id);
    if (!pb) await addToLibrary(work.id, "read", { precision: "unknown" });
    else if (pb.reading_status === "read") await setStatus(pb.id, "want_to_read"); // reading history is kept
    else await setStatus(pb.id, "read");
  });
  const fav = useDbMutation(async () => {
    const pb = await getPersonalBook(work.id);
    const id = pb?.id ?? (await addToLibrary(work.id, "read", { precision: "unknown" }));
    await setFavourite(id, !pb?.is_favourite);
  });
  const want = useDbMutation(async () => {
    const pb = await getPersonalBook(work.id);
    if (!pb) return void (await addToLibrary(work.id, "want_to_read"));
    // Un-wanting only removes an entry that holds nothing else.
    if (pb.reading_status === "want_to_read" && pb.rating == null && !pb.is_favourite) await removeFromLibrary(pb.id);
  });
  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    fn();
  };
  const isRead = work.reading_status === "read";
  const btn = "flex h-7 w-7 items-center justify-center rounded-full text-white/80 hover:text-white";
  return (
    <div className="absolute inset-x-1.5 bottom-1.5 hidden items-center justify-around rounded-full bg-black/80 py-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 md:flex">
      <button aria-label={isRead ? "Mark as unread" : "Mark as read"} title={isRead ? "Read" : "Mark as read"} onClick={stop(() => read.mutate(undefined))} className={cn(btn, isRead && "text-accent-strong hover:text-accent-strong")}>
        <BookCheck size={15} />
      </button>
      <button aria-label="Favourite" title="Favourite" onClick={stop(() => fav.mutate(undefined))} className={cn(btn, work.is_favourite && "text-danger hover:text-danger")}>
        <Heart size={14} className={work.is_favourite ? "fill-current" : ""} />
      </button>
      <button aria-label="Want to read" title={work.reading_status === "want_to_read" ? "On your want-to-read list" : "Want to read"} onClick={stop(() => want.mutate(undefined))} className={cn(btn, work.reading_status === "want_to_read" && "text-sky-300 hover:text-sky-300")}>
        <BookmarkPlus size={15} />
      </button>
    </div>
  );
}

// ───────────── Cards, grids, rows ─────────────

const STATUS_DOT: Partial<Record<ReadingStatus, string>> = { reading: "bg-sky-400", want_to_read: "bg-faint", dnf: "bg-danger" };

/** A cover in a wall. "poster" shows only the cover with a tiny status line; "titled" adds title and a caption. */
export function BookTile({ work, sub, variant }: { work: WorkCard; sub?: string | null; variant?: "poster" | "titled"; showMeta?: boolean }) {
  const titled = variant === "titled" || (variant === undefined && sub !== undefined);
  return (
    <BookContextMenu work={work}>
      <Link to={`/book/${work.id}`} className="group block min-w-0" draggable={false} title={`${work.title}${work.first_publish_year ? ` (${work.first_publish_year})` : ""}`}>
        <div className="poster relative">
          <Cover coverId={work.primary_cover_id} title={work.title} author={firstAuthor(work.authors)} />
          <PosterActions work={work} />
        </div>
        {titled && (
          <div className="mt-1.5">
            <div className="line-clamp-2 text-[13px] font-medium leading-snug text-soft group-hover:text-ink">{work.title}</div>
            <div className="tabular truncate text-[11.5px] text-faint">{sub ?? firstAuthor(work.authors)}</div>
          </div>
        )}
        <div className="mt-1 flex h-3.5 items-center gap-1.5 text-[10.5px] text-faint">
          {work.rating != null && <Stars value={work.rating} size={10} />}
          {work.is_favourite ? <Heart size={9} className="fill-danger text-danger" /> : null}
          {work.reading_status && work.reading_status !== "read" && (
            <span className="flex items-center gap-1">
              <span className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[work.reading_status])} />
              {work.rating == null && STATUS_MARK[work.reading_status]}
            </span>
          )}
          {work.reading_status === "read" && work.rating == null && <BookCheck size={10} className="text-accent" />}
        </div>
      </Link>
    </BookContextMenu>
  );
}

const STATUS_MARK: Partial<Record<ReadingStatus, string>> = { reading: "Reading", want_to_read: "Want", dnf: "DNF" };

/** Horizontal shelf of covers (non-virtualised; used for short rows). */
export function CoverRow({ works, empty, oneRow }: { works: WorkCard[] | undefined; empty?: ReactNode; oneRow?: boolean }) {
  if (works && !works.length) return <>{empty}</>;
  return (
    <div
      className={cn(
        "grid grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-x-3 md:grid-cols-[repeat(auto-fill,minmax(108px,1fr))] md:gap-x-3.5",
        // One row: as many columns as fit; extra items collapse to zero height.
        oneRow ? "grid-rows-[auto] auto-rows-[0] gap-y-0 overflow-hidden" : "gap-y-4",
      )}
    >
      {(works ?? Array.from({ length: 8 }, () => null)).map((w, i) =>
        w ? <BookTile key={w.id} work={w} /> : <div key={i} className="aspect-[2/3] animate-pulse rounded-xs bg-elev-2" />,
      )}
    </div>
  );
}

/** Horizontally scrolling shelf with larger covers and edge arrows. */
export function Shelf({ works, empty, width = 150 }: { works: WorkCard[] | undefined; empty?: ReactNode; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const update = () => {
    const el = ref.current;
    if (el) setEdges({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 });
  };
  useEffect(update, [works]);
  if (works && !works.length) return <>{empty}</>;
  const scroll = (d: number) => ref.current?.scrollBy({ left: d * (ref.current.clientWidth - width), behavior: "smooth" });
  return (
    <div className="group/shelf relative">
      <div ref={ref} onScroll={update} className="flex snap-x gap-6 overflow-x-auto pb-2 [scrollbar-width:none]">
        {(works ?? Array.from({ length: 7 }, () => null)).map((w, i) => (
          <div key={w?.id ?? i} className="shrink-0 snap-start" style={{ width }}>
            {w ? <BookTile work={w} /> : <div className="aspect-[2/3] animate-pulse rounded-xs bg-elev-2" />}
          </div>
        ))}
      </div>
      {edges.left && (
        <button
          aria-label="Scroll left"
          onClick={() => scroll(-1)}
          className="absolute -left-4 top-[calc(50%-40px)] flex h-9 w-9 items-center justify-center rounded-full border border-line-strong bg-elev text-soft opacity-0 shadow-lg shadow-black/40 transition-opacity hover:text-ink group-hover/shelf:opacity-100"
        >
          <ChevronLeft size={16} />
        </button>
      )}
      {edges.right && (
        <button
          aria-label="Scroll right"
          onClick={() => scroll(1)}
          className="absolute -right-4 top-[calc(50%-40px)] flex h-9 w-9 items-center justify-center rounded-full border border-line-strong bg-elev text-soft opacity-0 shadow-lg shadow-black/40 transition-opacity hover:text-ink group-hover/shelf:opacity-100"
        >
          <ChevronRight size={16} />
        </button>
      )}
    </div>
  );
}

const ScrollParent = createContext<HTMLElement | null>(null);
export const ScrollParentProvider = ScrollParent.Provider;
export const useScrollParent = () => useContext(ScrollParent);

/** Virtualised responsive cover grid; renders only visible rows (FR-2.7). */
export function VirtualGrid({ works, min = 104, gap = 14 }: { works: WorkCard[]; min?: number; gap?: number }) {
  const scrollEl = useScrollParent();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const el = ref.current;
    const ro = new ResizeObserver(() => {
      setWidth(el.clientWidth);
      if (scrollEl) setMargin(el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [scrollEl]);
  const cols = Math.max(2, Math.floor((width + gap) / (min + gap)));
  const colW = (width - gap * (cols - 1)) / cols;
  const rowH = colW * 1.5 + 22 + gap;
  const rows = Math.ceil(works.length / cols);
  const v = useVirtualizer({ count: rows, getScrollElement: () => scrollEl, estimateSize: () => rowH, overscan: 3, scrollMargin: margin });
  useEffect(() => v.measure(), [rowH, v]);
  return (
    <div ref={ref} style={{ height: v.getTotalSize(), position: "relative" }}>
      {v.getVirtualItems().map((row) => (
        <div
          key={row.key}
          className="absolute left-0 grid w-full"
          style={{ top: row.start - margin, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, columnGap: gap }}
        >
          {works.slice(row.index * cols, row.index * cols + cols).map((w) => (
            <BookTile key={w.id} work={w} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Index-style row: serif title, muted author, aligned year and rating columns. */
export function BookRow({ work, index, right, extra }: { work: WorkCard; index?: number; right?: ReactNode; extra?: ReactNode }) {
  return (
    <BookContextMenu work={work}>
      <div className="group flex items-center gap-4 border-b border-line py-3 hover:bg-hover/50">
        {index != null && <div className="tabular w-8 shrink-0 text-right font-serif text-[20px] text-faint">{index}</div>}
        <Link to={`/book/${work.id}`} className="w-11 shrink-0">
          <Cover coverId={work.primary_cover_id} title={work.title} author={firstAuthor(work.authors)} size="S" />
        </Link>
        <div className="min-w-0 flex-1">
          <Link to={`/book/${work.id}`} className="block truncate font-serif text-[16.5px] text-ink hover:underline decoration-line-strong underline-offset-4">
            {work.title}
          </Link>
          <div className="truncate text-[12.5px] text-muted">
            {firstAuthor(work.authors)}
            {work.first_publish_year ? <span className="text-faint"> · {work.first_publish_year}</span> : null}
          </div>
          {extra}
        </div>
        {right}
        <div className="hidden w-20 shrink-0 text-right sm:block">{work.rating != null && <Stars value={work.rating} size={11} />}</div>
        <div className="tabular hidden w-16 shrink-0 text-right text-[12px] text-faint sm:block">
          {work.ol_rating != null ? (
            <span title={`Open Library · ${work.ol_count} ratings`}>{work.ol_rating.toFixed(1)}</span>
          ) : null}
        </div>
        <BookMenuButton work={work} className="md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100" />
      </div>
    </BookContextMenu>
  );
}

export function ShelvesButton({ personalBookId }: { personalBookId: number }) {
  const all = useDbQuery(["shelves"], shelves);
  const on = useDbQuery(["shelves-for", personalBookId], () => shelvesFor(personalBookId));
  const toggle = useDbMutation((id: number) => setShelf(personalBookId, id, !on.data?.includes(id)));
  const [name, setName] = useState("");
  const create = useDbMutation(async () => setShelf(personalBookId, await createShelf(name), true));
  return (
    <Dropdown.Root>
      <Dropdown.Trigger className="inline-flex h-8 items-center gap-1.5 rounded-sm px-2.5 text-[13px] text-muted hover:bg-hover hover:text-ink">
        <Library size={15} /> Shelves
        {!!on.data?.length && <span className="tabular text-faint">{on.data.length}</span>}
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content align="start" sideOffset={4} className={cn(MENU_CLASS, "max-h-[340px] overflow-y-auto")}>
          {all.data?.map((s) => (
            <Dropdown.Item
              key={s.id}
              className={MENU_ITEM}
              onSelect={(e) => {
                e.preventDefault();
                toggle.mutate(s.id);
              }}
            >
              <span className="w-3.5">{on.data?.includes(s.id) && <Check size={13} className="text-accent" />}</span>
              {s.name}
            </Dropdown.Item>
          ))}
          {!!all.data?.length && <Dropdown.Separator className="my-1 h-px bg-line" />}
          <form
            className="px-2 py-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) create.mutate(undefined);
              setName("");
            }}
          >
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="New shelf…"
              className="h-7 w-full rounded-sm border border-line bg-bg px-2 text-[12.5px] text-ink outline-none placeholder:text-faint"
            />
          </form>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

export function AddToListButton({ workId }: { workId: number }) {
  const all = useDbQuery(["lists"], lists);
  const inLists = useDbQuery(["lists-containing", workId], () => listsContaining(workId));
  const toggle = useDbMutation(async (listId: number) => {
    if (inLists.data?.includes(listId)) await removeFromList(listId, workId);
    else await addToList(listId, workId);
  });
  const create = useDbMutation(async () => addToList(await createList("Untitled list"), workId), { success: "Added to a new list" });
  return (
    <Dropdown.Root>
      <Dropdown.Trigger className="inline-flex h-8 items-center gap-1.5 rounded-sm px-2.5 text-[13px] text-muted hover:bg-hover hover:text-ink">
        <ListPlus size={15} /> Lists
        {!!inLists.data?.length && <span className="tabular text-faint">{inLists.data.length}</span>}
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content align="start" sideOffset={4} className={cn(MENU_CLASS, "max-h-[340px] overflow-y-auto")}>
          {all.data?.map((l) => (
            <Dropdown.Item
              key={l.id}
              className={MENU_ITEM}
              onSelect={(e) => {
                e.preventDefault();
                toggle.mutate(l.id);
              }}
            >
              <span className="w-3.5">{inLists.data?.includes(l.id) && <Check size={13} className="text-accent" />}</span>
              <span className="truncate">{l.name}</span>
            </Dropdown.Item>
          ))}
          {!!all.data?.length && <Dropdown.Separator className="my-1 h-px bg-line" />}
          <Dropdown.Item className={MENU_ITEM} onSelect={() => create.mutate(undefined)}>
            <Plus size={13} /> New list
          </Dropdown.Item>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

/** Author portrait with source fallback (Commons → Open Library → initials). */
export function Portrait({ author, className, initialsClass }: { author: { name: string; portrait_url: string | null; photo_cover_id: number | null }; className?: string; initialsClass?: string }) {
  const urls = portraitUrls(author);
  const [i, setI] = useState(0);
  useEffect(() => setI(0), [author.portrait_url, author.photo_cover_id]);
  const src = urls[i];
  return (
    <div className={cn("overflow-hidden bg-elev-2", className)}>
      {src ? (
        <img src={src} alt="" className="h-full w-full object-cover" onError={() => setI((n) => n + 1)} />
      ) : (
        <div className={cn("flex h-full items-center justify-center font-serif text-faint", initialsClass)}>
          {author.name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join("")}
        </div>
      )}
    </div>
  );
}
