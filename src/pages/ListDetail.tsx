import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Plus, Search, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Cover, Stars } from "../components/book";
import { Button, Checkbox, cn, Confirm, Dialog, Empty, Input, Select, Textarea } from "../components/ui";
import { firstAuthor, fmtDate } from "../lib/format";
import { useDbMutation, useDbQuery } from "../lib/hooks";
import { addToList, deleteList, getList, removeFromList, reorderList, setItemNote, updateList } from "../lib/repo/lists";
import { searchWorks } from "../lib/repo/search";
import type { WorkCard } from "../lib/types";

type Item = WorkCard & { item_id: number; position: number; note: string | null };

export default function ListDetail() {
  const id = Number(useParams().id);
  const nav = useNavigate();
  const q = useDbQuery(["list", id], () => getList(id));
  const [items, setItems] = useState<Item[]>([]);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [adding, setAdding] = useState(false);
  const [del, setDel] = useState(false);
  useEffect(() => {
    if (q.data) {
      setItems(q.data.items);
      setName(q.data.name);
      setDesc(q.data.description ?? "");
    }
  }, [q.data]);

  const save = useDbMutation((patch: Parameters<typeof updateList>[1]) => updateList(id, patch));
  const reorder = useDbMutation((ids: number[]) => reorderList(id, ids));
  const remove = useDbMutation((workId: number) => removeFromList(id, workId));
  const destroy = useDbMutation(() => deleteList(id), { success: "List deleted" });
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = items.findIndex((i) => i.id === e.active.id);
    const to = items.findIndex((i) => i.id === e.over!.id);
    const next = arrayMove(items, from, to);
    setItems(next);
    reorder.mutate(next.map((i) => i.id));
  };

  if (q.isLoading) return null;
  if (!q.data) return <Empty>List not found.</Empty>;
  const ranked = !!q.data.is_ranked;

  return (
    <div className="fade-in">
      <header className="mb-8 border-b border-line pb-6">
        <Link to="/lists" className="label hover:text-ink">
          ← Lists
        </Link>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name !== q.data!.name && save.mutate({ name })}
          className="display mt-3 w-full bg-transparent text-[44px] text-ink outline-none"
          aria-label="List name"
        />
        <Textarea
          value={desc}
          onChange={(e) => setDesc(e.target.value)}
          onBlur={() => desc !== (q.data!.description ?? "") && save.mutate({ description: desc })}
          rows={2}
          placeholder="Add a description…"
          className="mt-2 max-w-[720px] resize-none border-transparent bg-transparent px-0 font-serif text-[16px] text-muted focus:border-transparent"
        />
        <div className="mt-3 flex items-center gap-4 text-[12.5px] text-muted">
          <span className="tabular">{items.length} books</span>
          <span className="text-faint">Created {fmtDate(q.data.created_at.slice(0, 10))}</span>
          <Checkbox checked={ranked} onChange={(v) => save.mutate({ is_ranked: v })} label="Ranked" />
          <Select
            aria-label="Who can see this list"
            value={q.data.visibility}
            onChange={(v) => save.mutate({ visibility: v })}
            options={[
              { value: "private", label: "Only me" },
              { value: "friends", label: "Friends can see" },
              { value: "public", label: "Public" },
            ]}
          />
          <div className="ml-auto flex gap-2">
            <Button variant="primary" onClick={() => setAdding(true)}>
              <Plus size={14} /> Add books
            </Button>
            <Button variant="ghost" onClick={() => setDel(true)}>
              <Trash2 size={14} /> Delete
            </Button>
          </div>
        </div>
      </header>

      {!items.length ? (
        <Empty action={<Button onClick={() => setAdding(true)}>Add books</Button>}>An empty list. Any book in the catalogue can go here, read or not.</Empty>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
            <ol>
              {items.map((it, i) => (
                <SortableRow key={it.id} item={it} rank={ranked ? i + 1 : null} onRemove={() => remove.mutate(it.id)} />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}
      <p className="mt-4 text-[11.5px] text-faint">Drag to reorder, or focus a handle and use Space and the arrow keys.</p>

      <AddBooksDialog open={adding} onOpenChange={setAdding} listId={id} existing={new Set(items.map((i) => i.id))} />
      <Confirm
        open={del}
        onOpenChange={setDel}
        title={`Delete “${q.data.name}”?`}
        body="The list is removed. The books themselves stay in your library and the catalogue."
        confirmLabel="Delete list"
        onConfirm={async () => {
          await destroy.mutateAsync(undefined);
          nav("/lists");
        }}
      />
    </div>
  );
}

function SortableRow({ item, rank, onRemove }: { item: Item; rank: number | null; onRemove: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const [note, setNote] = useState(item.note ?? "");
  const saveNote = useDbMutation(() => setItemNote(item.item_id, note));
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn("group flex items-center gap-4 border-b border-line bg-bg py-3", isDragging && "relative z-10 shadow-xl shadow-black/40")}
    >
      <button {...attributes} {...listeners} className="cursor-grab p-1 text-faint hover:text-ink active:cursor-grabbing" aria-label="Reorder">
        <GripVertical size={15} />
      </button>
      {rank != null && <span className="tabular w-8 text-right font-serif text-[24px] text-faint">{rank}</span>}
      <Link to={`/book/${item.id}`} className="w-12 shrink-0">
        <Cover coverId={item.primary_cover_id} title={item.title} size="S" />
      </Link>
      <div className="min-w-0 flex-1">
        <Link to={`/book/${item.id}`} className="block truncate font-serif text-[18px] text-ink hover:underline">
          {item.title}
        </Link>
        <div className="text-[12.5px] text-muted">
          {firstAuthor(item.authors)}
          {item.first_publish_year ? ` · ${item.first_publish_year}` : ""}
        </div>
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => note !== (item.note ?? "") && saveNote.mutate(undefined)}
          placeholder="Add a note"
          className="mt-1 w-full bg-transparent font-serif text-[13.5px] italic text-muted outline-none placeholder:text-transparent group-hover:placeholder:text-faint focus:placeholder:text-faint"
        />
      </div>
      <Stars value={item.rating} size={11} />
      <button onClick={onRemove} className="p-1 text-faint opacity-0 hover:text-danger group-hover:opacity-100" aria-label="Remove from list">
        <X size={14} />
      </button>
    </li>
  );
}

function AddBooksDialog({ open, onOpenChange, listId, existing }: { open: boolean; onOpenChange: (o: boolean) => void; listId: number; existing: Set<number> }) {
  const [q, setQ] = useState("");
  const [deb, setDeb] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDeb(q), 120);
    return () => clearTimeout(t);
  }, [q]);
  const res = useDbQuery(["list-add-search", deb], () => searchWorks(deb, { limit: 12 }), deb.trim().length > 0);
  const add = useDbMutation((workId: number) => addToList(listId, workId));
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Add books" wide>
      <div className="mb-3 flex items-center gap-2">
        <Search size={15} className="text-faint" />
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the catalogue" className="h-9 border-0 bg-transparent font-serif text-[17px]" />
      </div>
      <ul className="divide-y divide-line">
        {res.data?.works.map((w) => (
          <li key={w.id} className="flex items-center gap-3 py-2">
            <div className="w-8">
              <Cover coverId={w.primary_cover_id} title={w.title} size="S" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate font-serif text-[15px] text-ink">{w.title}</div>
              <div className="truncate text-[12px] text-muted">
                {firstAuthor(w.authors)}
                {w.first_publish_year ? ` · ${w.first_publish_year}` : ""}
              </div>
            </div>
            {existing.has(w.id) ? (
              <span className="text-[12px] text-accent">On list</span>
            ) : (
              <Button size="sm" onClick={() => add.mutate(w.id)}>
                Add
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
