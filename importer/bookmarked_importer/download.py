"""Parallel, resumable downloader for the Open Library bulk dumps.

archive.org throttles single connections (~1.5 MB/s), so each file is fetched
as N byte-range parts in parallel and stitched together. Parts that already
exist with the right size are skipped, which makes re-runs resumable.
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import os
import shutil
import sys
import time
from pathlib import Path

import httpx

DUMPS = {
    "works": "https://openlibrary.org/data/ol_dump_works_latest.txt.gz",
    "authors": "https://openlibrary.org/data/ol_dump_authors_latest.txt.gz",
    "editions": "https://openlibrary.org/data/ol_dump_editions_latest.txt.gz",
    "ratings": "https://openlibrary.org/data/ol_dump_ratings_latest.txt.gz",
}

USER_AGENT = "BookmarkedCatalogueBuilder/1.0 (personal, non-commercial)"


def resolve(url: str) -> tuple[str, int]:
    with httpx.Client(follow_redirects=True, headers={"User-Agent": USER_AGENT}, timeout=60) as c:
        r = c.head(url)
        r.raise_for_status()
        return str(r.url), int(r.headers["content-length"])


def fetch_part(url: str, start: int, end: int, dest: Path) -> None:
    expected = end - start + 1
    if dest.exists() and dest.stat().st_size == expected:
        return
    for attempt in range(8):
        have = dest.stat().st_size if dest.exists() else 0
        if have == expected:
            return
        try:
            headers = {"User-Agent": USER_AGENT, "Range": f"bytes={start + have}-{end}"}
            with httpx.stream("GET", url, headers=headers, timeout=120, follow_redirects=True) as r:
                r.raise_for_status()
                with open(dest, "ab") as fh:
                    for chunk in r.iter_bytes(1 << 20):
                        fh.write(chunk)
        except (httpx.HTTPError, OSError) as exc:  # retry with backoff
            print(f"  part {dest.name} attempt {attempt + 1} failed: {exc}", file=sys.stderr)
            time.sleep(2 ** attempt)
    if dest.stat().st_size != expected:
        raise RuntimeError(f"part {dest} incomplete")


def download(name: str, out_dir: Path, parts: int = 12) -> Path:
    url, size = resolve(DUMPS[name])
    final = out_dir / f"ol_dump_{name}.txt.gz"
    meta = out_dir / f"ol_dump_{name}.source"
    if final.exists() and final.stat().st_size == size and meta.exists() and meta.read_text().strip() == url:
        print(f"{name}: already downloaded ({size / 1e6:.0f} MB)")
        return final
    part_dir = out_dir / f".{name}.parts"
    part_dir.mkdir(parents=True, exist_ok=True)
    step = -(-size // parts)
    ranges = [(i * step, min(size, (i + 1) * step) - 1) for i in range(parts) if i * step < size]
    print(f"{name}: {size / 1e6:.0f} MB from {url} in {len(ranges)} parts")
    t0 = time.time()
    with cf.ThreadPoolExecutor(len(ranges)) as pool:
        futs = [pool.submit(fetch_part, url, s, e, part_dir / f"{i:03d}") for i, (s, e) in enumerate(ranges)]
        for f in cf.as_completed(futs):
            f.result()
    tmp = final.with_suffix(".tmp")
    with open(tmp, "wb") as out:
        for i in range(len(ranges)):
            with open(part_dir / f"{i:03d}", "rb") as fh:
                shutil.copyfileobj(fh, out, 1 << 24)
    if tmp.stat().st_size != size:
        raise RuntimeError(f"{name}: size mismatch after stitching")
    os.replace(tmp, final)
    meta.write_text(url)
    shutil.rmtree(part_dir)
    print(f"{name}: done in {time.time() - t0:.0f}s")
    return final


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("dumps", nargs="+", choices=sorted(DUMPS))
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parent.parent / ".data" / "dumps")
    ap.add_argument("--parts", type=int, default=12)
    args = ap.parse_args(argv)
    args.out.mkdir(parents=True, exist_ok=True)
    for name in args.dumps:
        download(name, args.out, args.parts)


if __name__ == "__main__":
    main()
