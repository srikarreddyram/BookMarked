export type ReadingStatus = "want_to_read" | "reading" | "read" | "dnf";
export type DatePrecision = "day" | "month" | "year" | "unknown";
export type BookFormat = "paperback" | "hardcover" | "ebook" | "audiobook" | "other";

export const STATUS_LABEL: Record<ReadingStatus, string> = {
  want_to_read: "Want to read",
  reading: "Reading",
  read: "Read",
  dnf: "Did not finish",
};

export const CATEGORY_LABEL: Record<string, string> = {
  classics: "Classic literature",
  speculative: "Fantasy & science fiction",
  mystery: "Mystery & thrillers",
  contemporary: "Contemporary fiction",
  nonfiction: "Non-fiction & history",
  indian: "Indian & regional literature",
};

/** Compact work shape used by grids, rows and search results. */
export interface WorkCard {
  id: number;
  title: string;
  subtitle: string | null;
  first_publish_year: number | null;
  primary_cover_id: number | null;
  authors: string | null; // "A ; B"
  author_ids: string | null; // "1,2"
  page_count: number | null;
  popularity: number;
  ol_rating: number | null;
  ol_count: number | null;
  personal_book_id: number | null;
  reading_status: ReadingStatus | null;
  rating: number | null;
  is_favourite: number | null;
}

export interface AuthorRef {
  id: number;
  name: string;
  role: string;
}

export interface Edition {
  id: number;
  open_library_id: string | null;
  google_books_id: string | null;
  title: string | null;
  isbn_10: string | null;
  isbn_13: string | null;
  publisher: string | null;
  publication_date: string | null;
  page_count: number | null;
  language: string | null;
  format: string | null;
  cover_id: number | null;
}

export interface ExternalRating {
  source: string;
  average_rating: number | null;
  ratings_count: number | null;
  rating_scale: number;
  source_url: string | null;
  updated_at: string;
}

export interface SeriesRef {
  id: number;
  name: string;
  reading_order: number | null;
  publication_order: number | null;
  total: number;
}

export interface WorkDetail {
  id: number;
  open_library_key: string | null;
  title: string;
  subtitle: string | null;
  description: string | null;
  first_publish_year: number | null;
  language: string | null;
  languages: string | null;
  primary_cover_id: number | null;
  page_count: number | null;
  edition_count: number;
  catalogue_category: string | null;
  popularity: number;
  want_to_read_count: number;
  source_url: string | null;
  metadata_source: string;
  metadata_updated_at: string;
  needs_review: number;
  review_reason: string | null;
  authors: AuthorRef[];
  editions: Edition[];
  subjects: { id: number; name: string; kind: string }[];
  series: SeriesRef[];
  ratings: ExternalRating[];
  awards: { name: string; year: number | null }[];
  identifiers: { source: string; external_id: string }[];
}

export interface PersonalBook {
  id: number;
  work_id: number;
  selected_edition_id: number | null;
  reading_status: ReadingStatus;
  format: BookFormat | null;
  date_added: string;
  start_date: string | null;
  finish_date: string | null;
  current_page: number;
  total_pages: number | null;
  is_favourite: number;
  updated_at: string;
  rating: number | null;
}

export interface Read {
  id: number;
  personal_book_id: number;
  status: "reading" | "read" | "dnf";
  start_date: string | null;
  start_date_precision: DatePrecision;
  finish_date: string | null;
  finish_date_precision: DatePrecision;
}

export interface Review {
  id: number;
  personal_book_id: number;
  title: string | null;
  review_body: string;
  contains_spoilers: number;
  review_date: string;
  rating_snapshot: number | null;
  visibility: "private" | "friends" | "public";
  created_at: string;
  updated_at: string;
}

export interface Session {
  id: number;
  personal_book_id: number;
  session_date: string;
  start_page: number | null;
  end_page: number | null;
  pages_read: number | null;
  duration_minutes: number | null;
  notes: string | null;
}

export interface Note {
  id: number;
  personal_book_id: number;
  note: string;
  created_at: string;
  updated_at: string;
}

export interface Shelf {
  id: number;
  name: string;
  color: string | null;
  count: number;
}

export interface CustomList {
  id: number;
  name: string;
  description: string | null;
  cover_work_id: number | null;
  is_ranked: number;
  visibility: "private" | "friends" | "public";
  created_at: string;
  updated_at: string;
  item_count: number;
  cover_ids: string | null; // first covers, comma-separated
}

export interface AuthorDetail {
  id: number;
  open_library_key: string | null;
  name: string;
  alternate_names: string | null;
  biography: string | null;
  portrait_url: string | null;
  portrait_attribution: string | null;
  portrait_license: string | null;
  photo_cover_id: number | null;
  birth_date: string | null;
  death_date: string | null;
  nationality: string | null;
  occupation: string | null;
  wikidata_id: string | null;
  wikipedia_url: string | null;
  work_count: number;
}
