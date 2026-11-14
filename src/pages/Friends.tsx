import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Avatar, EventItem } from "../components/social";
import { Button, Empty, Input, PageHeader, Tabs } from "../components/ui";
import { fmtRelative } from "../lib/format";
import { getAccount, social, type Relation } from "../lib/social";

type Tab = "feed" | "friends" | "requests" | "find";

export default function Friends() {
  const account = useQuery({ queryKey: ["account"], queryFn: getAccount });
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab) ?? "feed";
  const requests = useQuery({ queryKey: ["social", "requests"], queryFn: social.requests, enabled: !!account.data, refetchInterval: 60_000 });

  if (account.isLoading) return null;
  if (!account.data) return <SignedOut />;
  return (
    <div className="fade-in">
      <PageHeader title="Friends" sub={`Signed in as @${account.data.user.username} on ${new URL(account.data.server).host}`} />
      <Tabs
        value={tab}
        onChange={(t) => setParams(t === "feed" ? {} : { tab: t })}
        items={[
          { value: "feed", label: "Activity" },
          { value: "friends", label: "Friends" },
          { value: "requests", label: "Requests", count: requests.data?.incoming.length || undefined },
          { value: "find", label: "Find people" },
        ]}
      />
      <div className="pt-6">
        {tab === "feed" && <Feed />}
        {tab === "friends" && <FriendList />}
        {tab === "requests" && <Requests />}
        {tab === "find" && <Find />}
      </div>
    </div>
  );
}

function SignedOut() {
  return (
    <div className="fade-in">
      <PageHeader title="Friends" />
      <div className="max-w-[620px]">
        <p className="prose-literary text-[19px]">
          Follow what your friends are reading: what they've started, finished and rated, their reviews and their lists. They see yours,
          but only what you choose to share.
        </p>
        <ul className="mt-6 space-y-2 text-[13.5px] text-muted">
          <li>Your library stays on this Mac. The server only holds what you share.</li>
          <li>Each review and list can be private, friends-only or public.</li>
          <li>Notes, reading sessions, shelves and goals are never uploaded.</li>
        </ul>
        <Link to="/settings#account" className="mt-8 inline-flex h-10 items-center rounded-sm bg-accent px-5 text-[14px] font-medium text-accent-ink hover:bg-accent-strong">
          Create an account or sign in
        </Link>
      </div>
    </div>
  );
}

function useSocialError(error: unknown) {
  return error ? <Empty>{error instanceof Error ? error.message : "Couldn't reach the server."}</Empty> : null;
}

function Feed() {
  const q = useInfiniteQuery({
    queryKey: ["social", "feed"],
    queryFn: ({ pageParam }) => social.feed(pageParam || undefined),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next ?? undefined,
    refetchInterval: 120_000,
  });
  const err = useSocialError(q.error);
  if (err) return err;
  const events = q.data?.pages.flatMap((p) => p.events) ?? [];
  if (q.data && !events.length)
    return (
      <Empty action={<Link to="/friends?tab=find" className="text-[13px] text-accent hover:underline">Find friends</Link>}>
        Nothing yet. When your friends start, finish, rate or review books, it appears here.
      </Empty>
    );
  return (
    <div className="max-w-[760px]">
      <ul>{events.map((e) => <EventItem key={e.id} e={e} />)}</ul>
      {q.hasNextPage && (
        <div className="mt-6 text-center">
          <Button variant="ghost" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
            Older activity
          </Button>
        </div>
      )}
    </div>
  );
}

function FriendList() {
  const q = useQuery({ queryKey: ["social", "friends"], queryFn: social.friends });
  const err = useSocialError(q.error);
  if (err) return err;
  if (q.data && !q.data.length) return <Empty action={<Link to="/friends?tab=find" className="text-[13px] text-accent hover:underline">Find people</Link>}>No friends yet.</Empty>;
  return (
    <div className="grid grid-cols-1 gap-x-12 md:grid-cols-2">
      {q.data?.map((f) => (
        <Link key={f.username} to={`/people/${f.username}`} className="group flex items-center gap-4 border-b border-line py-4">
          <Avatar name={f.display_name} username={f.username} size={48} />
          <div className="min-w-0 flex-1">
            <div className="truncate font-serif text-[18px] text-ink group-hover:underline">{f.display_name}</div>
            <div className="text-[12.5px] text-muted">
              @{f.username}
              {f.read_this_year != null && ` · ${f.read_this_year} read this year`}
            </div>
          </div>
          <span className="text-[11.5px] text-faint">friends {fmtRelative(f.since)}</span>
        </Link>
      ))}
    </div>
  );
}

function Requests() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["social", "requests"], queryFn: social.requests });
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg);
      qc.invalidateQueries({ queryKey: ["social"] });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const err = useSocialError(q.error);
  if (err) return err;
  return (
    <div className="max-w-[720px]">
      <h3 className="label mb-2">Incoming</h3>
      {q.data && !q.data.incoming.length && <p className="mb-8 text-[13px] text-faint">No pending requests.</p>}
      <ul className="mb-10">
        {q.data?.incoming.map((u) => (
          <li key={u.username} className="flex items-center gap-4 border-b border-line py-3">
            <Avatar name={u.display_name} username={u.username} size={40} />
            <Link to={`/people/${u.username}`} className="min-w-0 flex-1">
              <div className="truncate text-[14.5px] text-ink hover:underline">{u.display_name}</div>
              <div className="text-[12px] text-muted">@{u.username} · {fmtRelative(u.at)}</div>
            </Link>
            <Button size="sm" variant="primary" onClick={() => act(() => social.accept(u.username), `You and ${u.display_name} are now friends`)}>
              Accept
            </Button>
            <Button size="sm" variant="ghost" onClick={() => act(() => social.decline(u.username), "Request declined")}>
              Decline
            </Button>
          </li>
        ))}
      </ul>
      <h3 className="label mb-2">Sent</h3>
      {q.data && !q.data.outgoing.length && <p className="text-[13px] text-faint">None.</p>}
      <ul>
        {q.data?.outgoing.map((u) => (
          <li key={u.username} className="flex items-center gap-4 border-b border-line py-3">
            <Avatar name={u.display_name} username={u.username} size={32} />
            <div className="min-w-0 flex-1 text-[13.5px] text-soft">
              {u.display_name} <span className="text-faint">@{u.username}</span>
            </div>
            <Button size="sm" variant="ghost" onClick={() => act(() => social.decline(u.username), "Request cancelled")}>
              Cancel
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RelationButton({ username, name, relation }: { username: string; name: string; relation: Relation }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    try {
      await fn();
      toast(msg);
      qc.invalidateQueries({ queryKey: ["social"] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (relation === "self") return null;
  if (relation === "friend")
    return (
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => confirm(`Remove ${name} from your friends?`) && run(() => social.unfriend(username), "Removed")}>
        Friends ✓
      </Button>
    );
  if (relation === "outgoing")
    return (
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => social.decline(username), "Request cancelled")}>
        Requested
      </Button>
    );
  if (relation === "incoming")
    return (
      <Button size="sm" variant="primary" disabled={busy} onClick={() => run(() => social.accept(username), `You and ${name} are now friends`)}>
        Accept request
      </Button>
    );
  return (
    <Button size="sm" variant="primary" disabled={busy} onClick={() => run(() => social.request(username), `Friend request sent to ${name}`)}>
      <UserPlus size={13} /> Add friend
    </Button>
  );
}

function Find() {
  const [q, setQ] = useState("");
  const [deb, setDeb] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDeb(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const res = useQuery({ queryKey: ["social", "search", deb], queryFn: () => social.search(deb), enabled: deb.length >= 2 });
  return (
    <div className="max-w-[720px]">
      <div className="mb-5 flex items-center gap-3 border-b border-line-strong pb-1">
        <Search size={18} className="text-faint" />
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by username or name" className="h-12 border-0 bg-transparent px-0 font-serif text-[20px]" />
      </div>
      {res.error ? <Empty>{(res.error as Error).message}</Empty> : null}
      {res.data && !res.data.length && <Empty>No one found. Private profiles only appear for an exact username.</Empty>}
      <ul>
        {res.data?.map((u) => (
          <li key={u.username} className="flex items-center gap-4 border-b border-line py-3">
            <Avatar name={u.display_name} username={u.username} size={40} />
            <Link to={`/people/${u.username}`} className="min-w-0 flex-1">
              <div className="truncate text-[14.5px] text-ink hover:underline">{u.display_name}</div>
              <div className="text-[12px] text-muted">@{u.username}</div>
            </Link>
            <RelationButton username={u.username} name={u.display_name} relation={u.relation} />
          </li>
        ))}
      </ul>
    </div>
  );
}
