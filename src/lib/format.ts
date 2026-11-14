import type { DatePrecision } from "./types";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MON = MONTHS.map((m) => m.slice(0, 3));

export const monthName = (m: number, short = false) => (short ? MON : MONTHS)[m - 1] ?? "";

export function fmtDate(iso: string | null | undefined, precision: DatePrecision = "day", opts: { short?: boolean } = {}): string {
  if (!iso || precision === "unknown") return "Date unknown";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  if (precision === "year" || !m) return String(y);
  if (precision === "month" || !d) return `${monthName(m, opts.short)} ${y}`;
  return `${d} ${monthName(m, true)} ${y}`;
}

export const fmtNum = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("en-GB"));

export function fmtRelative(iso: string): string {
  const then = Date.parse(iso.replace(" ", "T") + (iso.length === 19 ? "Z" : ""));
  const days = Math.floor((Date.now() - then) / 864e5);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return fmtDate(iso.slice(0, 10));
}

export const authorsList = (s: string | null | undefined) => (s ? s.split(" ; ") : []);
export const firstAuthor = (s: string | null | undefined) => authorsList(s)[0] ?? "Unknown author";

export const pct = (a: number, b: number | null | undefined) => (b ? Math.min(100, Math.round((a / b) * 100)) : 0);

const LANG: Record<string, string> = {
  eng: "English", fre: "French", ger: "German", spa: "Spanish", ita: "Italian", por: "Portuguese", rus: "Russian",
  jpn: "Japanese", chi: "Chinese", hin: "Hindi", ben: "Bengali", tam: "Tamil", tel: "Telugu", mal: "Malayalam",
  kan: "Kannada", mar: "Marathi", urd: "Urdu", guj: "Gujarati", pan: "Punjabi", san: "Sanskrit", ara: "Arabic",
  dut: "Dutch", swe: "Swedish", pol: "Polish", tur: "Turkish", kor: "Korean", gre: "Greek", heb: "Hebrew",
  dan: "Danish", nor: "Norwegian", fin: "Finnish", cze: "Czech", hun: "Hungarian", per: "Persian", lat: "Latin",
  ori: "Odia", asm: "Assamese", nep: "Nepali", ukr: "Ukrainian", rum: "Romanian", cat: "Catalan", ind: "Indonesian",
};
export const langName = (code: string | null | undefined) => (code ? LANG[code] ?? code.toUpperCase() : "—");

export const SOURCE_LABEL: Record<string, string> = { openlibrary: "Open Library", google_books: "Google Books" };

/** Strip the trailing period and normalise Wikidata-style ISO dates for display. */
export function lifeDate(s: string | null): string | null {
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return fmtDate(s);
  if (/^\d{4}$/.test(s)) return s;
  return s.replace(/\.$/, "");
}
