import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { coverUrl } from "../lib/platform";
import { useCoverTone } from "../lib/tone";

/**
 * Full-bleed atmospheric header made from the book's own cover: the cover is
 * scaled up and heavily blurred, tinted with its dominant colour, and fades
 * into the page. Rendered into the shell's backdrop slot so it spans the full
 * window width behind the centred content column.
 */
export function Backdrop({ coverId, height = 520 }: { coverId: number | null | undefined; height?: number }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const tone = useCoverTone(coverId);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => setSlot(document.getElementById("page-backdrop")), []);
  useEffect(() => setLoaded(false), [coverId]);
  if (!slot || !coverId) return null;
  const src = coverUrl(coverId, "M");
  return createPortal(
    <div className="absolute inset-x-0 top-0 overflow-hidden" style={{ height }} aria-hidden>
      <div className="absolute inset-0 transition-colors duration-500" style={{ background: tone?.deep ?? "var(--bg)" }} />
      {src && (
        <img
          src={src}
          alt=""
          onLoad={() => setLoaded(true)}
          className="absolute left-1/2 top-1/2 h-[180%] w-[140%] -translate-x-1/2 -translate-y-1/2 object-cover transition-opacity duration-700"
          style={{ filter: "blur(70px) saturate(1.35)", opacity: loaded ? 0.68 : 0 }}
        />
      )}
      {/* Fade into the page and keep text legible. */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "linear-gradient(180deg, color-mix(in srgb, var(--bg) 5%, transparent) 0%, color-mix(in srgb, var(--bg) 45%, transparent) 55%, var(--bg) 100%)",
        }}
      />
    </div>,
    slot,
  );
}
