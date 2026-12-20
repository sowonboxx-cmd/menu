#!/usr/bin/env python3
"""Recadrage automatique des photos du pack (Beltab).

Usage :
    python3 outils/recadrage/recadre.py <dossier des photos retouchées> [--sortie <dossier>] [--formats 3:4,4:5]

Pour chaque photo, l'outil repère le plat (ce qui se détache du fond), puis sort une image au bon format,
centrée sur le plat, en pleine résolution.

Il écrit :
    <sortie>/Format 3-4/<nom>.jpg
    <sortie>/Format 4-5/<nom>.jpg
    <sortie>/planche.jpg   : toutes les photos, dans chaque format, à regarder avant de livrer (2 minutes)
    <sortie>/a-verifier.txt : les photos au fond décoré, où le fond a été prolongé en flou

Règle (Will, 20/12) : le plat n'est JAMAIS coupé. S'il tient dans le format, on recadre autour de lui, avec de la marge.
Sinon, on agrandit l'image : fond uni → prolongé de la même couleur ; fond décoré → photo floutée en fond, à vérifier.
À la prise de vue : laisser de la marge autour du plat.

Les originales et les retouchées ne sont pas touchées : on les livre telles quelles, à côté.
"""
import argparse, os, sys
import numpy as np
from PIL import Image, ImageOps, ImageDraw, ImageFont, ImageFilter

EXT = ('.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff')


def analyse(img):
    """Repère le plat et le fond sur une petite version de l'image.
    Renvoie la boîte du plat (en pixels de la vraie image), la couleur du fond, et si le fond est uni."""
    W, H = img.size
    petit = img.copy()
    petit.thumbnail((480, 480))
    a = np.asarray(petit.convert('RGB')).astype(np.float32) / 255
    h, w = a.shape[:2]
    k = max(4, min(h, w) // 40)
    bords = np.concatenate([a[:k].reshape(-1, 3), a[-k:].reshape(-1, 3), a[:, :k].reshape(-1, 3), a[:, -k:].reshape(-1, 3)])
    fond = np.median(bords, axis=0)
    uni = float(np.abs(bords - fond).mean()) < 0.045
    ecart = np.sqrt(((a - fond) ** 2).sum(axis=2))
    masque = ecart > (0.10 if uni else 0.0)
    ys, xs = np.nonzero(masque)
    if not len(xs) or not uni:
        boite = (0, 0, W, H)                       # fond chargé : on garde toute la photo
    else:
        x0, x1 = np.quantile(xs, [0.005, 0.995]); y0, y1 = np.quantile(ys, [0.005, 0.995])
        sx, sy = W / w, H / h
        m = 0.10 * max(W, H)                       # marge autour du plat : il faut que ça respire (Will, 20/12)
        boite = (max(0, x0 * sx - m), max(0, y0 * sy - m), min(W, (x1 + 1) * sx + m), min(H, (y1 + 1) * sy + m))
    return boite, tuple(int(c * 255) for c in fond), uni


def cadre(img, ratio, info):
    """Une image au format ratio (largeur / hauteur) qui contient TOUT le plat. Jamais de plat coupé :
    si le plat ne tient pas dans un recadrage, on agrandit l'image en prolongeant le fond."""
    W, H = img.size
    (x0, y0, x1, y1), couleur, uni = info
    bw, bh = x1 - x0, y1 - y0
    bx, by = (x0 + x1) / 2, (y0 + y1) / 2
    cw, ch = (H * ratio, H) if W / H > ratio else (W, W / ratio)
    if bw <= cw + 0.5 and bh <= ch + 0.5:
        # Le plat tient : on garde le plus grand cadre possible, centré sur le plat.
        left = min(max(bx - cw / 2, 0), W - cw); top = min(max(by - ch / 2, 0), H - ch)
        c = (round(left), round(top), round(left + cw), round(top + ch))
        return img.crop(c), c, False
    # Le plat ne tient pas : cadre plus grand que la photo, centré sur le plat, le reste en fond.
    fw = max(bw, bh * ratio, cw); fh = fw / ratio
    if fh < bh: fh = bh; fw = fh * ratio
    left, top = bx - fw / 2, by - fh / 2
    # On garde le plus possible de la vraie photo dans le cadre.
    left = min(max(left, W - fw), 0) if fw >= W else min(max(left, 0), W - fw)
    top = min(max(top, H - fh), 0) if fh >= H else min(max(top, 0), H - fh)
    fw, fh, left, top = round(fw), round(fh), round(left), round(top)
    if uni:
        toile = Image.new('RGB', (fw, fh), couleur)
    else:
        # Fond chargé (décoration) : la photo floutée en fond, comme Instagram. À vérifier à l'œil.
        z = max(fw / W, fh / H)
        toile = img.resize((round(W * z), round(H * z))).filter(ImageFilter.GaussianBlur(max(fw, fh) / 40))
        toile = toile.crop(((toile.width - fw) // 2, (toile.height - fh) // 2, (toile.width - fw) // 2 + fw, (toile.height - fh) // 2 + fh))
    toile.paste(img, (-left, -top))
    return toile, (left, top, left + fw, top + fh), not uni


def main():
    ap = argparse.ArgumentParser(description='Recadrage automatique des photos du pack Beltab')
    ap.add_argument('entree')
    ap.add_argument('--sortie')
    ap.add_argument('--formats', default='3:4,4:5')
    o = ap.parse_args()
    src = os.path.abspath(o.entree)
    dst = os.path.abspath(o.sortie or os.path.join(src, 'Recadrages'))
    formats = []
    for f in o.formats.split(','):
        a, b = f.split(':')
        formats.append((f, int(a) / int(b), os.path.join(dst, f'Format {a}-{b}')))
    fichiers = sorted(f for f in os.listdir(src) if f.lower().endswith(EXT) and not f.startswith('.'))
    if not fichiers:
        sys.exit(f'Aucune photo dans {src}')
    for _, _, d in formats:
        os.makedirs(d, exist_ok=True)
    vignettes, alertes = [], []
    for nom in fichiers:
        img = ImageOps.exif_transpose(Image.open(os.path.join(src, nom))).convert('RGB')
        base = os.path.splitext(nom)[0]
        info = analyse(img)
        sorties = []
        for f, r, d in formats:
            out, c, verifier = cadre(img, r, info)
            out.save(os.path.join(d, base + '.jpg'), quality=93, subsampling=0)
            v = out.copy(); v.thumbnail((180, 230)); sorties.append((f, v))
            if verifier:
                alertes.append(f'{nom} ({f}) : fond décoré, prolongé en flou, à regarder')
        vignettes.append((nom, sorties))
        print('ok', nom)
    # Planche : chaque photo avec ses formats côte à côte, telles qu'elles seront livrées.
    col, cw_, chh, lh = 3, 400, 240, 26
    lignes = (len(vignettes) + col - 1) // col
    planche = Image.new('RGB', (col * cw_, lignes * (chh + lh) + 40), (246, 244, 240))
    d = ImageDraw.Draw(planche)
    try:
        police = ImageFont.truetype('DejaVuSans.ttf', 13)
    except OSError:
        police = ImageFont.load_default()
    d.text((12, 12), 'Ce qui sera livré : ' + ', '.join(f for f, _, _ in formats), fill=(60, 60, 60), font=police)
    for i, (nom, sorties) in enumerate(vignettes):
        x, y = (i % col) * cw_ + 10, 40 + (i // col) * (chh + lh)
        for j, (f, v) in enumerate(sorties):
            planche.paste(v, (x + j * 190, y))
        d.text((x, y + 232), nom[:52], fill=(60, 60, 60), font=police)
    planche.save(os.path.join(dst, 'planche.jpg'), quality=88)
    with open(os.path.join(dst, 'a-verifier.txt'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(alertes) + ('\n' if alertes else 'Rien à vérifier.\n'))
    print(f'\n{len(fichiers)} photos, {len(formats)} formats → {dst}')
    print(f'{len(alertes)} image(s) à regarder' if alertes else 'Rien à regarder de près')


if __name__ == '__main__':
    main()
