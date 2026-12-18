# -*- coding: utf-8 -*-
"""从用户提供的 9 张独立奶龙图（900x900 白底 JPEG）重新抠出透明立绘。
方案：白底连通域分析 -> 保留主体与周围装饰（爱心等）-> 丢弃底部文字与水印
-> 孔洞填充（保留白色肚皮/睡帽/枕头/饭碗等内部区域）-> 边缘羽化 -> 统一高 360。
"""
import os
import sys
import numpy as np
import cv2
from PIL import Image, ImageFilter

SRC_DIR = r"C:\Users\hage\Downloads"
OUT_DIR = r"C:\Users\hage\Desktop\游戏\奶龙肉鸽\assets\characters"

# 文件名 -> 角色 id
JOBS = [
    ("downloaded-image (8).png",  "morning"),
    ("downloaded-image (9).png",  "eat"),
    ("downloaded-image (1).png",  "hm"),
    ("downloaded-image (2).png",  "hug"),
    ("downloaded-image (3).png",  "thanks"),
    ("downloaded-image (4).png",  "night"),
    ("downloaded-image (5).png",  "best"),
    ("downloaded-image (6).png",  "miss"),
    ("downloaded-image (16).png", "mua"),
]

TARGET_H = 360
WHITE_DIST = 26  # 距纯白超过该值视为前景


def cut_one(path):
    arr = np.array(Image.open(path).convert("RGB")).astype(np.int32)
    h, w = arr.shape[:2]
    dist = np.sqrt(((255 - arr) ** 2).sum(axis=2))
    fg = (dist > WHITE_DIST).astype(np.uint8)

    # 去掉贴纸的白色描边带：距外边界 <= 16px 且偏白（min 高、色差小）的像素移除。
    # 奶龙内部被包住的浅色（肚皮/睡帽/枕头）距边界较远或偏暖，会被保留。
    dt = cv2.distanceTransform(fg, cv2.DIST_L2, 5)
    mn = arr.min(axis=2)
    chroma = arr.max(axis=2) - mn
    whitish = (mn >= 205) & (chroma <= 20)
    fg[(dt <= 16) & whitish] = 0

    n, lab, stats, _ = cv2.connectedComponentsWithStats(fg, 8)
    if n <= 1:
        raise RuntimeError("no foreground in " + path)
    areas = stats[1:, cv2.CC_STAT_AREA]
    main = 1 + int(np.argmax(areas))
    main_bottom = stats[main, cv2.CC_STAT_TOP] + stats[main, cv2.CC_STAT_HEIGHT]

    keep = np.zeros((h, w), np.uint8)
    for i in range(1, n):
        x, y, bw, bh, area = stats[i]
        if area < 120:
            continue
        # 丢弃位于主体下方的文字标签与水印
        if y >= main_bottom - 4:
            continue
        keep[lab == i] = 1

    # 孔洞填充：白色肚皮、睡帽、枕头、饭碗等内部浅色区域保留
    inv = (1 - keep).astype(np.uint8)
    ff = inv.copy()
    mask2 = np.zeros((h + 2, w + 2), np.uint8)
    cv2.floodFill(ff, mask2, (0, 0), 2)
    holes = (ff == 1).astype(np.uint8)
    keep = np.maximum(keep, holes)

    # 轻微闭运算补齐锯齿
    keep = cv2.morphologyEx(keep, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))

    ys, xs = np.where(keep > 0)
    pad = 4
    x0, x1 = max(0, xs.min() - pad), min(w, xs.max() + pad + 1)
    y0, y1 = max(0, ys.min() - pad), min(h, ys.max() + pad + 1)

    rgba = np.dstack([arr.astype(np.uint8), (keep * 255).astype(np.uint8)])
    im = Image.fromarray(rgba, "RGBA").crop((x0, y0, x1, y1))
    a = im.getchannel("A").filter(ImageFilter.GaussianBlur(0.7))
    im.putalpha(a)

    scale = TARGET_H / im.height
    im = im.resize((max(1, round(im.width * scale)), TARGET_H), Image.LANCZOS)
    return im


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    out = []
    for fn, cid in JOBS:
        p = os.path.join(SRC_DIR, fn)
        im = cut_one(p)
        im.save(os.path.join(OUT_DIR, cid + ".png"))
        out.append((cid, im))
        print(f"{fn:28s} -> {cid}.png  {im.size}")

    # 预览拼图（深色底便于检查白边/残留）
    cols = 5
    rows = (len(out) + cols - 1) // cols
    cell = 260
    sheet = Image.new("RGBA", (cols * cell, rows * cell), (24, 34, 46, 255))
    for i, (cid, im) in enumerate(out):
        r, c = divmod(i, cols)
        th = cell - 30
        t = im.copy()
        s = th / t.height
        t = t.resize((round(t.width * s), th), Image.LANCZOS)
        x = c * cell + (cell - t.width) // 2
        y = r * cell + 8
        sheet.alpha_composite(t, (x, y))
    sheet.convert("RGB").save(os.path.join(OUT_DIR, "_preview.png"))
    print("preview saved")


if __name__ == "__main__":
    main()
