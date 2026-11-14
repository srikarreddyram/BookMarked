import { Plus } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { Cover } from "../components/book";
import { Button, Empty, PageHeader } from "../components/ui";
import { fmtRelative } from "../lib/format";
import { useDbMutation, useDbQuery } from "../lib/hooks";
import { createList, lists } from "../lib/repo/lists";

export default function Lists() {
  const q = useDbQuery(["lists"], lists);
  const nav = useNavigate();
  const create = useDbMutation(() => createList("Untitled list"));
  return (
    <div className="fade-in">
      <PageHeader title="Lists" sub="Ranked or unranked, independent of what you've read.">
        <Button variant="primary" onClick={async () => nav(`/lists/${await create.mutateAsync(undefined)}`)}>
          <Plus size={14} /> New list
        </Button>
      </PageHeader>
      {q.data && !q.data.length ? (
        <Empty>
          No lists yet. Try “Essential Agatha Christie”, “Books that changed my mind” or “To read in {new Date().getFullYear() + 1}”.
        </Empty>
      ) : (
        <div className="grid grid-cols-1 gap-x-12 md:grid-cols-2">
          {q.data?.map((l) => {
            const covers = (l.cover_ids ?? "").split(",").filter(Boolean).map(Number);
            return (
              <Link key={l.id} to={`/lists/${l.id}`} className="group flex gap-6 border-b border-line py-6">
                <div className="relative h-[108px] w-[176px] shrink-0">
                  {Array.from({ length: 5 }, (_, i) => (
                    <div key={i} className="absolute top-0 w-[72px] transition-transform duration-150 group-hover:-translate-y-0.5" style={{ left: i * 26, zIndex: 5 - i }}>
                      {covers[i] ? <Cover coverId={covers[i]} title="" size="S" /> : <div className="aspect-[2/3] rounded-xs border border-line bg-elev" />}
                    </div>
                  ))}
                </div>
                <div className="min-w-0 pt-1">
                  <h2 className="truncate font-serif text-[22px] leading-tight text-ink group-hover:underline decoration-line-strong underline-offset-4">{l.name}</h2>
                  <div className="tabular mt-1 text-[12px] text-faint">
                    {l.item_count} {l.item_count === 1 ? "book" : "books"} · updated {fmtRelative(l.updated_at)}
                  </div>
                  {l.description && <p className="mt-2 line-clamp-2 font-serif text-[14.5px] text-muted">{l.description}</p>}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
