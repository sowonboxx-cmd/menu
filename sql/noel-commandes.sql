-- Commandes de Noël Drevici payées par Stripe (worker noel-checkout).
-- Écriture : uniquement le worker (clé service). Lecture : les admins du restaurant concerné.
create table if not exists public.noel_orders (
  id                    text primary key,              -- DRV-2412-XXXX (Paris) / DRS-… (Surzur)
  site                  text not null check (site in ('paris','surzur')),
  client_slug           text not null,                 -- drevici-paris / drevici-surzur
  status                text not null default 'pending' check (status in ('pending','paid','expired','failed','refunded')),
  lines                 jsonb not null,                -- [{ref,qty,name,desc,price,cents}]
  subtotal_cents        integer not null,
  discount_cents        integer not null default 0,
  total_cents           integer not null,
  amount_paid_cents     integer,
  promo                 text,
  gift                  boolean not null default false, -- six huîtres offertes (Paris, dès 100 €)
  pickup_day            text not null,                 -- '24' / '31'
  pickup_slot           text not null,
  name                  text not null,
  tel                   text not null,
  email                 text,
  stripe_session        text unique,
  stripe_payment_intent text,
  livemode              boolean not null default false,
  created_at            timestamptz not null default now(),
  paid_at               timestamptz
);
create index if not exists noel_orders_pickup on public.noel_orders (client_slug, pickup_day, pickup_slot) where status = 'paid';

alter table public.noel_orders enable row level security;
drop policy if exists noel_orders_admin on public.noel_orders;
create policy noel_orders_admin on public.noel_orders for select to authenticated
  using (exists (select 1 from public.restaurant_admins a where a.user_id = auth.uid() and a.client_slug = noel_orders.client_slug));

-- Droits : sur ce projet, les nouvelles tables n'ont aucun droit par défaut (sans ça, le worker reçoit 403).
grant select, insert, update on public.noel_orders to service_role;
grant select on public.noel_orders to authenticated;

-- Livraison à domicile (Paris, forfait 20 €)
alter table public.noel_orders add column if not exists delivery_cents integer not null default 0;
alter table public.noel_orders add column if not exists address text;
