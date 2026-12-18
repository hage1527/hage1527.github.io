# -*- coding: utf-8 -*-
"""从 3x3 奶龙九宫格抠出 9 张透明立绘（GrabCut 精确抠图）。
用法: python crop_characters.py [源图] [输出目录]
依赖: Pillow, numpy, opencv-python-headless
"""
import sys
from pathlib import Path

import numpy as np
import cv2
from PIL import Image, ImageFilter

SRC_DEFAULT = r"C:\Users\hage\Downloads\downloaded-image.jpeg"
OUT_DEFAULT = r"C:\Users\hage\Desktop\游戏\奶龙肉鸽\assets\characters"
IDS = ["morning", "eat", "hm", "hug", "thanks", "night", "best", "miss", "mua"]


def largest_component(mask):
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), 8)
    if n <= 1:
        return mask.astype(bool)
    i = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    return labels == i


def crop_one(arr, gi):
    H, W = arr.shape[:2]
    r, c = divmod(gi, 3)
    x0, x1 = round(c * W / 3), round((c + 1) * W / 3)
    y0, y1 = round(r * H / 3), round((r + 1) * H / 3)
    cell = arr[y0:y1, x0:x1].copy()
    h, w = cell.shape[:2]

    # 底部文字标签区域直接排除（奶龙主体在上方）
    cut = int(h * 0.86)
    work = cell[:cut].copy()
    wh = work.shape[0]

    # GrabCut：矩形内为 probable foreground，矩形外为 sure background
    mask = np.zeros((wh, w), np.uint8)
    bgd = np.zeros((1, 65), np.float64)
    fgd = np.zeros((1, 65), np.float64)
    rect = (3, 3, w - 6, wh - 6)
    cv2.grabCut(work, mask, rect, bgd, fgd, 7, cv2.GC_INIT_WITH_RECT)
    fg = np.where((mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD), 1, 0).astype(np.uint8)
    fg = largest_component(fg).astype(np.uint8)
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))

    # 补齐到整格高度
    alpha = np.zeros((h, w), np.uint8)
    alpha[:wh] = fg * 255
    rgba = np.dstack([cell, alpha])
    out = Image.fromarray(rgba.astype(np.uint8), "RGBA")
    ys, xs = np.where(fg)
    if len(xs) == 0:
        return None
    pad = 5
    bx0, bx1 = max(0, int(xs.min()) - pad), min(w, int(xs.max()) + pad + 1)
    by0, by1 = max(0, int(ys.min()) - pad), min(h, int(ys.max()) + pad + 1)
    out = out.crop((bx0, by0, bx1, by1))
    a = out.getchannel("A").filter(ImageFilter.GaussianBlur(0.6))
    out.putalpha(a)
    return out


def main():
    src = Path(sys.argv[1] if len(sys.argv) > 1 else SRC_DEFAULT)
    outdir = Path(sys.argv[2] if len(sys.argv) > 2 else OUT_DEFAULT)
    outdir.mkdir(parents=True, exist_ok=True)
    arr = np.array(Image.open(src).convert("RGB"))
    thumbs = []
    for gi, cid in enumerate(IDS):
        im = crop_one(arr, gi)
        if im is None:
            print(f"WARN {cid}: empty")
            continue
        scale = 360 / im.height
        im = im.resize((round(im.width * scale), 360), Image.LANCZOS)
        im.save(outdir / f"{cid}.png")
        print(f"OK {cid:9} {im.width}x{im.height}")
        t = im.copy(); t.thumbnail((150, 150)); thumbs.append((cid, t))
    cols, cw, ch = 3, 160, 180
    rows = (len(thumbs) + cols - 1) // cols
    prev = Image.new("RGB", (cols * cw, rows * ch), (30, 45, 40))
    for i, (cid, t) in enumerate(thumbs):
        x = (i % cols) * cw + (cw - t.width) // 2
        y = (i // cols) * ch + (ch - t.height) // 2
        prev.paste(t, (x, y), t)
    prev.save(outdir / "_preview.png")
    print("preview:", outdir / "_preview.png")


if __name__ == "__main__":
    main()
