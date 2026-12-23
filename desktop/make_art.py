#!/usr/bin/env python3
"""Draws the Windows app's artwork (original, made from code):  python3 desktop/make_art.py

  desktop/art/icon.png              512x512 app icon: a grass block on a dawn sky disc, with a small glowing moth
  desktop/art/icon.ico              the same for Windows (16 to 256 px): the .exe, the installer and shortcuts
  desktop/art/installer-sidebar.bmp 164x314 picture on the installer's welcome and finish pages
  desktop/art/installer-header.bmp  150x57 picture in the corner of the other installer pages

Only needed again when the artwork changes; the files are committed."""
import math
import os
import random
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'art')
FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'


def font(size):
    try:
        return ImageFont.truetype(FONT, size)
    except OSError:
        return ImageFont.load_default()


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def sky(w, h, top=(52, 96, 168), mid=(236, 150, 112), low=(252, 214, 150)):
    img = Image.new('RGB', (w, h))
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(1, h - 1)
        c = lerp(top, mid, t / 0.62) if t < 0.62 else lerp(mid, low, (t - 0.62) / 0.38)
        d.line([(0, y), (w, y)], fill=c)
    return img


def grass_block(size, seed=7):
    """An isometric grass block: textured top, dirt sides with a grass lip. Returned as RGBA."""
    rnd = random.Random(seed)
    n = 8                                   # 8x8 "pixels" per face, like a block texture
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx, top = size / 2, size * 0.06
    s = size * 0.44                         # half width of the top diamond
    hgt = s * 1.15                          # side height

    def P(u, v, face):
        # u, v in 0..1 across a face; returns screen x, y
        if face == 'top':
            return (cx + (u - v) * s, top + (u + v) * s * 0.5)
        if face == 'left':
            return (cx - s + u * s, top + s * 0.5 + u * s * 0.5 + v * hgt)
        return (cx + u * s, top + s + -u * s * 0.5 + v * hgt)

    for face in ('left', 'right', 'top'):
        for i in range(n):
            for j in range(n):
                u0, u1, v0, v1 = i / n, (i + 1) / n, j / n, (j + 1) / n
                if face == 'top':
                    base = (96, 160, 58)
                    k = rnd.uniform(0.82, 1.12)
                    c = tuple(min(255, int(x * k)) for x in base)
                else:
                    shade = 0.78 if face == 'left' else 0.62
                    lip = j < 2 or (j == 2 and rnd.random() < 0.5)
                    base = (92, 150, 54) if lip else (134, 96, 64)
                    k = rnd.uniform(0.85, 1.1) * shade
                    c = tuple(min(255, int(x * k)) for x in base)
                d.polygon([P(u0, v0, face), P(u1, v0, face), P(u1, v1, face), P(u0, v1, face)], fill=c + (255,))
    # a soft dark edge so it reads on any background
    edge = [P(0, 0, 'top'), P(1, 0, 'top'), P(1, 0, 'right'), P(1, 1, 'right'), P(0, 1, 'right'), P(1, 1, 'left'), P(0, 1, 'left'), P(0, 0, 'left')]
    d.line(edge + [edge[0]], fill=(30, 40, 24, 200), width=max(1, size // 120))
    return img


def moth(size, glow=True):
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    c = size / 2
    if glow:
        g = Image.new('RGBA', (size, size), (255, 214, 112, 0))   # glow colour everywhere, so the blur fades to it, not to black
        ImageDraw.Draw(g).ellipse([size * 0.1, size * 0.1, size * 0.9, size * 0.9], fill=(255, 214, 112, 120))
        img = g.filter(ImageFilter.GaussianBlur(size * 0.12))
        d = ImageDraw.Draw(img)
    for sx in (-1, 1):
        d.polygon([(c, c - size * 0.05), (c + sx * size * 0.36, c - size * 0.22), (c + sx * size * 0.4, c - size * 0.02), (c + sx * size * 0.06, c + size * 0.04)], fill=(255, 242, 210, 255))
        d.polygon([(c, c + size * 0.02), (c + sx * size * 0.26, c + size * 0.06), (c + sx * size * 0.2, c + size * 0.24), (c + sx * size * 0.04, c + size * 0.14)], fill=(244, 226, 186, 255))
        d.ellipse([c + sx * size * 0.22 - size * 0.04, c - size * 0.13, c + sx * size * 0.22 + size * 0.04, c - size * 0.05], fill=(150, 116, 80, 255))
    d.rounded_rectangle([c - size * 0.04, c - size * 0.12, c + size * 0.04, c + size * 0.2], radius=size * 0.04, fill=(255, 210, 110, 255))
    return img


def icon():
    S = 1024
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    disc = sky(S, S, (70, 118, 196), (240, 158, 116), (255, 222, 160)).convert('RGBA')
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([S * 0.04, S * 0.04, S * 0.96, S * 0.96], radius=S * 0.2, fill=255)
    img.paste(disc, (0, 0), mask)
    sun = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(sun).ellipse([S * 0.58, S * 0.16, S * 0.84, S * 0.42], fill=(255, 244, 214, 230))
    img = Image.alpha_composite(img, Image.composite(sun.filter(ImageFilter.GaussianBlur(18)), Image.new('RGBA', (S, S)), mask))
    block = grass_block(int(S * 0.7))
    shadow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).ellipse([S * 0.22, S * 0.8, S * 0.78, S * 0.9], fill=(20, 30, 20, 110))
    img = Image.alpha_composite(img, Image.composite(shadow.filter(ImageFilter.GaussianBlur(20)), Image.new('RGBA', (S, S)), mask))
    img.alpha_composite(block, (int(S * 0.15), int(S * 0.2)))
    m = moth(int(S * 0.26))
    img.alpha_composite(m, (int(S * 0.1), int(S * 0.1)))
    img.resize((512, 512), Image.LANCZOS).save(os.path.join(OUT, 'icon.png'))
    img.save(os.path.join(OUT, 'icon.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])


def sidebar():
    W, H = 164, 314
    img = sky(W, H).convert('RGBA')
    d = ImageDraw.Draw(img)
    rnd = random.Random(3)
    # rolling blocky hills
    for layer, (col, base) in enumerate((((84, 132, 92), 210), ((70, 128, 54), 238), ((58, 112, 44), 262))):
        x = 0
        y = base + rnd.randint(-8, 8)
        while x < W:
            w = rnd.choice((8, 12, 16))
            y = max(base - 24, min(base + 18, y + rnd.choice((-8, 0, 0, 8))))
            d.rectangle([x, y, x + w, H], fill=col)
            d.rectangle([x, y, x + w, y + 3], fill=tuple(min(255, c + 26) for c in col))
            x += w
    # a little tree
    d.rectangle([118, 214, 124, 240], fill=(92, 64, 40))
    d.rectangle([106, 190, 136, 218], fill=(48, 104, 44))
    d.rectangle([112, 182, 130, 192], fill=(56, 118, 50))
    img.alpha_composite(grass_block(70, 5), (14, 214))
    img.alpha_composite(moth(46), (98, 120))
    f = font(19)
    for i, line in enumerate(('Open', 'Meadow')):
        d.text((16 + 1, 22 + i * 24 + 1), line, font=f, fill=(40, 30, 50))
        d.text((16, 22 + i * 24), line, font=f, fill=(255, 252, 240))
    d.text((17, 74), 'a voxel world to explore', font=font(9), fill=(255, 244, 226))
    img.convert('RGB').save(os.path.join(OUT, 'installer-sidebar.bmp'))


def header():
    W, H = 150, 57
    img = Image.new('RGBA', (W, H), (255, 255, 255, 255))
    img.alpha_composite(grass_block(50, 9), (96, 3))
    img.alpha_composite(moth(26, glow=False), (84, 4))
    img.convert('RGB').save(os.path.join(OUT, 'installer-header.bmp'))


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    icon(); sidebar(); header()
    print('wrote', ', '.join(sorted(os.listdir(OUT))))
