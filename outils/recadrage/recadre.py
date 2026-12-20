#!/usr/bin/env python3
"""Recadrage automatique des photos du pack (Beltab).

Usage :
    python3 outils/recadrage/recadre.py <dossier des photos retouchées> [--sortie <dossier>] [--formats 3:4,4:5]

Pour chaque photo, l'outil repère le plat (là où il y a de la couleur, du détail, plutôt vers le centre),
puis découpe la plus grande image possible au bon format, centrée sur le plat, en gardant la pleine résolution.

Il écrit :
    <sortie>/Format 3-4/<nom>.jpg
    <sortie>/Format 4-5/<nom>.jpg
    <sortie>/planche.jpg   : toutes les photos avec le cadre de chaque format, à regarder avant de livrer (2 minutes)
    <sortie>/a-verifier.txt : les photos où le plat touche le bord du cadre (à recadrer à la main)

Les originales et les retouchées ne sont pas touchées : on les livre telles quelles, à côté.
"""
import argparse, os, sys
import numpy as np
from PIL import Image, ImageOps, ImageDraw, ImageFont

EXT = ('.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff')
COULEURS = {'3:4': (198, 162, 74), '4:5': (16, 40, 94)}


def carte_du_plat(img):
    """Carte d'intérêt (0 à 1) sur une petite version de l'image : couleur + détail + léger poids au centre."""
    petit = img.copy()
    petit.thumbnail((420, 420))
    a = np.asarray(petit.convert('RGB')).astype(np.float32) / 255
    hsv = np.asarray(petit.convert('HSV')).astype(np.float32) / 255
    sat = hsv[..., 1]
    gris = a.mean(axis=2)
    gx = np.abs(np.diff(gris, axis=1, append=gris[:, -1:]))
    gy = np.abs(np.diff(gris, axis=0, append=gris[-1:, :]))
    detail = gx + gy
    detail = detail / (detail.max() + 1e-6)
    # Un fond uni (nappe, table, mur) a peu de détail et une couleur proche de la moyenne des bords.
    bords = np.concatenate([a[:8].reshape(-1, 3), a[-8:].reshape(-1, 3), a[:, :8].reshape(-1, 3), a[:, -8:].reshape(-1, 3)])
    fond = np.median(bords, axis=0)
    ecart = np.sqrt(((a - fond) ** 2).sum(axis=2))
    ecart = ecart / (ecart.max() + 1e-6)
    h, w = gris.shape
    yy, xx = np.mgrid[0:h, 0:w]
    centre = np.exp(-(((xx - w / 2) / (w * 0.45)) ** 2 + ((yy - h / 2) / (h * 0.45)) ** 2))
    carte = (0.35 * sat + 0.35 * detail + 0.30 * ecart) * (0.55 + 0.45 * centre)
    # On ne garde que le plus intéressant (20 %).
    seuil = np.quantile(carte, 0.80)
    carte = np.where(carte >= seuil, carte, 0)
    return carte, petit.size


def cadre(img, ratio):
    """Le plus grand cadre au format ratio (largeur / hauteur), centré sur le plat, dans l'image."""
    W, H = img.size
    carte, (pw, ph) = carte_du_plat(img)
    total = carte.sum()
    if total <= 0:
        cx, cy = W / 2, H / 2
        boite = (0, 0, W, H)
    else:
        ys, xs = np.nonzero(carte)
        poids = carte[ys, xs]
        sx, sy = W / pw, H / ph
        cx = float((xs * poids).sum() / poids.sum()) * sx
        cy = float((ys * poids).sum() / poids.sum()) * sy
        # Boîte du plat : on écarte les 3 % de points les plus isolés de chaque côté.
        x0, x1 = np.quantile(xs, [0.03, 0.97]) * sx
        y0, y1 = np.quantile(ys, [0.03, 0.97]) * sy
        boite = (x0, y0, x1, y1)
    if W / H > ratio:
        ch, cw = H, H * ratio
    else:
        cw, ch = W, W / ratio
    # Centre du cadre : entre le centre de gravité du plat et le centre de sa boîte.
    bx, by = (boite[0] + boite[2]) / 2, (boite[1] + boite[3]) / 2
    mx, my = (cx + bx) / 2, (cy + by) / 2
    left = min(max(mx - cw / 2, 0), W - cw)
    top = min(max(my - ch / 2, 0), H - ch)
    c = (round(left), round(top), round(left + cw), round(top + ch))
    # Le plat touche-t-il le bord du cadre (alors qu'il ne touche pas le bord de la photo) ?
    marge = 0.02 * max(W, H)
    coupe = ((boite[0] < c[0] - marge and c[0] > 0) or (boite[2] > c[2] + marge and c[2] < W) or
             (boite[1] < c[1] - marge and c[1] > 0) or (boite[3] > c[3] + marge and c[3] < H))
    return c, coupe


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
        v = img.copy()
        v.thumbnail((360, 360))
        sx = v.size[0] / img.size[0]
        dr = ImageDraw.Draw(v)
        for f, r, d in formats:
            c, coupe = cadre(img, r)
            img.crop(c).save(os.path.join(d, base + '.jpg'), quality=93, subsampling=0)
            dr.rectangle([c[0] * sx, c[1] * sx, c[2] * sx - 1, c[3] * sx - 1], outline=COULEURS.get(f, (200, 0, 0)), width=3)
            if coupe:
                alertes.append(f'{nom} : le plat touche le bord du cadre {f}')
        vignettes.append((nom, v))
        print('ok', nom)
    # Planche : 4 photos par ligne, le nom dessous.
    col, cel, lh = 4, 380, 26
    lignes = (len(vignettes) + col - 1) // col
    planche = Image.new('RGB', (col * cel, lignes * (cel + lh) + 40), (246, 244, 240))
    d = ImageDraw.Draw(planche)
    try:
        police = ImageFont.truetype('DejaVuSans.ttf', 14)
    except OSError:
        police = ImageFont.load_default()
    d.text((12, 12), 'Cadres : doré = 3:4, bleu = 4:5', fill=(60, 60, 60), font=police)
    for i, (nom, v) in enumerate(vignettes):
        x, y = (i % col) * cel + 10, 40 + (i // col) * (cel + lh)
        planche.paste(v, (x + (360 - v.size[0]) // 2, y + (360 - v.size[1]) // 2))
        d.text((x, y + 362), nom[:44], fill=(60, 60, 60), font=police)
    planche.save(os.path.join(dst, 'planche.jpg'), quality=88)
    with open(os.path.join(dst, 'a-verifier.txt'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(alertes) + ('\n' if alertes else 'Rien à vérifier.\n'))
    print(f'\n{len(fichiers)} photos, {len(formats)} formats → {dst}')
    print(f'{len(alertes)} cadre(s) à vérifier' if alertes else 'Aucun cadre à vérifier')


if __name__ == '__main__':
    main()
