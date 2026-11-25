import * as DialogPrimitive from "@radix-ui/react-dialog";
import { BarChart3, CalendarDays, MoreHorizontal, Plus, Users, Home, Library, ListOrdered, Search, Settings } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { firstAuthor } from "../lib/format";
import { useQuery } from "@tanstack/react-query";
import { useDbQuery } from "../lib/hooks";
import { isAndroid } from "../lib/platform";
import { getAccount, social } from "../lib/social";
import { libraryCounts } from "../lib/repo/library";
import { recentSearches, recordSearch, suggest } from "../lib/repo/search";
import { Cover, Portrait, ScrollParentProvider, Stars } from "./book";
import { Avatar } from "./social";
import { cn, Dialog, Kbd } from "./ui";

const NAV = [
  { to: "/", label: "Home", icon: Home, key: "1" },
  { to: "/search", label: "Search", icon: Search, key: "2" },
  { to: "/library", label: "Library", icon: Library, key: "3" },
  { to: "/diary", label: "Diary", icon: CalendarDays, key: "4" },
  { to: "/lists", label: "Lists", icon: ListOrdered, key: "5" },
  { to: "/friends", label: "Friends", icon: Users, key: "6" },
  { to: "/stats", label: "Statistics", icon: BarChart3, key: "7" },
];

/** Desktop navigation: a single top bar, catalogue-site style. */
function TopBar({ onSearch }: { onSearch: () => void }) {
  const account = useQuery({ queryKey: ["account"], queryFn: getAccount });
  const requests = useQuery({ queryKey: ["social", "requests"], queryFn: social.requests, enabled: !!account.data, refetchInterval: 120_000, retry: false });
  const counts = useDbQuery(["library-counts"], libraryCounts);
  const user = account.data?.user;
  return (
    <header
      className="titlebar-drag sticky top-0 z-30 hidden border-b border-line bg-bg/92 backdrop-blur md:block"
      // Leave room for the macOS traffic lights when the window is narrow.
      style={{ paddingLeft: "max(0px, calc(78px - (100vw - 1180px) / 2))" }}
    >
      <div className="mx-auto flex h-[58px] max-w-[1180px] items-center gap-7 px-8">
        <Link to="/" className="no-drag flex items-center gap-2" aria-label="Bookmarked home">
          <svg width="13" height="18" viewBox="0 0 16 22" aria-hidden>
            <path d="M1 1h14v20l-7-5.2L1 21z" fill="var(--accent)" />
          </svg>
          <span className="font-serif text-[22px] italic leading-none tracking-[-0.01em] text-ink">Bookmarked</span>
        </Link>
        <nav className="no-drag flex items-center gap-5 text-[13px] font-medium">
          {NAV.filter((n) => n.to !== "/search").map(({ to, label }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) => cn("relative py-[19px] transition-colors", isActive ? "text-ink" : "text-muted hover:text-ink")}
            >
              {({ isActive }) => (
                <>
                  {label === "Statistics" ? "Stats" : label}
                  {to === "/friends" && requests.data?.incoming.length ? <span className="absolute -right-2 top-[15px] h-1.5 w-1.5 rounded-full bg-accent" /> : null}
                  {to === "/library" && counts.data?.reading ? <span className="tabular ml-1 text-[11px] text-faint">{counts.data.reading}</span> : null}
                  {isActive && <span className="absolute inset-x-0 bottom-0 h-[2px] bg-accent" />}
                </>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="no-drag ml-auto flex items-center gap-2.5">
          <button onClick={onSearch} className="flex h-8 w-52 items-center gap-2 rounded-full bg-elev-2 px-3 text-left text-[12.5px] text-faint hover:text-muted lg:w-64">
            <Search size={13} />
            <span className="flex-1">Search books, authors</span>
            <Kbd>⌘K</Kbd>
          </button>
          <button onClick={onSearch} className="flex h-8 items-center gap-1 rounded-full bg-accent px-3.5 text-[12.5px] font-semibold text-accent-ink hover:bg-accent-strong">
            <Plus size={14} strokeWidth={2.5} /> Add a book
          </button>
          <NavLink to="/settings" aria-label="Settings & account" className="ml-1 flex h-8 w-8 items-center justify-center rounded-full text-muted hover:text-ink">
            {user ? <Avatar name={user.display_name} username={user.username} size={28} /> : <Settings size={17} strokeWidth={1.7} />}
          </NavLink>
        </div>
      </div>
    </header>
  );
}

/** Phone header: wordmark and search. */
function MobileTop({ onSearch }: { onSearch: () => void }) {
  return (
    <header className="sticky top-0 z-30 flex items-center gap-2 border-b border-line bg-bg/95 px-4 backdrop-blur md:hidden" style={{ paddingTop: "env(safe-area-inset-top)" }}>
      <Link to="/" className="flex h-12 items-center gap-2">
        <svg width="12" height="17" viewBox="0 0 16 22" aria-hidden>
          <path d="M1 1h14v20l-7-5.2L1 21z" fill="var(--accent)" />
        </svg>
        <span className="font-serif text-[20px] italic leading-none text-ink">Bookmarked</span>
      </Link>
      <button onClick={onSearch} aria-label="Search" className="ml-auto flex h-9 w-9 items-center justify-center rounded-full text-muted">
        <Search size={19} />
      </button>
    </header>
  );
}

/** ⌘K palette: instant suggestions over the local catalogue. */
function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [sel, setSel] = useState(0);
  const nav = useNavigate();
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 90);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    if (!open) setQ("");
  }, [open]);
  const sugg = useDbQuery(["suggest", debounced], () => suggest(debounced), debounced.trim().length > 0);
  const recent = useDbQuery(["recent-searches"], () => recentSearches(6), open);
  const items = useMemo(() => {
    if (!debounced.trim()) return (recent.data ?? []).map((r) => ({ kind: "recent" as const, label: r, go: `/search?q=${encodeURIComponent(r)}` }));
    return [
      ...(sugg.data?.works ?? []).map((w) => ({ kind: "work" as const, work: w, go: `/book/${w.id}` })),
      ...(sugg.data?.authors ?? []).map((a) => ({ kind: "author" as const, author: a, go: `/author/${a.id}` })),
      { kind: "all" as const, label: debounced, go: `/search?q=${encodeURIComponent(debounced)}` },
    ];
  }, [debounced, sugg.data, recent.data]);
  useEffect(() => setSel(0), [items.length, debounced]);

  const go = (i: number) => {
    const it = items[i];
    if (!it) return;
    if (debounced.trim()) recordSearch(debounced);
    onOpenChange(false);
    nav(it.go);
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/50 fade-in" />
        <DialogPrimitive.Content
          className="fixed left-1/2 top-[14vh] z-50 w-[92vw] max-w-[620px] -translate-x-1/2 overflow-hidden rounded-md border border-line bg-elev shadow-2xl shadow-black/60 fade-in"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((s) => Math.min(items.length - 1, s + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              go(sel);
            }
          }}
        >
          <DialogPrimitive.Title className="sr-only">Search the catalogue</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">Type a title, author, series or ISBN</DialogPrimitive.Description>
          <div className="flex items-center gap-3 border-b border-line px-4">
            <Search size={16} className="text-faint" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Title, author, series or ISBN"
              className="h-14 flex-1 bg-transparent font-serif text-[19px] text-ink outline-none placeholder:text-faint"
            />
            <Kbd>esc</Kbd>
          </div>
          <div className="max-h-[56vh] overflow-y-auto py-1.5">
            {!debounced.trim() && !items.length && <div className="px-4 py-6 text-[13px] text-faint">Start typing. Search works offline.</div>}
            {!debounced.trim() && !!items.length && <div className="label px-4 pb-1 pt-2">Recent</div>}
            {items.map((it, i) => (
              <button
                key={i}
                onMouseEnter={() => setSel(i)}
                onClick={() => go(i)}
                className={cn("flex w-full items-center gap-3 px-4 py-2 text-left", sel === i && "bg-hover")}
              >
                {it.kind === "work" && (
                  <>
                    <div className="w-8 shrink-0">
                      <Cover coverId={it.work.primary_cover_id} title={it.work.title} size="S" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-serif text-[15.5px] text-ink">{it.work.title}</div>
                      <div className="truncate text-[12px] text-muted">
                        {firstAuthor(it.work.authors)}
                        {it.work.first_publish_year ? ` · ${it.work.first_publish_year}` : ""}
                      </div>
                    </div>
                    {it.work.rating != null ? <Stars value={it.work.rating} size={10} /> : it.work.reading_status && <span className="text-[11px] text-faint">In library</span>}
                  </>
                )}
                {it.kind === "author" && (
                  <>
                    <Portrait author={it.author} className="h-8 w-8 shrink-0 rounded-full" initialsClass="text-[11px]" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[14px] text-soft">{it.author.name}</div>
                      <div className="label text-[9.5px]">Author</div>
                    </div>
                    <span className="tabular text-[11.5px] text-faint">{it.author.work_count} in catalogue</span>
                  </>
                )}
                {it.kind === "all" && (
                  <div className="flex-1 py-1 text-[13px] text-muted">
                    All results for <span className="text-ink">“{it.label}”</span>
                  </div>
                )}
                {it.kind === "recent" && <div className="flex-1 text-[13.5px] text-soft">{it.label}</div>}
              </button>
            ))}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

const SHORTCUTS: [string, string][] = [
  ["⌘K", "Find a book"],
  ["⌘N", "Add a book"],
  ["⌘1 – ⌘7", "Home, Search, Library, Diary, Lists, Friends, Statistics"],
  ["⌘,", "Settings & data"],
  ["⌘[  ⌘]", "Back / forward"],
  ["?", "This list"],
  ["Right-click a cover", "Status, rating, lists, remove"],
];

export function ShortcutList() {
  return (
    <dl className="divide-y divide-line">
      {SHORTCUTS.map(([k, v]) => (
        <div key={k} className="flex items-center justify-between py-2 text-[13px]">
          <dt className="text-soft">{v}</dt>
          <dd className="font-mono text-[12px] text-muted">{k}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Phone navigation: five tabs; the rest live under More. */
function TabBar({ onSearch }: { onSearch: () => void }) {
  const [more, setMore] = useState(false);
  const loc = useLocation();
  const account = useQuery({ queryKey: ["account"], queryFn: getAccount });
  const requests = useQuery({ queryKey: ["social", "requests"], queryFn: social.requests, enabled: !!account.data, refetchInterval: 120_000, retry: false });
  const tabs = [
    { to: "/", label: "Home", icon: Home },
    { to: "/search", label: "Search", icon: Search },
    { to: "/library", label: "Library", icon: Library },
    { to: "/friends", label: "Friends", icon: Users, badge: requests.data?.incoming.length },
  ];
  const moreItems = [
    { to: "/diary", label: "Diary", icon: CalendarDays },
    { to: "/lists", label: "Lists", icon: ListOrdered },
    { to: "/stats", label: "Statistics", icon: BarChart3 },
    { to: "/settings", label: "Settings & data", icon: Settings },
  ];
  const moreActive = moreItems.some((m) => loc.pathname.startsWith(m.to));
  return (
    <>
      <nav
        className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-bg/95 backdrop-blur md:hidden"
        // Android's WebView reports no inset for the gesture bar; reserve room for it.
        style={{ paddingBottom: isAndroid ? "max(env(safe-area-inset-bottom), 22px)" : "env(safe-area-inset-bottom)" }}
        aria-label="Main"
      >
        {tabs.map(({ to, label, icon: Icon, badge }) => (
          <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => cn("relative flex flex-1 flex-col items-center gap-1 pb-2 pt-2.5 text-[10.5px]", isActive ? "text-ink" : "text-faint")}>
            {({ isActive }) => (
              <>
                <Icon size={21} strokeWidth={isActive ? 2 : 1.6} className={isActive ? "text-accent" : ""} />
                {label}
                {badge ? <span className="absolute right-[calc(50%-18px)] top-1.5 h-2 w-2 rounded-full bg-accent" /> : null}
              </>
            )}
          </NavLink>
        ))}
        <button onClick={() => setMore(true)} className={cn("flex flex-1 flex-col items-center gap-1 pb-2 pt-2.5 text-[10.5px]", moreActive ? "text-ink" : "text-faint")}>
          <MoreHorizontal size={21} strokeWidth={moreActive ? 2 : 1.6} className={moreActive ? "text-accent" : ""} />
          More
        </button>
      </nav>
      <DialogPrimitive.Root open={more} onOpenChange={setMore}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/50 fade-in md:hidden" />
          <DialogPrimitive.Content className="fixed inset-x-0 bottom-0 z-50 rounded-t-xl border-t border-line bg-elev p-3 fade-in md:hidden" style={{ paddingBottom: "calc(12px + env(safe-area-inset-bottom))" }}>
            <DialogPrimitive.Title className="label px-2 pb-2 pt-1">More</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">Other sections</DialogPrimitive.Description>
            {moreItems.map(({ to, label, icon: Icon }) => (
              <NavLink key={to} to={to} onClick={() => setMore(false)} className="flex h-12 items-center gap-4 rounded-md px-3 text-[15px] text-soft active:bg-hover">
                <Icon size={19} strokeWidth={1.6} /> {label}
              </NavLink>
            ))}
            <button onClick={() => (setMore(false), onSearch())} className="flex h-12 w-full items-center gap-4 rounded-md px-3 text-[15px] text-soft active:bg-hover">
              <Search size={19} strokeWidth={1.6} /> Quick find
            </button>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const nav = useNavigate();
  const loc = useLocation();
  const scrollRef = useRef<HTMLElement>(null);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  useEffect(() => setScrollEl(scrollRef.current), []);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [loc.pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName) || (e.target as HTMLElement)?.isContentEditable;
      if (e.metaKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      } else if (e.metaKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        setPalette(true);
      } else if (e.metaKey && e.key === ",") {
        e.preventDefault();
        nav("/settings");
      } else if (e.metaKey && /^[1-7]$/.test(e.key)) {
        e.preventDefault();
        nav(NAV[Number(e.key) - 1].to);
      } else if (e.metaKey && e.key === "[") {
        e.preventDefault();
        nav(-1);
      } else if (e.metaKey && e.key === "]") {
        e.preventDefault();
        nav(1);
      } else if (!typing && e.key === "?") {
        setHelp(true);
      } else if (!typing && e.key === "/") {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav]);

  return (
    <div className="flex h-full">
      <main ref={scrollRef} id="main-scroll" className="scroll-area relative flex-1">
        <TopBar onSearch={() => setPalette(true)} />
        <MobileTop onSearch={() => setPalette(true)} />
        <div id="page-backdrop" className="pointer-events-none absolute inset-x-0 top-0 z-0" />
        <ScrollParentProvider value={scrollEl}>
          <div className="relative z-[1] mx-auto max-w-[1180px] px-4 pb-[calc(106px+env(safe-area-inset-bottom))] pt-5 md:px-8 md:pb-24 md:pt-8">{children}</div>
        </ScrollParentProvider>
      </main>
      <TabBar onSearch={() => setPalette(true)} />
      <CommandPalette open={palette} onOpenChange={setPalette} />
      <Dialog open={help} onOpenChange={setHelp} title="Keyboard shortcuts">
        <ShortcutList />
      </Dialog>
    </div>
  );
}

