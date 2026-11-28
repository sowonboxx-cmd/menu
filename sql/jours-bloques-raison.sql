-- Raison d'un jour bloqué (Privatisation, Fermeture exceptionnelle, Maintenance, Problème d'approvisionnement, ou texte libre).
-- Admin Drevici, page Réservations, bouton « Bloquer » (Will, 28/11/2026). Sans cette colonne, le blocage marche quand même, sans la raison.
alter table public.blocked_dates add column if not exists reason text;
