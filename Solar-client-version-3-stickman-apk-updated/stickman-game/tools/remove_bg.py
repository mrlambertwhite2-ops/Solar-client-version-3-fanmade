"""Remove the plain/checkerboard background from the item images.

Flood-fills from the image border through pixels that look like background
(light and unsaturated), makes them transparent, feathers the edge and crops.
Usage: python3 -I tools/remove_bg.py <assets-src dir> <output dir>
"""
import sys
from collections import deque
from PIL import Image, ImageFilter

SRC, OUT = sys.argv[1], sys.argv[2]


def is_bg(px, light=212, sat=22):
    r, g, b = px[:3]
    return min(r, g, b) >= light and max(r, g, b) - min(r, g, b) <= sat


def remove(name, out, crop=None, light=212, sat=22, size=256, rowfill=False):
    im = Image.open(f"{SRC}/{name}").convert("RGBA")
    if crop:
        im = im.crop(crop)
    w, h = im.size
    px = im.load()
    seen = bytearray(w * h)
    q = deque()
    for x in range(w):
        q.append((x, 0)); q.append((x, h - 1))
    for y in range(h):
        q.append((0, y)); q.append((w - 1, y))
    while q:
        x, y = q.popleft()
        i = y * w + x
        if seen[i]:
            continue
        seen[i] = 1
        if px[x, y][3] == 0 or is_bg(px[x, y], light, sat):
            px[x, y] = (px[x, y][0], px[x, y][1], px[x, y][2], 0)
            for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                if 0 <= nx < w and 0 <= ny < h and not seen[ny * w + nx]:
                    q.append((nx, ny))
    if rowfill:  # solid convex-per-row objects (the clear bottle): fill holes inside each row
        for y in range(h):
            xs = [x for x in range(w) if px[x, y][3]]
            if len(xs) > 1:
                for x in range(xs[0], xs[-1] + 1):
                    r, g, b, _ = px[x, y]
                    px[x, y] = (r, g, b, 255)
    # feather the alpha edge a little so it doesn't look jagged
    a = im.getchannel("A").filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(0.8))
    im.putalpha(a)
    im = im.crop(im.getchannel("A").point(lambda v: 255 if v > 20 else 0).getbbox())
    im.thumbnail((size, size), Image.LANCZOS)
    # pad to square so it maps cleanly onto a plane
    s = max(im.size)
    sq = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    sq.paste(im, ((s - im.width) // 2, (s - im.height) // 2))
    sq.save(f"{OUT}/{out}", optimize=True)
    print(out, sq.size)


remove("tnt_original.png", "tnt.png")
remove("water_original.jpg", "water.png", crop=(120, 0, 512, 521), light=247, sat=8, rowfill=True)
remove("grapes_original.jpg", "grapes.png")
remove("phone_original.jpg", "phone.png", light=225, sat=14)
remove("mask_original.png", "mask.png", light=225, sat=16)
remove("nuke_original.png", "nuke.png")
remove("clipper_original.png", "clipper.png", crop=(10, 10, 329, 513), light=232, sat=12, rowfill=True)
# sword.png: the source is already transparent pixel art, only upscaled (nearest) by hand:
#   Image.open('assets-src/sword_original.png').convert('RGBA') -> crop to bbox -> resize 256 NEAREST
