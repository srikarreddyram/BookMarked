/**
 * Seeds a DEMO reading history into the database at $BOOKMARKED_DEMO_DB using
 * the app's own repository functions. For UI development and benchmarking
 * only — never run against your real library.
 *
 *   BOOKMARKED_DEMO_DB=/path/to/demo.db npx vitest run -c vitest.scripts.config.ts scripts/seed-demo.task.ts
 */
import { it } from "vitest";
import { setDb } from "../src/lib/db";
import { addToLibrary, createShelf, saveReview, setFavourite, setRating, setShelf, setStatus, updateProgress } from "../src/lib/repo/library";
import { addToList, createList } from "../src/lib/repo/lists";
import { setGoal } from "../src/lib/repo/settings";
import { nodeDb } from "../tests/helpers";

const path = process.env.BOOKMARKED_DEMO_DB;

it.skipIf(!path)("seed demo data", async () => {
  const d = nodeDb(path!);
  setDb(d);
  if ((d.raw.prepare("SELECT count(*) AS n FROM personal_books").get() as { n: number }).n > 0) throw new Error("Refusing: database already has personal data");
  const find = (title: string) =>
    (d.raw.prepare("SELECT id FROM works WHERE title = ? ORDER BY popularity DESC LIMIT 1").get(title) as { id: number } | undefined)?.id;

  // Deterministic pseudo-random
  let s = 42;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const TODAY = new Date().toISOString().slice(0, 10);
  const iso = (y: number, m: number, day: number) => {
    const v = `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    return v > TODAY ? TODAY : v;
  };

  const finished: [string, number, number, number][] = [
    // title, year, month, rating
    ["Pride and Prejudice", 2024, 2, 4.5], ["Nineteen Eighty-Four", 2024, 3, 5], ["The Hobbit", 2024, 5, 4], ["Dune", 2024, 8, 4.5],
    ["Murder on the Orient Express", 2024, 10, 4], ["The Great Gatsby", 2024, 11, 3.5], ["Jane Eyre", 2025, 1, 4], ["The Guide", 2025, 2, 4.5],
    ["Malgudi Days", 2025, 3, 4], ["Frankenstein", 2025, 4, 3.5], ["The God of Small Things", 2025, 6, 5], ["Brave New World", 2025, 7, 4],
    ["The Murder of Roger Ackroyd", 2025, 8, 4.5], ["Wuthering Heights", 2025, 9, 3], ["Midnight's Children", 2025, 11, 4.5],
    ["To Kill a Mockingbird", 2026, 1, 5], ["Godan", 2026, 1, 4], ["The Name of the Wind", 2026, 2, 4], ["And Then There Were None", 2026, 3, 4.5],
    ["Animal Farm", 2026, 3, 4], ["The Hound of the Baskervilles", 2026, 4, 3.5], ["A Suitable Boy", 2026, 5, 4.5], ["The Martian", 2026, 6, 4],
    ["Dracula", 2026, 7, 3.5], ["The White Tiger", 2026, 8, 4], ["Fahrenheit 451", 2026, 9, 4], ["Little Women", 2026, 10, 3.5],
    ["The Catcher in the Rye", 2026, 10, 3], ["Sapiens", 2026, 11, 4],
  ];
  const added: number[] = [];
  for (const [title, y, m, r] of finished) {
    const id = find(title);
    if (!id) continue;
    const startDay = 1 + Math.floor(rnd() * 10);
    const pb = await addToLibrary(id, "reading", { date: iso(y, m, startDay) });
    const pages = (d.raw.prepare("SELECT total_pages AS p FROM personal_books WHERE id = ?").get(pb) as { p: number | null }).p ?? 300;
    let page = 0;
    for (let k = 0; k < 4; k++) {
      page = Math.min(pages, page + Math.ceil(pages / 4));
      await updateProgress(pb, page, { date: iso(y, m, Math.min(28, startDay + k * 4 + 1)), minutes: 30 + Math.floor(rnd() * 60) });
    }
    await setStatus(pb, "read", { date: iso(y, m, Math.min(28, startDay + 16)) });
    await setRating(pb, r);
    added.push(pb);
  }
  const reviews: [string, string, string, boolean][] = [
    ["Nineteen Eighty-Four", "Still the clearest warning", "Orwell's prose is plain on purpose. The horror is in how *reasonable* the Party sounds.\n\n> Who controls the past controls the future.", false],
    ["The God of Small Things", "", "Roy bends English until it sounds like memory. The ending reorders everything before it.", true],
    ["To Kill a Mockingbird", "A moral education", "Scout's voice carries the whole thing. Atticus is less a hero than a standard.", false],
    ["The Guide", "", "Raju is a con man who becomes a saint by accident, or does he? Narayan never tells you.", false],
  ];
  for (const [title, head, body, spoil] of reviews) {
    const id = find(title);
    const pb = id && (d.raw.prepare("SELECT id FROM personal_books WHERE work_id = ?").get(id) as { id: number } | undefined)?.id;
    if (pb) await saveReview(pb, { title: head || null, review_body: body, contains_spoilers: spoil, review_date: "2026-03-20" });
  }
  for (const t of ["To Kill a Mockingbird", "The God of Small Things"]) {
    const id = find(t);
    const pb = id && (d.raw.prepare("SELECT id FROM personal_books WHERE work_id = ?").get(id) as { id: number } | undefined)?.id;
    if (pb) await setFavourite(pb, true);
  }
  // Currently reading
  for (const [t, frac] of [["The Brothers Karamazov", 0.42], ["A Fine Balance", 0.18]] as const) {
    const id = find(t);
    if (!id) continue;
    const pb = await addToLibrary(id, "reading", { date: "2026-11-01" });
    const p = (d.raw.prepare("SELECT total_pages AS p FROM personal_books WHERE id = ?").get(pb) as { p: number | null }).p ?? 500;
    await updateProgress(pb, Math.round(p * frac), { date: "2026-11-12", minutes: 50 });
  }
  // Want to read
  for (const t of ["War and Peace", "The Remains of the Day", "Rebecca", "The Left Hand of Darkness", "Train to Pakistan", "Middlemarch", "The Count of Monte Cristo", "Beloved"]) {
    const id = find(t);
    if (id) await addToLibrary(id, "want_to_read");
  }
  const shelf = await createShelf("Indian literature");
  for (const t of ["The Guide", "Malgudi Days", "The God of Small Things", "Midnight's Children", "Godan", "A Suitable Boy", "The White Tiger"]) {
    const id = find(t);
    const pb = id && (d.raw.prepare("SELECT id FROM personal_books WHERE work_id = ?").get(id) as { id: number } | undefined)?.id;
    if (pb) await setShelf(pb, shelf, true);
  }
  const list = await createList("Essential Agatha Christie", "Where to start, in the order I'd hand them to a friend.");
  for (const t of ["And Then There Were None", "The Murder of Roger Ackroyd", "Murder on the Orient Express", "Death on the Nile", "The ABC Murders", "Evil Under the Sun"]) {
    const id = find(t);
    if (id) await addToList(list, id);
  }
  const list2 = await createList("Books that changed my mind", null, false);
  for (const t of ["Sapiens", "Nineteen Eighty-Four", "Animal Farm", "Brave New World"]) {
    const id = find(t);
    if (id) await addToList(list2, id);
  }
  await setGoal(2026, 30, 9000);
  console.log(`seeded ${added.length} finished books`);
});
