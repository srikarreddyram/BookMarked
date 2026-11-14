import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Cover } from "../components/book";
import { Avatar } from "../components/social";
import { ShortcutList } from "../components/shell";
import { Button, Checkbox, cn, Confirm, Dialog, Field, Input, PageHeader, Section } from "../components/ui";
import { firstAuthor, fmtDate, fmtNum, fmtRelative } from "../lib/format";
import { queryClient, useDbMutation, useDbQuery } from "../lib/hooks";
import { cmd, isTauri, openTextFile, pickFile, saveFile } from "../lib/platform";
import { catalogueCounts } from "../lib/repo/catalogue";
import {
  applyCsvImport, exportDiaryCsv, exportJson, exportLibraryCsv, exportListsCsv, exportReviewsCsv, importJson, matchCsv, normaliseCsvRows,
  parseCsv, type CsvMatch, type ExportFile,
} from "../lib/repo/io";
import { getGoal, getSetting, setGoal, setSetting } from "../lib/repo/settings";
import {
  DEFAULT_SERVER, deleteAccount, getAccount, onSyncState, signIn, signOut, signUp, startSyncLoop, syncNow, updateProfile, type Account, type SyncState,
} from "../lib/social";
import { disableLibrarySync, enableLibrarySync, isLibrarySyncOn } from "../lib/vault";

interface AppInfo {
  data_dir: string;
  db_path: string;
  db_size_bytes: number;
  backups_dir: string;
  cover_cache_bytes: number;
  schema_version: number;
  version: string;
}
interface BackupInfo {
  path: string;
  file_name: string;
  size_bytes: number;
  created_at: string;
  kind: string;
}

const YEAR = new Date().getFullYear();
const mb = (b: number) => `${(b / 1e6).toFixed(1)} MB`;
const stamp = () => new Date().toISOString().slice(0, 10);

export default function Settings() {
  return (
    <div className="fade-in">
      <PageHeader title="Settings & data" sub="Your library lives on this computer. When signed in, only what you choose to share is sent to your server." />
      <div className="max-w-[760px]">
        <AccountSection />
        <GoalSettings />
        <Appearance />
        <Backups />
        <ExportImport />
        <Catalogue />
        <Section title="Keyboard">
          <ShortcutList />
        </Section>
      </div>
    </div>
  );
}

function GoalSettings() {
  const goal = useDbQuery(["goal", YEAR], () => getGoal(YEAR));
  const [books, setBooks] = useState<string | null>(null);
  const [pages, setPages] = useState<string | null>(null);
  const save = useDbMutation(() => setGoal(YEAR, Number(books ?? goal.data?.target_books) || null, Number(pages ?? goal.data?.target_pages) || null), {
    success: "Goal saved",
  });
  return (
    <Section title={`Reading goal for ${YEAR}`}>
      <form
        className="flex items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        <Field label="Books">
          <Input type="number" min={0} className="w-28" value={books ?? goal.data?.target_books ?? ""} onChange={(e) => setBooks(e.target.value)} />
        </Field>
        <Field label="Pages (optional)">
          <Input type="number" min={0} className="w-36" value={pages ?? goal.data?.target_pages ?? ""} onChange={(e) => setPages(e.target.value)} />
        </Field>
        <Button variant="primary">Save</Button>
      </form>
    </Section>
  );
}

function Appearance() {
  const theme = useDbQuery(["setting", "theme"], () => getSetting<"dark" | "light">("theme", "dark"));
  const set = useDbMutation(async (t: "dark" | "light") => {
    await setSetting("theme", t);
    document.documentElement.dataset.theme = t;
  });
  return (
    <Section title="Appearance">
      <div className="flex gap-2">
        {(["dark", "light"] as const).map((t) => (
          <button
            key={t}
            onClick={() => set.mutate(t)}
            className={cn("h-8 rounded-sm border px-4 text-[13px] capitalize", theme.data === t ? "border-accent text-ink" : "border-line text-muted hover:text-ink")}
          >
            {t}
          </button>
        ))}
      </div>
    </Section>
  );
}

function Backups() {
  const info = useDbQuery(["app-info"], () => cmd<AppInfo>("app_info"));
  const list = useDbQuery(["backups"], () => cmd<BackupInfo[]>("list_backups"));
  const [restore, setRestore] = useState<string | null>(null);
  const backup = useDbMutation(() => cmd<string>("backup_now", { kind: "manual" }), { success: (p) => `Backup saved: ${p.split("/").pop()}` });
  const doRestore = useDbMutation(async (path: string) => {
    const safety = await cmd<string>("restore_backup", { path });
    queryClient.clear();
    return safety;
  }, { success: (s) => `Restored. Your previous data was kept as ${s.split("/").pop()}` });
  const del = useDbMutation((path: string) => cmd("delete_backup", { path }));
  return (
    <Section title="Backups" note={info.data ? `database ${mb(info.data.db_size_bytes)} · image cache ${mb(info.data.cover_cache_bytes)}` : undefined}>
      <p className="mb-4 text-[13px] leading-relaxed text-muted">
        A backup is a complete copy of the database: catalogue and your data. One is made automatically each day you open Bookmarked (the last
        ten are kept). Restoring always saves your current data first.
      </p>
      <div className="mb-4 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => backup.mutate(undefined)} disabled={!isTauri || backup.isPending}>
          {backup.isPending ? "Backing up…" : "Back up now"}
        </Button>
        <Button
          disabled={!isTauri}
          onClick={async () => {
            const p = await pickFile([{ name: "Bookmarked backup", extensions: ["db", "sqlite"] }]);
            if (p) setRestore(p);
          }}
        >
          Restore from file…
        </Button>
        {info.data && isTauri && (
          <Button variant="ghost" onClick={() => cmd("reveal_data_dir")}>
            Show data folder
          </Button>
        )}
      </div>
      {!!list.data?.length && (
        <ul className="border-t border-line">
          {list.data.map((b) => (
            <li key={b.path} className="group flex items-center gap-4 border-b border-line py-2 text-[13px]">
              <span className="w-16 text-[11.5px] uppercase tracking-wider text-faint">{b.kind}</span>
              <span className="tabular flex-1 text-soft">
                {fmtDate(b.created_at.slice(0, 10))} {b.created_at.slice(11, 16)}
              </span>
              <span className="tabular text-faint">{mb(b.size_bytes)}</span>
              <button className="text-[12px] text-muted hover:text-ink" onClick={() => setRestore(b.path)}>
                Restore
              </button>
              <button className="text-[12px] text-faint opacity-0 hover:text-danger group-hover:opacity-100" onClick={() => del.mutate(b.path)}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      {info.data && <p className="selectable mt-3 text-[11.5px] text-faint">{info.data.data_dir}</p>}
      <Confirm
        open={!!restore}
        onOpenChange={(o) => !o && setRestore(null)}
        title="Restore this backup?"
        body={
          <>
            Your current library will be replaced by <span className="text-ink">{restore?.split("/").pop()}</span>. A safety backup of what you have now is
            written first, so this can be undone.
          </>
        }
        confirmLabel="Restore"
        onConfirm={() => restore && doRestore.mutate(restore)}
      />
    </Section>
  );
}

function ExportImport() {
  const [csvMatches, setCsvMatches] = useState<CsvMatch[] | null>(null);
  const [busy, setBusy] = useState(false);
  const exp = async (name: string, text: Promise<string>, ext: string) => {
    const path = await saveFile(name, { text: await text }, [{ name: ext.toUpperCase(), extensions: [ext] }]);
    if (path) toast(`Exported ${path.split("/").pop()}`);
  };
  const importJsonFile = useDbMutation(async () => {
    const f = await openTextFile([{ name: "Bookmarked export", extensions: ["json"] }]);
    if (!f) return null;
    return importJson(JSON.parse(f.text) as ExportFile);
  }, {
    success: (s) => (s ? `Imported ${s.added} books and ${s.lists} lists (${s.skipped_existing} already in your library)` : "Cancelled"),
  });

  return (
    <Section title="Export & import">
      <div className="grid grid-cols-1 gap-y-3 text-[13px] md:grid-cols-[180px_1fr]">
        <span className="text-muted">Everything</span>
        <div>
          <Button size="sm" onClick={() => exp(`bookmarked-${stamp()}.json`, exportJson().then((j) => JSON.stringify(j, null, 2)), "json")}>
            Export JSON
          </Button>
          <span className="ml-3 text-[12px] text-faint">Library, ratings, reviews, notes, reads, sessions, shelves, lists, goals</span>
        </div>
        <span className="text-muted">Spreadsheets</span>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => exp(`bookmarked-library-${stamp()}.csv`, exportLibraryCsv(), "csv")}>
            Library CSV
          </Button>
          <Button size="sm" onClick={() => exp(`bookmarked-reviews-${stamp()}.csv`, exportReviewsCsv(), "csv")}>
            Reviews CSV
          </Button>
          <Button size="sm" onClick={() => exp(`bookmarked-history-${stamp()}.csv`, exportDiaryCsv(), "csv")}>
            Reading history CSV
          </Button>
          <Button size="sm" onClick={() => exp(`bookmarked-lists-${stamp()}.csv`, exportListsCsv(), "csv")}>
            Lists CSV
          </Button>
        </div>
        <span className="text-muted">Import</span>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => importJsonFile.mutate(undefined)}>
            Bookmarked JSON…
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={async () => {
              const f = await openTextFile([{ name: "CSV", extensions: ["csv"] }]);
              if (!f) return;
              setBusy(true);
              try {
                const rows = normaliseCsvRows(parseCsv(f.text));
                if (!rows.length) throw new Error("No rows with a Title column found");
                setCsvMatches(await matchCsv(rows));
              } catch (e) {
                toast.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Matching…" : "CSV reading list…"}
          </Button>
          <span className="text-[12px] text-faint">Goodreads exports work as-is. Uncertain matches are shown for you to confirm.</span>
        </div>
      </div>
      {csvMatches && <CsvReview matches={csvMatches} onClose={() => setCsvMatches(null)} />}
    </Section>
  );
}

function CsvReview({ matches, onClose }: { matches: CsvMatch[]; onClose: () => void }) {
  const [choice, setChoice] = useState<Record<number, number | "manual" | "skip">>(() =>
    Object.fromEntries(matches.map((m, i) => [i, m.workId ?? (m.kind === "none" ? "skip" : "skip")])),
  );
  const apply = useDbMutation(
    () =>
      applyCsvImport(
        matches
          .map((m, i) => ({ m, c: choice[i] }))
          .filter(({ c }) => c !== "skip")
          .map(({ m, c }) => ({ book: m.book, workId: typeof c === "number" ? c : null, createManual: c === "manual" })),
      ),
    { success: (s) => `Imported ${s.added} books${s.created_manual ? `, ${s.created_manual} added by hand` : ""}${s.skipped_existing ? `, ${s.skipped_existing} already in library` : ""}` },
  );
  const sure = matches.filter((m) => m.kind === "isbn" || m.kind === "exact").length;
  const [onlyUnsure, setOnlyUnsure] = useState(true);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Review import" description={`${sure} of ${matches.length} matched exactly by ISBN or title and author. Confirm the rest.`} wide>
      <div className="mb-3">
        <Checkbox checked={onlyUnsure} onChange={setOnlyUnsure} label="Show only rows that need a decision" />
      </div>
      <ul className="divide-y divide-line">
        {matches.map((m, i) =>
          onlyUnsure && (m.kind === "isbn" || m.kind === "exact") ? null : (
            <li key={i} className="py-3">
              <div className="flex items-baseline gap-2 text-[13.5px]">
                <span className="font-serif text-[15.5px] text-ink">{m.book.title}</span>
                <span className="text-muted">{m.book.author}</span>
                <span className={cn("ml-auto text-[11px] uppercase tracking-wider", m.kind === "isbn" || m.kind === "exact" ? "text-accent" : "text-gold")}>
                  {m.kind === "isbn" ? "ISBN match" : m.kind === "exact" ? "Exact match" : m.kind === "uncertain" ? "Choose" : "Not found"}
                </span>
              </div>
              {(m.kind === "uncertain" || m.kind === "none") && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {m.candidates.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => setChoice({ ...choice, [i]: c.id })}
                      className={cn("flex w-[210px] items-center gap-2 rounded-sm border p-1.5 text-left", choice[i] === c.id ? "border-accent" : "border-line hover:border-line-strong")}
                    >
                      <div className="w-7">
                        <Cover coverId={c.primary_cover_id} title={c.title} size="S" />
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] text-soft">{c.title}</div>
                        <div className="truncate text-[11px] text-faint">
                          {firstAuthor(c.authors)} {c.first_publish_year ? `· ${c.first_publish_year}` : ""}
                        </div>
                      </div>
                    </button>
                  ))}
                  <button
                    onClick={() => setChoice({ ...choice, [i]: "manual" })}
                    className={cn("rounded-sm border px-3 text-[12px]", choice[i] === "manual" ? "border-accent text-ink" : "border-line text-muted")}
                  >
                    Add by hand
                  </button>
                  <button
                    onClick={() => setChoice({ ...choice, [i]: "skip" })}
                    className={cn("rounded-sm border px-3 text-[12px]", choice[i] === "skip" ? "border-line-strong text-ink" : "border-line text-faint")}
                  >
                    Skip
                  </button>
                </div>
              )}
            </li>
          ),
        )}
      </ul>
      <div className="mt-4 flex items-center justify-end gap-2 border-t border-line pt-4">
        <span className="tabular mr-auto text-[12px] text-faint">{Object.values(choice).filter((c) => c !== "skip").length} will be imported</span>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={async () => {
            await apply.mutateAsync(undefined);
            onClose();
          }}
        >
          Import
        </Button>
      </div>
    </Dialog>
  );
}

function Catalogue() {
  const c = useDbQuery(["catalogue-counts"], catalogueCounts);
  return (
    <Section title="Catalogue">
      {c.data && (
        <p className="mb-4 font-serif text-[17px] text-soft">
          {fmtNum(c.data.works)} works by {fmtNum(c.data.authors)} authors, {fmtNum(c.data.editions)} editions and {fmtNum(c.data.series)} series.
          {c.data.last_import && <span className="text-muted"> Last imported {fmtDate(c.data.last_import.slice(0, 10))}.</span>}
        </p>
      )}
      <p className="text-[12.5px] leading-relaxed text-muted">
        Refresh or extend the catalogue with the importer (<code className="text-soft">importer/</code>, run{" "}
        <code className="text-soft">uv run bookmarked-import all</code>). It never touches your personal data.
      </p>
      <h3 className="label mb-2 mt-6">Sources & attribution</h3>
      <ul className="space-y-1.5 text-[12.5px] text-muted">
        <li>
          Bibliographic data, covers and community ratings: <span className="text-soft">Open Library</span> (Internet Archive). Data CC0; covers fetched on
          demand for personal use.
        </li>
        <li>
          Author facts, series and awards: <span className="text-soft">Wikidata</span> (CC0).
        </li>
        <li>
          Author portraits: <span className="text-soft">Wikimedia Commons</span>; each portrait's author and licence are shown beneath it.
        </li>
        <li>
          Ratings from <span className="text-soft">Google Books</span> appear where enrichment has been run, always labelled by source.
        </li>
      </ul>
    </Section>
  );
}

// ───────────── Account (PRD Addendum A) ─────────────

function AccountSection() {
  const qc = useQueryClient();
  const account = useQuery({ queryKey: ["account"], queryFn: getAccount });
  const [sync, setSync] = useState<SyncState | null>(null);
  useEffect(() => onSyncState(setSync), []);
  const refresh = () => qc.invalidateQueries();

  return (
    <section id="account" className="mb-11 scroll-mt-12">
      <div className="mb-4 flex items-baseline gap-3 border-b border-line pb-2">
        <h2 className="label text-soft">Account & friends</h2>
      </div>
      {account.data ? <SignedIn account={account.data} sync={sync} onChange={refresh} /> : <SignInForms onDone={() => (refresh(), startSyncLoop())} />}
    </section>
  );
}

function SignInForms({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<"signup" | "signin">("signup");
  const [server, setServer] = useState(DEFAULT_SERVER);
  const [f, setF] = useState({ username: "", display_name: "", email: "", password: "", login: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (mode === "signup") await signUp(server.trim(), { username: f.username.trim().toLowerCase(), display_name: f.display_name.trim(), email: f.email.trim(), password: f.password });
      else await signIn(server.trim(), f.login.trim(), f.password);
      toast(mode === "signup" ? "Account created. Your shared reading is syncing." : "Signed in");
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <p className="mb-5 text-[13px] leading-relaxed text-muted">
        An account lets friends follow your reading. Your library stays on this Mac; only statuses, dates, ratings, favourites and the reviews and lists you
        mark as friends or public are shared. Notes, sessions, shelves and goals are never uploaded.
      </p>
      <div className="mb-4 flex gap-5 text-[13px]">
        {(["signup", "signin"] as const).map((m) => (
          <button key={m} onClick={() => setMode(m)} className={cn("border-b pb-1", mode === m ? "border-ink text-ink" : "border-transparent text-muted hover:text-soft")}>
            {m === "signup" ? "Create account" : "Sign in"}
          </button>
        ))}
      </div>
      <form
        className="grid max-w-[520px] grid-cols-2 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {mode === "signup" ? (
          <>
            <Field label="Username">
              <Input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} placeholder="e.g. tej_reads" autoComplete="username" />
            </Field>
            <Field label="Display name">
              <Input value={f.display_name} onChange={(e) => setF({ ...f, display_name: e.target.value })} placeholder="Shown to friends" />
            </Field>
            <div className="col-span-2">
              <Field label="Email">
                <Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" />
              </Field>
            </div>
          </>
        ) : (
          <div className="col-span-2">
            <Field label="Username or email">
              <Input value={f.login} onChange={(e) => setF({ ...f, login: e.target.value })} autoComplete="username" />
            </Field>
          </div>
        )}
        <div className="col-span-2">
          <Field label="Password" hint={mode === "signup" ? "At least 10 characters." : undefined}>
            <Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete={mode === "signup" ? "new-password" : "current-password"} />
          </Field>
        </div>
        <div className="col-span-2">
          <Field label="Server" hint="Everyone who wants to be friends must use the same server. See server/README.md to host one.">
            <Input value={server} onChange={(e) => setServer(e.target.value)} />
          </Field>
        </div>
        {error && <p className="col-span-2 text-[12.5px] text-danger">{error}</p>}
        <div className="col-span-2">
          <Button variant="primary" disabled={busy}>
            {busy ? "Please wait…" : mode === "signup" ? "Create account" : "Sign in"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function SignedIn({ account, sync, onChange }: { account: Account; sync: SyncState | null; onChange: () => void }) {
  const u = account.user;
  const [del, setDel] = useState(false);
  const [pw, setPw] = useState("");
  const update = async (patch: Parameters<typeof updateProfile>[0]) => {
    try {
      await updateProfile(patch);
      onChange();
      toast("Saved");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const statusLine =
    sync?.status === "syncing" ? "Syncing…" : sync?.status === "offline" ? "Server unreachable. Will retry." : sync?.status === "error" ? `Sync failed: ${sync.message}` : sync?.at ? `Synced ${fmtRelative(sync.at.replace("T", " ").slice(0, 19))}` : "Not synced yet";
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-4">
        <Avatar name={u.display_name} username={u.username} size={52} />
        <div className="min-w-0 flex-1">
          <div className="font-serif text-[20px] text-ink">{u.display_name}</div>
          <div className="text-[12.5px] text-muted">
            @{u.username} · {u.email} · {new URL(account.server).host}
          </div>
        </div>
        <Link to={`/people/${u.username}`} className="text-[12.5px] text-muted hover:text-ink">
          View my profile
        </Link>
      </div>
      <div className="grid grid-cols-1 items-start gap-y-2 text-[13px] md:grid-cols-[180px_1fr] md:items-center md:gap-y-3">
        <span className="text-muted">Who can see my profile</span>
        <div className="flex gap-2">
          {(["private", "friends", "public"] as const).map((v) => (
            <button
              key={v}
              onClick={() => update({ profile_visibility: v })}
              className={cn("h-8 rounded-sm border px-3 capitalize", u.profile_visibility === v ? "border-accent text-ink" : "border-line text-muted hover:text-ink")}
            >
              {v === "friends" ? "Friends only" : v}
            </button>
          ))}
        </div>
        <span className="text-muted">Share reading activity</span>
        <Checkbox checked={u.share_activity} onChange={(v) => update({ share_activity: v })} label="Statuses, dates, ratings and favourites" />
        <span className="text-muted">My devices</span>
        <LibrarySyncToggle account={account} />
        <span className="text-muted">Sync</span>
        <div className="flex items-center gap-3">
          <span className={cn(sync?.status === "error" || sync?.status === "offline" ? "text-gold" : "text-soft")}>{statusLine}</span>
          <Button size="sm" onClick={() => syncNow()} disabled={sync?.status === "syncing"}>
            Sync now
          </Button>
        </div>
      </div>
      <p className="text-[12px] leading-relaxed text-faint">
        Reviews and lists default to friends-only; change each one from its own page. Anything marked private never leaves this Mac.
      </p>
      <div className="flex gap-2 border-t border-line pt-4">
        <Button
          variant="outline"
          onClick={async () => {
            await signOut();
            onChange();
            toast("Signed out. Your library stays on this Mac.");
          }}
        >
          Sign out
        </Button>
        <Button variant="ghost" className="text-danger" onClick={() => setDel(true)}>
          Delete account…
        </Button>
      </div>
      <Dialog open={del} onOpenChange={setDel} title="Delete your account?" description="Everything you've shared is removed from the server, and friends lose access. Your local library is untouched.">
        <Field label="Confirm with your password">
          <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
        </Field>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setDel(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={!pw}
            onClick={async () => {
              try {
                await deleteAccount(pw);
                setDel(false);
                onChange();
                toast("Account deleted");
              } catch (e) {
                toast.error((e as Error).message);
              }
            }}
          >
            Delete account
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

/** Opt-in: keep the whole library identical on this account's Mac, iPhone and Android devices. */
function LibrarySyncToggle({ account }: { account: Account }) {
  const qc = useQueryClient();
  const on = useQuery({ queryKey: ["setting", "library-sync"], queryFn: isLibrarySyncOn });
  const [ask, setAsk] = useState(false);
  const enable = async () => {
    await enableLibrarySync();
    qc.invalidateQueries({ queryKey: ["setting", "library-sync"] });
    toast("Library sync on. This device's library is uploading to your vault.");
    void syncNow();
  };
  const disable = async (wipe: boolean) => {
    try {
      await disableLibrarySync(wipe, account);
      qc.invalidateQueries({ queryKey: ["setting", "library-sync"] });
      toast(wipe ? "Library sync off; server copy deleted" : "Library sync off on this device");
    } catch (e) {
      toast.error((e as Error).message);
    }
    setAsk(false);
  };
  return (
    <div>
      <Checkbox checked={!!on.data} onChange={(v) => (v ? enable() : setAsk(true))} label="Keep my library in sync across my devices" />
      <p className="mt-1 text-[11.5px] leading-snug text-faint">
        Stores your whole library, including notes and private reviews, on your server, readable only by you, so your Mac, iPhone and Android show the same books.
      </p>
      <Dialog open={ask} onOpenChange={setAsk} title="Turn off library sync?" description="This device stops syncing. Your other devices keep their copies.">
        <div className="flex flex-col gap-2">
          <Button onClick={() => disable(false)}>Turn off, keep the server copy</Button>
          <Button variant="danger" onClick={() => disable(true)}>
            Turn off and delete the server copy
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
