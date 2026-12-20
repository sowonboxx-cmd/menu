#!/usr/bin/env python3
"""Publie la préview Drevici (drevici-preview/) vers le site en ligne (drevici/).
À lancer UNIQUEMENT quand Will a dit « publie ».
Copie les fichiers du site, puis remplace les réglages « copie de test » par ceux du vrai restaurant.
Ne touche pas aux fichiers propres au site en ligne (reservations.html = ancien admin, calendar.html, fidelite.html, qrc/qrf, edito.json, menu.json, cabine/)."""
import shutil, os, re, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC, DST = os.path.join(ROOT, 'drevici-preview'), os.path.join(ROOT, 'drevici')
FILES = ['index.html', 'book.html', 'resa.html', 'admin.html', 'gestion.html', 'floorplan.js', 'confidentialite.html', 'sw.js', 'admin.webmanifest', 'carte-papier.html', 'accueil.html', 'free-oyster.html', 'free-oyster-reglement.html', 'plat-test.html', 'halloween-2026.html', 'halloween-2026-reglement.html']  # accueil.html : page d'entrée commune Paris / Surzur (Paris seulement)
DIRS = ['club', 'seo', 'media', 'charte', 'studio', 'jeu', 'carte-papier']  # studio/ : seule la page d'accueil (index.html) vient du labo ; calendar et tracker restent ceux du site en ligne

def sub(text, old, new, path):
    if old not in text: sys.exit(f'⚠ {path} : motif introuvable → {old[:70]}')
    return text.replace(old, new)

# L'ancien tableau des réservations (drevici/admin.html, propre au site en ligne) libère /admin
# pour le nouvel espace restaurateur : il est gardé sous /reservations.
old = os.path.join(DST, 'admin.html')
if os.path.exists(old) and 'Espace restaurateur' not in open(old, encoding='utf-8').read() and not os.path.exists(os.path.join(DST, 'reservations.html')):
    os.rename(old, os.path.join(DST, 'reservations.html'))
for f in FILES: shutil.copy2(os.path.join(SRC, f), os.path.join(DST, f))

# Adresses standard (une seule fois) : /cabine → /studio, outils et landing pages rangés,
# avec une petite page de redirection à chaque ancienne adresse (QR codes déjà imprimés).
def redirect(path, target, title):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, 'w', encoding='utf-8').write(f'<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>{title}</title><script>location.replace({target!r}+location.search+location.hash);</script><meta http-equiv="refresh" content="0;url={target}"></head><body><a href="{target}">{title}</a></body></html>')
def move(src, dst, target, title):
    s, d = os.path.join(DST, src), os.path.join(DST, dst)
    if os.path.exists(s) and 'location.replace' not in open(s, encoding='utf-8', errors='ignore').read()[:600]:
        os.makedirs(os.path.dirname(d), exist_ok=True); shutil.move(s, d); redirect(s, target, title)
if os.path.isdir(os.path.join(DST, 'cabine')) and not os.path.isdir(os.path.join(DST, 'studio')):
    shutil.move(os.path.join(DST, 'cabine'), os.path.join(DST, 'studio'))
    redirect(os.path.join(DST, 'cabine', 'index.html'), '/studio/', 'Studio')
    redirect(os.path.join(DST, 'cabine', 'tracker.html'), '/studio/tracker', 'Studio')
move('calendar.html', 'studio/calendar.html', '/studio/calendar', 'Calendrier')
for f in ('qrc', 'qrf', 'fidelite'): move(f + '.html', 'p/' + f + '.html', '/p/' + f, 'Drevici Oyster')
st = os.path.join(DST, 'studio', 'index.html')
if os.path.exists(st):
    t = open(st, encoding='utf-8').read()
    t = t.replace('data-prod="calendar.html"', 'data-prod="studio/calendar"').replace('data-prod="admin.html"', 'data-prod="reservations"')
    open(st, 'w', encoding='utf-8').write(t)
# Icônes « écran d'accueil » (iPhone/Android) : copiées telles quelles
for f in ('apple-touch-icon.png', 'icon-512.png'): shutil.copy2(os.path.join(SRC, f), os.path.join(DST, f))
for d in DIRS:
    if os.path.isdir(os.path.join(SRC, d)): shutil.copytree(os.path.join(SRC, d), os.path.join(DST, d), dirs_exist_ok=True)

P = {
 'accueil.html': [
   ("https://drevici-preview.beltab.app", "https://drevici.beltab.app"),
 ],
 'index.html': [
   ("const CLIENT_SLUG_RACINE = 'drevici-preview';", "const CLIENT_SLUG_RACINE = 'drevici';"),
   ("// Préview seulement : ?resto=surzur montre la carte de Surzur en cours de préparation (copie « drevici-surzur-test »).\n// Préview : affiche les données de l'admin préview (« drevici-test »), pour voir sur le site ce qu'on règle dans l'admin (Will, 24/11/2026). ?donnees=prod pour revenir aux données en ligne.\nconst CLIENT_SLUG = (IS_PREVIEW && new URLSearchParams(location.search).get('resto') === 'surzur') ? 'drevici-surzur-test' : (IS_PREVIEW && new URLSearchParams(location.search).get('donnees') !== 'prod') ? _lastSegment.replace(/-preview$/, '') + '-test' : _lastSegment.replace(/-preview$/, '');", "const CLIENT_SLUG = _lastSegment.replace(/-preview$/, '');"),
   ("const CLUB_ON = /preview|localhost|127\\.0\\.0\\.1|file:/.test(location.href);", "const CLUB_ON = true;"),
   ("const CLUB_SLUG = 'drevici-test';", "const CLUB_SLUG = 'drevici-paris';"),
 ],
 'studio/index.html': [
   ("const QR_SITE='https://drevici-preview.beltab.app';", "const QR_SITE='https://drevici.beltab.app';"),
   ("const JEU_SLUG='drevici-test';", "const JEU_SLUG='drevici-paris';"),
 ],
 'free-oyster.html': [
   ("const JEU_SLUG = 'drevici-test';", "const JEU_SLUG = 'drevici-paris';"),
 ],
 'halloween-2026.html': [
   ("const JEU_SLUG = 'drevici-test--halloween-2026';", "const JEU_SLUG = 'drevici-paris--halloween-2026';"),
 ],
 'plat-test.html': [
   ("const SLUG = 'drevici-test';", "const SLUG = 'drevici-paris';"),
 ],
 'book.html': [
   ("const WRITE_SLUG = 'drevici-test';", "const WRITE_SLUG = 'drevici-paris';"),
 ],
 'admin.html': [
   ("// Préview seulement : ?resto=surzur ouvre l'admin de Surzur (copie de la carte « drevici-surzur-test », vraies tables de Surzur). Retiré à la publication.\nconst PV_SURZUR=QS.get('resto')==='surzur'&&!QS.get('slug');\n", ""),
   ("const SLUG=QS.get('slug')||(PV_SURZUR?'drevici-surzur-test':'drevici-test');", "const SLUG=QS.get('slug')||'drevici';"),
   ("const RESA_SLUG=PV_SURZUR?'drevici-surzur':'drevici-paris', STATS_SLUG=PV_SURZUR?'drevici-surzur':'drevici';", "const RESA_SLUG='drevici-paris', STATS_SLUG='drevici';"),
   ("<span class=\"pill-test\">${PV_SURZUR?'Surzur · copie de test':'Copie de test'}</span>", ""),
   ("const SITE_URL='https://drevici-preview.beltab.app/';", "const SITE_URL='https://drevici.beltab.app/';"),
   ("const CL_SLUG=SLUG;", "const CL_SLUG='drevici-paris';"),
   ("const VENUE=PV_SURZUR?'Surzur':'Paris';", "const VENUE='Paris';"),
   ("const VENUES=[['Paris','https://drevici-preview.beltab.app/admin'],['Surzur','https://drevici-preview.beltab.app/admin?resto=surzur']];", "const VENUES=[['Paris','https://drevici.beltab.app/admin'],['Surzur','https://drevici-surzur.beltab.app/admin']];"),
 ],
}
for f, pairs in P.items():
    p = os.path.join(DST, f); t = open(p, encoding='utf-8').read()
    for a, b in pairs: t = sub(t, a, b, f)
    open(p, 'w', encoding='utf-8').write(t)
# garde-fou : plus aucune trace des réglages de test dans le site en ligne
for f in FILES:
    t = open(os.path.join(DST, f), encoding='utf-8').read()
    bad = [m for m in ("'drevici-test'", "'drevici-test--", "drevici-preview.beltab.app") if m in t]
    if bad: sys.exit(f'⚠ {f} contient encore {bad}')
print('OK : préview copiée dans drevici/ avec les réglages du vrai restaurant.')

# Surzur suit toujours Paris : même version du site, avec ses propres réglages.
import subprocess
subprocess.run([sys.executable, os.path.join(ROOT, 'tools', 'publie-surzur.py')], check=True)

# Le socle commun (Chez Soyonne et les autres sites Beltab) suit toujours le labo : on le refabrique à chaque
# publication, pour qu'il ne prenne plus jamais de retard (Will, 20/12/2026). S'il ne se fabrique pas, on le dit tout de suite.
r = subprocess.run([sys.executable, os.path.join(ROOT, 'tools', 'socle.py')])
if r.returncode != 0:
    sys.exit('⚠ Drevici est publié, mais le socle commun ne s\'est pas fabriqué : un repère du labo a changé, à corriger dans tools/socle.py.')
print('OK : socle commun refabriqué (beltab/). À pousser avec le reste.')
