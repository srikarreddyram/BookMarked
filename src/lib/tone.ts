import { useEffect, useState } from "react";
import { coverUrl } from "./platform";

/**
 * Dominant colour of a cover, sampled from a tiny canvas. Saturated mid-tone
 * pixels are weighted up so the result is the cover's "ink", not its paper.
 * The colour is then pulled into a dark, readable range for backgrounds.
 */
export interface Tone {
  rgb: [number, number, number];
  /** Deep background tint, safe behind light text. */
  deep: string;
  /** Brighter accent, for rules and progress on toned surfaces. */
  bright: string;
}

const cache = new Map<number, Tone | null>();
const pending = new Map<number, Promise<Tone | null>>();

function toHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function sample(coverId: number): Promise<Tone | null> {
  if (cache.has(coverId)) return Promise.resolve(cache.get(coverId)!);
  if (pending.has(coverId)) return pending.get(coverId)!;
  const p = new Promise<Tone | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = c.height = 24;
        const ctx = c.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;
        let r = 0, g = 0, b = 0, w = 0;
        for (let i = 0; i < data.length; i += 4) {
          const [, s, l] = toHsl(data[i], data[i + 1], data[i + 2]);
          const weight = 0.15 + s * s * 4 * (1 - Math.abs(l - 0.5) * 1.6);
          if (weight <= 0) continue;
          r += data[i] * weight;
          g += data[i + 1] * weight;
          b += data[i + 2] * weight;
          w += weight;
        }
        const rgb: [number, number, number] = [r / w, g / w, b / w].map(Math.round) as [number, number, number];
        const [h, s] = toHsl(...rgb);
        const sat = Math.min(0.55, s * 1.1);
        const tone: Tone = {
          rgb,
          deep: `hsl(${h.toFixed(0)} ${(sat * 100).toFixed(0)}% 13%)`,
          bright: `hsl(${h.toFixed(0)} ${Math.min(70, sat * 140).toFixed(0)}% 62%)`,
        };
        cache.set(coverId, tone);
        resolve(tone);
      } catch {
        cache.set(coverId, null);
        resolve(null);
      }
    };
    img.onerror = () => {
      cache.set(coverId, null);
      resolve(null);
    };
    img.src = coverUrl(coverId, "S")!;
  });
  pending.set(coverId, p);
  return p;
}

export function useCoverTone(coverId: number | null | undefined): Tone | null {
  const [tone, setTone] = useState<Tone | null>(coverId ? cache.get(coverId) ?? null : null);
  useEffect(() => {
    let live = true;
    if (!coverId) return setTone(null);
    sample(coverId).then((t) => live && setTone(t));
    return () => {
      live = false;
    };
  }, [coverId]);
  return tone;
}
