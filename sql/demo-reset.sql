-- ════════════════════════════════════════════════════════════════
-- Démo commerciale : un restaurant en démo repart toujours du même état.
--   demo_reset(slug) : efface les essais (réservations, salle, services,
--   offres Table Boost, clients) et remet le jeu de démo, avec des dates
--   recalculées à partir d'aujourd'hui. Remet aussi la carte telle qu'elle
--   était au départ (copie gardée dans app_kv « demo-menu:<slug> »).
-- Garde-fous : ne marche que pour un slug marqué démo dans app_kv
-- (« demo:<slug> ») et pour un administrateur de ce restaurant.
-- Noms de démo uniquement (jamais de vrais clients).
-- ════════════════════════════════════════════════════════════════
create or replace function public.demo_reset(p_slug text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  sp_salle uuid; sp_ter uuid; t uuid[] := '{}'; tid uuid;
  names text[] := array['Camille Roussel','Hugo Martin','Léa Bernard','Sarah Dubois','Thomas Petit','Inès Moreau','Julien Laurent','Chloé Simon','Lucas Michel','Manon Lefebvre','Nathan Garcia','Emma David'];
  -- Réservations par jour (aujourd'hui, puis les 6 jours suivants) : 2 soirs creux pour Table Boost.
  per_day int[] := array[6,2,7,9,11,3,8];
  slots text[] := array['12:00','12:30','13:00','19:00','19:30','20:00','20:30','21:00','21:30'];
  covers int[] := array[2,4,2,3,6,2,4,2,5,2,8,3];
  d int; k int; n int := 0; menu jsonb;
begin
  if not exists (select 1 from app_kv where key = 'demo:' || p_slug) then
    raise exception 'Ce restaurant n''est pas en démo';
  end if;
  if auth.uid() is null or not exists (select 1 from restaurant_admins where user_id = auth.uid() and client_slug = p_slug) then
    raise exception 'Accès réservé à l''administrateur de la démo';
  end if;

  delete from restaurant_reservations where client_slug = p_slug;
  delete from restaurant_waitlist where client_slug = p_slug;
  delete from boost_offers where client_slug = p_slug;
  delete from restaurant_tables where client_slug = p_slug;
  delete from restaurant_spaces where client_slug = p_slug;
  delete from restaurant_services where client_slug = p_slug;
  delete from resa_clients where client_slug = p_slug;

  select value into menu from app_kv where key = 'demo-menu:' || p_slug;
  if menu is not null then
    update menu_data set data = menu, updated_at = now() where client_slug = p_slug;
  end if;

  insert into restaurant_services (client_slug, name, start_time, end_time, sort_order)
  values (p_slug, 'Midi', '12:00', '14:30', 1), (p_slug, 'Soir', '19:00', '22:30', 2);

  insert into restaurant_spaces (client_slug, name, sort_order) values (p_slug, 'Salle', 1) returning id into sp_salle;
  insert into restaurant_spaces (client_slug, name, sort_order) values (p_slug, 'Terrasse', 2) returning id into sp_ter;
  for k in 1..8 loop
    insert into restaurant_tables (client_slug, space_id, name, seats)
    values (p_slug, sp_salle, 'Table ' || k, case when k in (3,6) then 6 when k % 2 = 0 then 4 else 2 end) returning id into tid;
    t := t || tid;
  end loop;
  for k in 1..4 loop
    insert into restaurant_tables (client_slug, space_id, name, seats)
    values (p_slug, sp_ter, 'Terrasse ' || k, case when k = 4 then 4 else 2 end) returning id into tid;
    t := t || tid;
  end loop;

  for d in 0..6 loop
    for k in 1..per_day[d + 1] loop
      n := n + 1;
      insert into restaurant_reservations (ref, client_slug, from_name, from_email, phone, date_iso, date_label, slot, covers, espace, status, table_ids, created_at, source_code)
      values (
        'DEMO-' || upper(substr(md5(p_slug || d || '-' || k), 1, 5)),
        p_slug,
        names[((n - 1) % 12) + 1],
        lower(replace(replace(replace(names[((n - 1) % 12) + 1], ' ', '.'), 'é', 'e'), 'è', 'e')) || '@example.com',
        '06 00 00 00 ' || lpad(((n * 7) % 100)::text, 2, '0'),
        current_date + d,
        to_char(current_date + d, 'DD/MM/YYYY'),
        slots[((n * 5) % 9) + 1],
        covers[((n - 1) % 12) + 1],
        case when k % 4 = 0 then 'Terrasse' else 'Salle' end,
        'confirmed',
        array[t[((n - 1) % 12) + 1]],
        now() - ((7 - d) || ' hours')::interval,
        case when k % 3 = 0 then 'instagram' when k % 3 = 1 then 'google' else null end
      );
    end loop;
  end loop;

  insert into resa_clients (client_slug, email, phone, name, visits, first_seen, last_seen, marketing_optin, source)
  select p_slug,
         lower(replace(replace(replace(x, ' ', '.'), 'é', 'e'), 'è', 'e')) || '@example.com',
         null, x, 1 + (i % 5), now() - ((40 + i * 9) || ' days')::interval, now() - ((i * 4) || ' days')::interval, i % 4 <> 0, 'demo'
  from unnest(names) with ordinality as u(x, i);

  return jsonb_build_object('ok', true, 'reservations', n, 'tables', array_length(t, 1));
end $$;

revoke all on function public.demo_reset(text) from public, anon;
grant execute on function public.demo_reset(text) to authenticated;
