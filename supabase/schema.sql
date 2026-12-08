-- GrindHaus POS — Supabase schema. Paste the whole file into the Supabase SQL editor and click Run.
-- Safe to run again: it creates what is missing and replaces functions, triggers and policies.
-- Access model: only signed-in users listed in public.staff can use the POS.
--   owner : everything (menu, settings, staff list, sales)
--   staff : read menu/settings, record sales, void sales

-- ---------- staff allowlist ----------
create table if not exists public.staff (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'staff' check (role in ('owner','staff')),
  display_name text,
  created_at timestamptz not null default now()
);

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff where user_id = auth.uid());
$$;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff where user_id = auth.uid() and role = 'owner');
$$;

-- ---------- settings (single row) ----------
create table if not exists public.settings (
  id int primary key default 1 check (id = 1),
  name text not null default 'GrindHaus',
  footer text not null default '',
  tax_rate numeric(5,2) not null default 0 check (tax_rate >= 0),
  prefix text not null default 'GH' check (prefix ~ '^[A-Z0-9]{1,6}$'),
  round_cash boolean not null default true,
  payments text[] not null default array['Cash'],
  categories text[] not null default array[]::text[],
  updated_at timestamptz not null default now()
);

-- ---------- products ----------
create table if not exists public.products (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  price numeric(10,2) not null check (price >= 0),
  category text not null,
  sort_order int not null default 0,
  active boolean not null default true,
  track_stock boolean not null default false,
  stock int check (stock is null or stock >= 0),
  updated_at timestamptz not null default now()
);

-- ---------- orders ----------
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_no text unique,                       -- set by trigger, e.g. GH-261209-001
  created_at timestamptz not null default now(),
  items jsonb not null,                       -- [{id, name, price, qty}]
  subtotal numeric(10,2) not null,
  discount numeric(10,2) not null default 0,
  discount_label text not null default '',
  tax numeric(10,2) not null default 0,
  rounding numeric(10,2) not null default 0,
  total numeric(10,2) not null,
  payment text not null,
  received numeric(10,2) not null,
  change_due numeric(10,2) not null default 0,
  note text not null default '',
  voided boolean not null default false,
  voided_at timestamptz,
  created_by uuid default auth.uid() references auth.users(id)
);
create index if not exists orders_created_at_idx on public.orders (created_at desc);

-- Daily order numbers without races: one counter row per Malaysian calendar day.
create table if not exists public.order_counters (
  day date primary key,
  n int not null
);

create or replace function public.assign_order_no() returns trigger
language plpgsql security definer set search_path = public as $$
declare d date := (now() at time zone 'Asia/Kuala_Lumpur')::date; seq int; pre text;
begin
  insert into public.order_counters(day, n) values (d, 1)
  on conflict (day) do update set n = public.order_counters.n + 1
  returning n into seq;
  select prefix into pre from public.settings where id = 1;
  new.order_no := coalesce(pre,'GH') || '-' || to_char(d,'YYMMDD') || '-' || lpad(seq::text, 3, '0');
  new.created_by := auth.uid();
  new.created_at := now();      -- the server clock, not the phone's
  new.voided := false;          -- a sale can't be recorded as already voided
  new.voided_at := null;
  return new;
end $$;
drop trigger if exists orders_assign_no on public.orders;
create trigger orders_assign_no before insert on public.orders
for each row execute function public.assign_order_no();

-- Stock: deduct on sale, restore on void (only for products with track_stock).
create or replace function public.apply_stock() returns trigger
language plpgsql security definer set search_path = public as $$
declare it jsonb; sign int;
begin
  if tg_op = 'INSERT' then sign := -1;
  elsif tg_op = 'UPDATE' and new.voided and not old.voided then sign := 1;
  else return new; end if;
  for it in select * from jsonb_array_elements(new.items) loop
    update public.products
       set stock = greatest(0, coalesce(stock,0) + sign * (it->>'qty')::int)
     where id = it->>'id' and track_stock;
  end loop;
  return new;
end $$;
drop trigger if exists orders_apply_stock on public.orders;
create trigger orders_apply_stock after insert or update of voided on public.orders
for each row execute function public.apply_stock();

-- Staff may only flip voided on (no editing amounts after the fact).
create or replace function public.guard_order_update() returns trigger
language plpgsql as $$
begin
  if old.voided and not new.voided then
    raise exception 'A voided sale cannot be restored. Ring it up again instead.';
  end if;
  if not public.is_owner() then
    if (to_jsonb(new) - 'voided' - 'voided_at') <> (to_jsonb(old) - 'voided' - 'voided_at')
    then
      raise exception 'Staff can only void a sale';
    end if;
  end if;
  if new.voided and not old.voided then new.voided_at := now(); end if;
  return new;
end $$;
drop trigger if exists orders_guard_update on public.orders;
create trigger orders_guard_update before update on public.orders
for each row execute function public.guard_order_update();

-- ---------- reporting helper: one row per drink sold ----------
create or replace view public.order_lines with (security_invoker = true) as
select o.id as order_id, o.order_no, o.created_at, o.payment, o.voided,
       l->>'id' as product_id, l->>'name' as name,
       (l->>'qty')::int as qty, (l->>'price')::numeric(10,2) as price,
       (l->>'qty')::int * (l->>'price')::numeric(10,2) as line_total
from public.orders o, jsonb_array_elements(o.items) l;

-- ---------- row level security ----------
alter table public.staff enable row level security;
alter table public.settings enable row level security;
alter table public.products enable row level security;
alter table public.orders enable row level security;
alter table public.order_counters enable row level security;  -- no policies: only triggers touch it

drop policy if exists staff_read on public.staff;
create policy staff_read  on public.staff for select to authenticated using (public.is_staff());
drop policy if exists staff_owner on public.staff;
create policy staff_owner on public.staff for all    to authenticated using (public.is_owner()) with check (public.is_owner());

drop policy if exists settings_read on public.settings;
create policy settings_read  on public.settings for select to authenticated using (public.is_staff());
drop policy if exists settings_write on public.settings;
create policy settings_write on public.settings for all    to authenticated using (public.is_owner()) with check (public.is_owner());

drop policy if exists products_read on public.products;
create policy products_read  on public.products for select to authenticated using (public.is_staff());
drop policy if exists products_write on public.products;
create policy products_write on public.products for all    to authenticated using (public.is_owner()) with check (public.is_owner());

drop policy if exists orders_read on public.orders;
create policy orders_read   on public.orders for select to authenticated using (public.is_staff());
drop policy if exists orders_insert on public.orders;
create policy orders_insert on public.orders for insert to authenticated with check (public.is_staff());
drop policy if exists orders_void on public.orders;
create policy orders_void   on public.orders for update to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists orders_delete on public.orders;
create policy orders_delete on public.orders for delete to authenticated using (public.is_owner());

-- ---------- realtime (live updates across devices) ----------
do $$
declare t text;
begin
  foreach t in array array['products','orders','settings'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------- keep-alive ----------
-- The GitHub Actions job calls this every few days so the free project isn't paused.
-- It reads nothing: it only proves the database answered.
create or replace function public.ping() returns text
language sql stable as $$ select 'ok'::text $$;
grant execute on function public.ping() to anon, authenticated;

-- ---------- seed (menu + settings exported from the claude.ai version) ----------
insert into public.settings (id, name, footer, tax_rate, prefix, round_cash, payments, categories) values
  (1, 'GrindHaus', 'Thank you for supporting GrindHaus!', 0, 'GH', true,
   array['Cash','Card','DuitNow QR','E-wallet'],
   array['Signature','Coffee','Non Coffee','Refresher','Other'])
on conflict (id) do nothing;

insert into public.products (id, name, price, category, sort_order) values
  ('montblanc-iced','Mont Blanc (Iced)',14,'Signature',0),
  ('tiramisu-iced','Cloud Tiramisu Latte (Iced)',13,'Signature',1),
  ('sunnypop-iced','Sunny Pop (Iced)',13,'Signature',2),
  ('americano-hot','Americano (Hot)',8,'Coffee',3),
  ('americano-iced','Americano (Iced)',9,'Coffee',4),
  ('latte-hot','Latte (Hot)',9,'Coffee',5),
  ('latte-iced','Latte (Iced)',10,'Coffee',6),
  ('spanish-hot','Spanish Latte (Hot)',10,'Coffee',7),
  ('spanish-iced','Spanish Latte (Iced)',11,'Coffee',8),
  ('mocha-hot','Mocha (Hot)',10,'Coffee',9),
  ('mocha-iced','Mocha (Iced)',11,'Coffee',10),
  ('cortado-hot','Cortado (Hot)',7,'Coffee',11),
  ('chocolate-hot','Chocolate (Hot)',9,'Non Coffee',12),
  ('chocolate-iced','Chocolate (Iced)',10,'Non Coffee',13),
  ('blackforest-iced','Black Forest (Iced)',11,'Non Coffee',14),
  ('smatcha-iced','Strawberry Matcha (Iced)',13,'Non Coffee',15),
  ('bmatcha-iced','Blueberry Matcha (Iced)',13,'Non Coffee',16),
  ('smojito-iced','Strawberry Mojito (Iced)',10,'Refresher',17),
  ('bmojito-iced','Blueberry Mojito (Iced)',10,'Refresher',18)
on conflict (id) do nothing;

-- After Emir signs up once in the app, make him owner (replace the email):
-- insert into public.staff (user_id, role, display_name)
-- select id, 'owner', 'Emir' from auth.users where email = 'YOUR_EMAIL_HERE';
