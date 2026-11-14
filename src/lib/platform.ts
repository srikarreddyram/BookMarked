/**
 * Platform bridge. In the desktop app everything goes through Tauri; in a plain
 * browser (`npm run dev`, used for UI development) a dev-only Vite middleware
 * serves the same SQL and image endpoints from the local database.
 */
import { invoke } from "@tauri-apps/api/core";
import { tauriDb, type Db } from "./db";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function createDb(): Db {
  if (isTauri) return tauriDb(invoke);
  const call = async (cmd: string, body: unknown) => {
    const r = await fetch(`/__dev/${cmd}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(await r.text());
    return r.json();
  };
  return {
    query: (sql, params) => call("query", { sql, params }),
    execute: (sql, params) => call("execute", { sql, params }),
    batch: (statements) => call("batch", { statements }),
  };
}

const b64url = (s: string) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const imgBase = () => (isTauri ? "bmimg://localhost" : "/__dev/img");

export type CoverSize = "S" | "M" | "L";

export function coverUrl(coverId: number | null | undefined, size: CoverSize = "M"): string | null {
  return coverId ? `${imgBase()}/cover/${coverId}-${size}` : null;
}

/** Portrait sources in preference order: Wikimedia Commons, then Open Library's author photo. */
export function portraitUrls(a: { portrait_url: string | null; photo_cover_id: number | null }): string[] {
  const out: string[] = [];
  if (a.portrait_url) out.push(`${imgBase()}/remote/${b64url(a.portrait_url)}`);
  if (a.photo_cover_id) out.push(`${imgBase()}/olauthor/${a.photo_cover_id}-M`);
  return out;
}

export function portraitUrl(a: { portrait_url: string | null; photo_cover_id: number | null }): string | null {
  return portraitUrls(a)[0] ?? null;
}

export async function cmd<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  if (isTauri) return invoke<T>(name, args);
  const r = await fetch(`/__dev/cmd/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args ?? {}) });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

/** Save dialog + write. Returns the chosen path or null when cancelled. */
export async function saveFile(
  defaultName: string,
  data: { text: string } | { base64: string },
  filters: { name: string; extensions: string[] }[],
): Promise<string | null> {
  if (!isTauri) {
    const blob = "text" in data ? new Blob([data.text]) : await (await fetch(`data:application/octet-stream;base64,${data.base64}`)).blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = defaultName;
    a.click();
    return defaultName;
  }
  const { save } = await import("@tauri-apps/plugin-dialog");
  const path = await save({ defaultPath: defaultName, filters });
  if (!path) return null;
  if ("text" in data) await invoke("write_text_file", { path, contents: data.text });
  else await invoke("write_binary_file", { path, base64Data: data.base64 });
  return path;
}

export async function openTextFile(filters: { name: string; extensions: string[] }[]): Promise<{ path: string; text: string } | null> {
  if (!isTauri) {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = filters.flatMap((f) => f.extensions.map((e) => "." + e)).join(",");
      input.onchange = async () => {
        const f = input.files?.[0];
        resolve(f ? { path: f.name, text: await f.text() } : null);
      };
      input.click();
    });
  }
  const { open } = await import("@tauri-apps/plugin-dialog");
  const path = await open({ multiple: false, filters });
  if (!path || Array.isArray(path)) return null;
  return { path, text: await invoke<string>("read_text_file", { path }) };
}

export async function pickFile(filters: { name: string; extensions: string[] }[]): Promise<string | null> {
  if (!isTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const path = await open({ multiple: false, filters });
  return !path || Array.isArray(path) ? null : path;
}

export async function openExternal(url: string) {
  if (!/^https?:\/\//.test(url)) return;
  if (isTauri) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else window.open(url, "_blank", "noopener");
}
