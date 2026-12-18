# -*- coding: utf-8 -*-
"""从奶霸海报抠出单体立绘（GrabCut）。"""
import numpy as np
import cv2
from PIL import Image, ImageFilter

src = r"C:\Users\hage\.workbuddy\clipboard-images\clipboard-2026-12-17T13-27-09-173Z-6218e750.jpg"
outp = r"C:\Users\hage\Desktop\游戏\奶龙肉鸽\assets\characters\boss.png"

im = Image.open(src).convert("RGB")
arr = np.array(im)
h, w = arr.shape[:2]
# 发光奶龙主体大致在中上部；用矩形框住
rect = (30, 190, w - 60, 480)
mask = np.zeros((h, w), np.uint8)
bgd = np.zeros((1, 65), np.float64)
fgd = np.zeros((1, 65), np.float64)
cv2.grabCut(arr, mask, rect, bgd, fgd, 9, cv2.GC_INIT_WITH_RECT)
fg = np.where((mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD), 1, 0).astype(np.uint8)
n, lab, stats, _ = cv2.connectedComponentsWithStats(fg, 8)
if n > 1:
    i = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    fg = (lab == i).astype(np.uint8)
fg = cv2.dilate(fg, np.ones((3, 3), np.uint8), iterations=1)
rgba = np.dstack([arr, fg * 255])
out = Image.fromarray(rgba.astype("uint8"), "RGBA")
ys, xs = np.where(fg)
pad = 4
box = (max(0, int(xs.min()) - pad), max(0, int(ys.min()) - pad),
       min(w, int(xs.max()) + pad + 1), min(h, int(ys.max()) + pad + 1))
out = out.crop(box)
a = out.getchannel("A").filter(ImageFilter.GaussianBlur(0.8))
out.putalpha(a)
scale = 520 / out.height
out = out.resize((round(out.width * scale), 520), Image.LANCZOS)
out.save(outp)
print("boss:", out.size)
