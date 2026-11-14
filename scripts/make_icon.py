"""Render the Bookmarked app icon (1024x1024 PNG) with no third-party deps.

Design: macOS-style rounded square in the app's dark slate, an open book in
warm paper tones, and the teal accent bookmark ribbon hanging from the top.
"""

import math
import struct
import sys
import zlib

N = 1024
SS = 3  # supersampling per axis


def rounded_rect(x, y, x0, y0, x1, y1, r):
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r and x0 <= x <= x1 and y0 <= y <= y1


def in_poly(x, y, pts):
    inside = False
    j = len(pts) - 1
    for i in range(len(pts)):
        xi, yi = pts[i]
        xj, yj = pts[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


BG_TOP = (36, 44, 53)
BG_BOTTOM = (20, 24, 28)
PAPER_L = (241, 236, 224)
PAPER_R = (226, 219, 204)
EDGE = (180, 170, 150)
ACCENT = (22, 160, 133)
ACCENT_DARK = (17, 122, 101)

# Open book: two slightly curved pages meeting at the spine.
LEFT_PAGE = [(232, 360), (500, 330), (512, 352), (512, 770), (500, 752), (232, 782)]
RIGHT_PAGE = [(512, 352), (524, 330), (792, 360), (792, 782), (524, 752), (512, 770)]
RIBBON = [(600, 300), (690, 300), (690, 560), (645, 515), (600, 560)]


def shade(x, y):
    if not rounded_rect(x, y, 64, 64, 960, 960, 200):
        return None
    t = (y - 64) / 896
    col = tuple(int(BG_TOP[i] * (1 - t) + BG_BOTTOM[i] * t) for i in range(3))
    # page stack shadow
    if in_poly(x, y, [(p[0], p[1] + 22) for p in LEFT_PAGE]) or in_poly(x, y, [(p[0], p[1] + 22) for p in RIGHT_PAGE]):
        col = tuple(int(c * 0.6) for c in col)
    if in_poly(x, y, LEFT_PAGE):
        k = 1 - 0.10 * max(0, (x - 440) / 72)
        col = tuple(int(c * k) for c in PAPER_L)
        # text lines
        if 280 <= x <= 470 and 420 <= y <= 700 and (int(y) - 420) % 44 < 7:
            col = EDGE
    if in_poly(x, y, RIGHT_PAGE):
        k = 1 - 0.12 * max(0, (584 - x) / 72)
        col = tuple(int(c * k) for c in PAPER_R)
        if 554 <= x <= 745 and 420 <= y <= 700 and (int(y) - 420) % 44 < 7 and not (600 <= x <= 690):
            col = EDGE
    if in_poly(x, y, RIBBON):
        col = ACCENT if x < 660 else ACCENT_DARK
    return col


def render(path):
    rows = []
    for py in range(N):
        row = bytearray([0])
        for px in range(N):
            acc = [0, 0, 0, 0]
            for sy in range(SS):
                for sx in range(SS):
                    c = shade(px + (sx + 0.5) / SS, py + (sy + 0.5) / SS)
                    if c is not None:
                        acc[0] += c[0]
                        acc[1] += c[1]
                        acc[2] += c[2]
                        acc[3] += 255
            n = SS * SS
            a = acc[3] // n
            if a:
                cov = acc[3] / 255
                row += bytes((int(acc[0] / cov), int(acc[1] / cov), int(acc[2] / cov), a))
            else:
                row += b"\0\0\0\0"
        rows.append(bytes(row))
    raw = zlib.compress(b"".join(rows), 9)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", N, N, 8, 6, 0, 0, 0)) + chunk(b"IDAT", raw) + chunk(b"IEND", b"")
    with open(path, "wb") as fh:
        fh.write(png)


if __name__ == "__main__":
    render(sys.argv[1])
    _ = math  # keep import for future curve tweaks
