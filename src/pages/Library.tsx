import * as Popover from "@radix-ui/react-popover";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, LayoutGrid, List, Plus, SlidersHorizontal, Table2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { BookMenuButton, BookRow, Stars, useScrollParent, VirtualGrid } from "../components/book";
import { Button, cn, Confirm, Dialog, Empty, Field, IconButton, Input, PageHeader, Progress, Select, Tabs } from "../components/ui";
import { firstAuthor, fmtDate, langName, pct } from "../lib/format";
import { useDbMutation, useDbQuery } from "../lib/hooks";
import { createManualWork } from "../lib/repo/catalogue";
import {
  addToLibrary, createShelf, deleteShelf, libraryCounts, libraryFacets, libraryQuery, renameShelf, shelves,
  type LibraryFilters, type LibraryRow, type LibrarySort,
} from "../lib/repo/library";
import { getSetting, setSetting } from "../lib/repo/settings";
import { STATUS_LABEL, type BookFormat, type ReadingStatus } from "../lib/types";
import { useNavigate } from "react-router-dom";

type View = "grid" | "list" | "table";
type StatusTab = "all" | ReadingStatus | "favourites";

const SORTS: { value: LibrarySort; label: string }[] = [
  { value: "date_added", label: "Date added" },
  { value: "date_finished", label: "Date finished" },
  { value: "title", label: "Title" },
  { value: "author", label: "Author" },
  { value: "year", label: "Publication year" },
  { value: "rating", label: "Your rating" },
  { value: "community", label: "Community rating" },
  { value: "progress", label: "Progress" },
];

export default function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get("status") as StatusTab) ?? "all";
  const shelfId = params.get("shelf") ? Number(params.get("shelf")) : null;
  const [view, setView] = useState<View>("grid");
  const [sort, setSort] = useState<LibrarySort>("date_added");
  const [desc, setDesc] = useState(true);
  const [filters, setFilters] = useState<LibraryFilters>({});
  const [addManual, setAddManual] = useState(false);

  useEffect(() => {
    getSetting<View>("library-view", "grid").then(setView).catch(() => {});
  }, []);
  const changeView = (v: View) => {
    setView(v);
    setSetting("library-view", v);
  };

  const counts = useDbQuery(["library-counts"], libraryCounts);
  const shelfList = useDbQuery(["shelves"], shelves);
  const effective: LibraryFilters = {
    ...filters,
    status: tab !== "all" && tab !== "favourites" ? tab : null,
    favourites: tab === "favourites",
    shelfId,
  };
  const rows = useDbQuery(["library", effective, sort, desc], () => libraryQuery(effective, sort, desc));
  const activeFilters = Object.entries(filters).filter(([, v]) => v != null && v !== "" && v !== false).length;

  const setTab = (t: StatusTab) => {
    const next = new URLSearchParams(params);
    if (t === "all") next.delete("status");
    else next.set("status", t);
    setParams(next);
  };

  return (
    <div className="fade-in">
      <PageHeader title="Library" sub={counts.data ? `${counts.data.all} books` : " "}>
        <Button variant="ghost" onClick={() => setAddManual(true)}>
          <Plus size={14} /> <span className="hidden sm:inline">Add a book not in the catalogue</span><span className="sm:hidden">Add by hand</span>
        </Button>
      </PageHeader>

      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { value: "all", label: "All", count: counts.data?.all },
          { value: "reading", label: "Reading", count: counts.data?.reading },
          { value: "want_to_read", label: "Want to read", count: counts.data?.want_to_read },
          { value: "read", label: "Read", count: counts.data?.read },
          { value: "dnf", label: "Did not finish", count: counts.data?.dnf },
          { value: "favourites", label: "Favourites", count: counts.data?.favourites },
        ]}
      />

      <div className="flex flex-wrap items-center gap-2 py-4">
        <ShelfPicker shelves={shelfList.data ?? []} value={shelfId} onChange={(id) => {
          const next = new URLSearchParams(params);
          if (id) next.set("shelf", String(id));
          else next.delete("shelf");
          setParams(next);
        }} />
        <Input
          value={filters.text ?? ""}
          onChange={(e) => setFilters({ ...filters, text: e.target.value || null })}
          placeholder="Filter by title or author"
          className="w-full sm:w-56"
        />
        <FilterPopover filters={filters} onChange={setFilters} active={activeFilters} />
        {activeFilters > 0 && (
          <button className="text-[12px] text-faint hover:text-ink" onClick={() => setFilters({})}>
            Clear filters
          </button>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Select aria-label="Sort by" value={sort} onChange={setSort} options={SORTS} />
          <IconButton label={desc ? "Descending" : "Ascending"} onClick={() => setDesc(!desc)}>
            {desc ? <ArrowDownWideNarrow size={15} /> : <ArrowUpNarrowWide size={15} />}
          </IconButton>
          <span className="mx-1 h-5 w-px bg-line" />
          <IconButton label="Grid" active={view === "grid"} onClick={() => changeView("grid")}>
            <LayoutGrid size={15} />
          </IconButton>
          <IconButton label="List" active={view === "list"} onClick={() => changeView("list")}>
            <List size={15} />
          </IconButton>
          <IconButton label="Table" active={view === "table"} onClick={() => changeView("table")} className="hidden md:inline-flex">
            <Table2 size={15} />
          </IconButton>
        </div>
      </div>

      {rows.data && !rows.data.length ? (
        counts.data?.all ? (
          <Empty>No books match these filters.</Empty>
        ) : (
          <Empty action={<Link to="/search" className="text-[13px] text-accent hover:underline">Search the catalogue</Link>}>
            Your library is empty. Find a book you've read, or one you want to.
          </Empty>
        )
      ) : view === "grid" ? (
        <VirtualGrid works={rows.data ?? []} min={window.innerWidth < 768 ? 100 : 128} gap={window.innerWidth < 768 ? 14 : 22} />
      ) : view === "list" ? (
        <VirtualList rows={rows.data ?? []} />
      ) : (
        <LibraryTable rows={rows.data ?? []} sort={sort} desc={desc} onSort={(s) => (s === sort ? setDesc(!desc) : (setSort(s), setDesc(true)))} />
      )}
      <ManualBookDialog open={addManual} onOpenChange={setAddManual} />
    </div>
  );
}

function VirtualList({ rows }: { rows: LibraryRow[] }) {
  const scrollEl = useScrollParent();
  const [margin, setMargin] = useState(0);
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (el && scrollEl) setMargin(el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop);
  }, [el, scrollEl]);
  const v = useVirtualizer({ count: rows.length, getScrollElement: () => scrollEl, estimateSize: () => 92, overscan: 8, scrollMargin: margin });
  return (
    <div ref={setEl} className="border-t border-line" style={{ height: v.getTotalSize(), position: "relative" }}>
      {v.getVirtualItems().map((it) => {
        const r = rows[it.index];
        return (
          <div key={r.id} className="absolute left-0 w-full" style={{ top: it.start - margin, height: 92 }}>
            <BookRow
              work={r}
              extra={
                <div className="mt-1 text-[11.5px] text-faint">
                  {r.reading_status && STATUS_LABEL[r.reading_status]}
                  {r.reading_status === "reading" && r.total_pages ? ` · ${pct(r.current_page, r.total_pages)}%` : ""}
                  {r.finish_date ? ` · finished ${fmtDate(r.finish_date, r.finish_date.length === 4 ? "year" : r.finish_date.length === 7 ? "month" : "day")}` : ""}
                  {` · added ${fmtDate(r.date_added.slice(0, 10))}`}
                </div>
              }
            />
          </div>
        );
      })}
    </div>
  );
}

function LibraryTable({ rows, sort, desc, onSort }: { rows: LibraryRow[]; sort: LibrarySort; desc: boolean; onSort: (s: LibrarySort) => void }) {
  const scrollEl = useScrollParent();
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [margin, setMargin] = useState(0);
  useEffect(() => {
    if (el && scrollEl) setMargin(el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop);
  }, [el, scrollEl]);
  const v = useVirtualizer({ count: rows.length, getScrollElement: () => scrollEl, estimateSize: () => 41, overscan: 12, scrollMargin: margin });
  const cols = "grid-cols-[minmax(0,2.4fr)_minmax(0,1.4fr)_64px_110px_92px_60px_100px_96px_32px]";
  const H = ({ s, children, right }: { s?: LibrarySort; children: string; right?: boolean }) => (
    <button
      disabled={!s}
      onClick={() => s && onSort(s)}
      className={cn("label truncate text-left", right && "text-right", s && "hover:text-ink", sort === s && "text-ink")}
    >
      {children}
      {sort === s ? (desc ? " ↓" : " ↑") : ""}
    </button>
  );
  return (
    <div>
      <div className={cn("sticky top-8 z-[5] grid gap-3 border-b border-line bg-bg py-2", cols)}>
        <H s="title">Title</H>
        <H s="author">Author</H>
        <H s="year" right>Year</H>
        <H>Status</H>
        <H s="rating">Rating</H>
        <H s="community" right>OL</H>
        <H s="progress">Progress</H>
        <H s="date_added" right>Added</H>
        <span />
      </div>
      <div ref={setEl} style={{ height: v.getTotalSize(), position: "relative" }}>
        {v.getVirtualItems().map((it) => {
          const r = rows[it.index];
          return (
            <div key={r.id} className={cn("group absolute left-0 grid w-full items-center gap-3 border-b border-line text-[13px] hover:bg-hover/50", cols)} style={{ top: it.start - margin, height: 41 }}>
              <Link to={`/book/${r.id}`} className="truncate font-serif text-[15px] text-ink hover:underline">
                {r.title}
              </Link>
              <span className="truncate text-muted">{firstAuthor(r.authors)}</span>
              <span className="tabular text-right text-faint">{r.first_publish_year ?? ""}</span>
              <span className="truncate text-muted">{r.reading_status ? STATUS_LABEL[r.reading_status] : ""}</span>
              <span>{r.rating != null && <Stars value={r.rating} size={10} />}</span>
              <span className="tabular text-right text-faint">{r.ol_rating?.toFixed(1) ?? ""}</span>
              <span>{r.reading_status === "reading" && r.total_pages ? <Progress value={pct(r.current_page, r.total_pages)} /> : null}</span>
              <span className="tabular text-right text-faint">{r.date_added.slice(0, 10)}</span>
              <BookMenuButton work={r} className="opacity-0 group-hover:opacity-100" />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FilterPopover({ filters, onChange, active }: { filters: LibraryFilters; onChange: (f: LibraryFilters) => void; active: number }) {
  const facets = useDbQuery(["library-facets"], libraryFacets);
  const set = (patch: Partial<LibraryFilters>) => onChange({ ...filters, ...patch });
  const num = (v: string) => (v === "" ? null : Number(v));
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button variant="outline">
          <SlidersHorizontal size={14} /> Filters{active ? <span className="tabular text-accent">{active}</span> : null}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className="z-50 w-[420px] rounded-sm border border-line bg-elev p-4 shadow-xl shadow-black/40 fade-in">
          <div className="grid grid-cols-2 gap-x-4 gap-y-3">
            <Field label="Author">
              <Select
                className="w-full"
                value={filters.authorId ?? 0}
                onChange={(v) => set({ authorId: v || null })}
                options={[{ value: 0, label: "Any" }, ...(facets.data?.authors ?? []).map((a) => ({ value: a.id, label: `${a.name} (${a.n})` }))]}
              />
            </Field>
            <Field label="Genre / subject">
              <Select
                className="w-full"
                value={filters.subjectId ?? 0}
                onChange={(v) => set({ subjectId: v || null })}
                options={[{ value: 0, label: "Any" }, ...(facets.data?.subjects ?? []).map((a) => ({ value: a.id, label: `${a.name} (${a.n})` }))]}
              />
            </Field>
            <Field label="Series">
              <Select
                className="w-full"
                value={filters.seriesId ?? 0}
                onChange={(v) => set({ seriesId: v || null })}
                options={[{ value: 0, label: "Any" }, ...(facets.data?.series ?? []).map((a) => ({ value: a.id, label: `${a.name} (${a.n})` }))]}
              />
            </Field>
            <Field label="Language">
              <Select
                className="w-full"
                value={filters.language ?? ""}
                onChange={(v) => set({ language: v || null })}
                options={[{ value: "", label: "Any" }, ...(facets.data?.languages ?? []).map((l) => ({ value: l.language, label: `${langName(l.language)} (${l.n})` }))]}
              />
            </Field>
            <Field label="Published from">
              <Input type="number" value={filters.yearFrom ?? ""} onChange={(e) => set({ yearFrom: num(e.target.value) })} placeholder={String(facets.data?.years?.min ?? "")} />
            </Field>
            <Field label="Published to">
              <Input type="number" value={filters.yearTo ?? ""} onChange={(e) => set({ yearTo: num(e.target.value) })} placeholder={String(facets.data?.years?.max ?? "")} />
            </Field>
            <Field label="Your rating at least">
              <Select
                className="w-full"
                value={filters.ratingMin ?? 0}
                onChange={(v) => set({ ratingMin: v || null })}
                options={[{ value: 0, label: "Any" }, ...[1, 2, 3, 3.5, 4, 4.5, 5].map((r) => ({ value: r, label: `${r} ★` }))]}
              />
            </Field>
            <Field label="Open Library rating at least">
              <Select
                className="w-full"
                value={filters.communityMin ?? 0}
                onChange={(v) => set({ communityMin: v || null })}
                options={[{ value: 0, label: "Any" }, ...[3, 3.5, 4, 4.5].map((r) => ({ value: r, label: `${r}` }))]}
              />
            </Field>
            <Field label="Added after">
              <Input type="date" value={filters.addedFrom ?? ""} onChange={(e) => set({ addedFrom: e.target.value || null })} />
            </Field>
            <Field label="Added before">
              <Input type="date" value={filters.addedTo ?? ""} onChange={(e) => set({ addedTo: e.target.value || null })} />
            </Field>
            <Field label="Finished after">
              <Input type="date" value={filters.finishedFrom ?? ""} onChange={(e) => set({ finishedFrom: e.target.value || null })} />
            </Field>
            <Field label="Finished before">
              <Input type="date" value={filters.finishedTo ?? ""} onChange={(e) => set({ finishedTo: e.target.value || null })} />
            </Field>
            <Field label="Format">
              <Select
                className="w-full"
                value={filters.format ?? ""}
                onChange={(v) => set({ format: (v || null) as BookFormat | null })}
                options={[{ value: "", label: "Any" }, ...["paperback", "hardcover", "ebook", "audiobook", "other"].map((f) => ({ value: f, label: f[0].toUpperCase() + f.slice(1) }))]}
              />
            </Field>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ShelfPicker({ shelves: list, value, onChange }: { shelves: { id: number; name: string; count: number }[]; value: number | null; onChange: (id: number | null) => void }) {
  const [manage, setManage] = useState(false);
  return (
    <>
      <Select
        aria-label="Shelf"
        value={value ?? 0}
        onChange={(v) => (v === -1 ? setManage(true) : onChange(v || null))}
        options={[{ value: 0, label: "All shelves" }, ...list.map((s) => ({ value: s.id, label: `${s.name} (${s.count})` })), { value: -1, label: "Manage shelves…" }]}
      />
      <ShelfManager open={manage} onOpenChange={setManage} shelves={list} />
    </>
  );
}

function ShelfManager({ open, onOpenChange, shelves: list }: { open: boolean; onOpenChange: (o: boolean) => void; shelves: { id: number; name: string; count: number }[] }) {
  const [name, setName] = useState("");
  const [del, setDel] = useState<{ id: number; name: string } | null>(null);
  const create = useDbMutation(() => createShelf(name), { success: "Shelf created" });
  const rename = useDbMutation(({ id, n }: { id: number; n: string }) => renameShelf(id, n));
  const remove = useDbMutation((id: number) => deleteShelf(id), { success: "Shelf deleted" });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Shelves" description="Shelves are your own tags. A book can sit on any number of them; assign from a book's page or right-click menu.">
      <form
        className="mb-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate(undefined);
          setName("");
        }}
      >
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="New shelf name" />
        <Button variant="primary" disabled={!name.trim()}>
          Add
        </Button>
      </form>
      <ul className="divide-y divide-line">
        {list.map((s) => (
          <li key={s.id} className="flex items-center gap-2 py-1.5">
            <input
              defaultValue={s.name}
              onBlur={(e) => e.target.value.trim() && e.target.value !== s.name && rename.mutate({ id: s.id, n: e.target.value })}
              className="flex-1 bg-transparent text-[13.5px] text-soft outline-none focus:text-ink"
            />
            <span className="tabular text-[12px] text-faint">{s.count}</span>
            <button className="p-1 text-faint hover:text-danger" onClick={() => setDel(s)} aria-label={`Delete ${s.name}`}>
              <X size={13} />
            </button>
          </li>
        ))}
      </ul>
      <Confirm
        open={!!del}
        onOpenChange={(o) => !o && setDel(null)}
        title={`Delete “${del?.name}”?`}
        body="Books on this shelf stay in your library."
        confirmLabel="Delete shelf"
        onConfirm={() => del && remove.mutate(del.id)}
      />
    </Dialog>
  );
}

function ManualBookDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const nav = useNavigate();
  const [f, setF] = useState({ title: "", author: "", year: "", pages: "", isbn: "" });
  const [status, setStatus] = useState<ReadingStatus>("want_to_read");
  const save = useDbMutation(async () => {
    const id = await createManualWork({
      title: f.title,
      author: f.author,
      year: f.year ? Number(f.year) : null,
      pages: f.pages ? Number(f.pages) : null,
      isbn: f.isbn.replace(/[^0-9X]/gi, "") || null,
    });
    await addToLibrary(id, status, { precision: status === "read" ? "unknown" : "day" });
    return id;
  }, { success: "Added to your library" });
  const valid = useMemo(() => f.title.trim() && f.author.trim(), [f]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Add a book by hand" description="For books the catalogue doesn't have. Search first: most published books are already there.">
      <div className="space-y-3">
        <Field label="Title">
          <Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus />
        </Field>
        <Field label="Author">
          <Input value={f.author} onChange={(e) => setF({ ...f, author: e.target.value })} />
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Year">
            <Input type="number" value={f.year} onChange={(e) => setF({ ...f, year: e.target.value })} />
          </Field>
          <Field label="Pages">
            <Input type="number" value={f.pages} onChange={(e) => setF({ ...f, pages: e.target.value })} />
          </Field>
          <Field label="ISBN">
            <Input value={f.isbn} onChange={(e) => setF({ ...f, isbn: e.target.value })} />
          </Field>
        </div>
        <Field label="Status">
          <Select value={status} onChange={setStatus} options={(Object.keys(STATUS_LABEL) as ReadingStatus[]).map((s) => ({ value: s, label: STATUS_LABEL[s] }))} className="w-full" />
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!valid}
            onClick={async () => {
              const id = await save.mutateAsync(undefined);
              onOpenChange(false);
              setF({ title: "", author: "", year: "", pages: "", isbn: "" });
              nav(`/book/${id}`);
            }}
          >
            Add book
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

