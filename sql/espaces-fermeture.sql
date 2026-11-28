-- Fermeture d'un espace sur une période (ex. la terrasse l'hiver) : il n'est plus proposé à la réservation
-- pour les dates comprises entre ferme_du et ferme_au (sans ferme_au : fermé jusqu'à nouvel ordre).
-- Les tables restent enregistrées : rien à recréer au printemps, il suffit de vider ou changer les dates.
-- À coller une fois dans Supabase → SQL Editor → Run.
alter table public.restaurant_spaces add column if not exists ferme_du date;
alter table public.restaurant_spaces add column if not exists ferme_au date;

-- Drevici Paris : plus de terrasse à partir du 1er décembre 2026 (dernier jour réservable : 30 novembre).
update public.restaurant_spaces set ferme_du = '2026-12-01', ferme_au = null
where client_slug = 'drevici-paris' and name = 'Terrasse';
