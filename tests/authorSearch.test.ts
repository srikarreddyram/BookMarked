import { beforeEach, describe, expect, it } from "vitest";
import { addToLibrary } from "../src/lib/repo/library";
import { searchAuthors } from "../src/lib/repo/search";
import { setupDb } from "./helpers";

beforeEach(() => setupDb());

describe("author search", () => {
  it("finds by surname, full name and prefix", async () => {
    expect((await searchAuthors("christie")).authors.map((a) => a.name)).toEqual(["Agatha Christie"]);
    expect((await searchAuthors("jane austen")).authors[0].name).toBe("Jane Austen");
    expect((await searchAuthors("narA")).authors[0].name).toBe("R. K. Narayan");
  });

  it("corrects typos through the vocabulary", async () => {
    const r = await searchAuthors("herbret");
    expect(r.correction).toBe("herbert");
    expect(r.authors[0].name).toBe("Frank Herbert");
  });

  it("reports catalogue size, reading history and best-known work", async () => {
    await addToLibrary(1, "read");
    await addToLibrary(2, "want_to_read");
    const [herbert] = (await searchAuthors("frank")).authors;
    expect(herbert).toMatchObject({ name: "Frank Herbert", work_count: 3, read: 1, in_library: 2, top_work: "Dune" });
  });

  it("returns nothing for empty or unmatched input", async () => {
    expect((await searchAuthors("  ")).authors).toEqual([]);
    expect((await searchAuthors("zzzzqqq")).authors).toEqual([]);
  });
});
