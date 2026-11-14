/** Mirrors importer/bookmarked_importer/normalize.py so app-side matching agrees with the catalogue. */
const ARTICLES = ["the ", "a ", "an ", "le ", "la ", "les ", "el ", "los ", "las ", "der ", "die ", "das ", "il ", "lo "];

export function fold(text: string): string {
  return (text ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/&/g, " and ")
    .replace(/[’']/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeTitle(title: string): string {
  let t = fold(title);
  for (const a of ARTICLES) {
    if (t.startsWith(a) && t.length > a.length) {
      t = t.slice(a.length);
      break;
    }
  }
  return t;
}

export function normalizeAuthor(name: string): string {
  let n = (name ?? "").trim();
  if ((n.match(/,/g) ?? []).length === 1) {
    const [last, first] = n.split(",").map((s) => s.trim());
    if (first && !["jr", "sr", "ii", "iii", "iv", "md", "phd"].includes(first.toLowerCase().replace(/\.$/, ""))) {
      n = `${first} ${last}`;
    }
  }
  n = n.replace(/\.(?=\S)/g, ". ");
  return fold(n);
}

export function cleanIsbn(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.replace(/[^0-9Xx]/g, "").toUpperCase();
  if (s.length === 13 && /^\d{13}$/.test(s)) {
    const sum = [...s.slice(0, 12)].reduce((acc, c, i) => acc + (i % 2 === 0 ? 1 : 3) * Number(c), 0);
    return (10 - (sum % 10)) % 10 === Number(s[12]) ? s : null;
  }
  if (s.length === 10 && /^\d{9}[\dX]$/.test(s)) {
    const sum = [...s].reduce((acc, c, i) => acc + (10 - i) * (c === "X" ? 10 : Number(c)), 0);
    return sum % 11 === 0 ? s : null;
  }
  return null;
}

/** Optimal-string-alignment (Damerau) distance with an early-exit bound. */
export function editDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2 = new Array(b.length + 1).fill(0);
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0);
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        cur[j] = Math.min(cur[j], prev2[j - 2] + 1);
      }
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    for (let j = 0; j <= b.length; j++) prev2[j] = prev[j];
    prev = cur;
  }
  return prev[b.length];
}

export function tokenize(q: string): string[] {
  return fold(q).split(" ").filter(Boolean);
}
