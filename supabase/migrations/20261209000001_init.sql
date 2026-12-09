-- ═══════════════════════════════════════════════════════════════════════════
--  HI-Tech Dental — initial schema
--  All timestamps are timestamptz (stored UTC); clinic logic runs in Asia/Kolkata.
-- ═══════════════════════════════════════════════════════════════════════════

create extension if not exists btree_gist;
create extension if not exists pgcrypto;

-- ─── Enums ──────────────────────────────────────────────────────────────────
do $$ begin
  create type booking_status as enum
    ('pending', 'confirmed', 'completed', 'cancelled', 'no_show', 'expired', 'payment_failed');
exception when duplicate_object then null; end $$;

do $$ begin
  create type payment_mode as enum ('online', 'clinic');
exception when duplicate_object then null; end $$;

do $$ begin
  create type payment_status as enum
    ('created', 'authorized', 'captured', 'failed', 'refund_pending', 'refunded');
exception when duplicate_object then null; end $$;

-- ─── Admins ─────────────────────────────────────────────────────────────────
create table if not exists admin_users (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from admin_users where user_id = auth.uid());
$$;

-- ─── Settings (single row) ──────────────────────────────────────────────────
create table if not exists settings (
  id smallint primary key default 1 check (id = 1),
  slot_minutes int not null default 30 check (slot_minutes between 5 and 240),
  buffer_minutes int not null default 0 check (buffer_minutes between 0 and 120),
  hold_minutes int not null default 10 check (hold_minutes between 2 and 60),
  cancel_cutoff_hours int not null default 12 check (cancel_cutoff_hours between 0 and 168),
  max_advance_days int not null default 60 check (max_advance_days between 1 and 365),
  min_notice_minutes int not null default 60 check (min_notice_minutes between 0 and 2880),
  pay_at_clinic_enabled boolean not null default true,
  online_payment_enabled boolean not null default true,
  doctor jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- ─── Services ───────────────────────────────────────────────────────────────
create table if not exists services (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]+$'),
  name text not null,
  category text not null check (category in ('dental', 'aesthetic')),
  short_description text not null default '',
  description text not null default '',
  duration_minutes int not null default 30 check (duration_minutes between 5 and 480),
  fee_paise int not null default 0 check (fee_paise >= 0),
  price_note text not null default '',
  image_key text,
  active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ─── Schedule ───────────────────────────────────────────────────────────────
create table if not exists working_hours (
  weekday smallint primary key check (weekday between 0 and 6), -- 0 = Sunday
  is_open boolean not null default true,
  open_time time not null default '10:00',
  close_time time not null default '19:00',
  break_start time,
  break_end time,
  check (close_time > open_time),
  check ((break_start is null) = (break_end is null)),
  check (break_start is null or (break_end > break_start))
);

create table if not exists holidays (
  id uuid primary key default gen_random_uuid(),
  date date not null unique,
  reason text not null default 'Clinic closed',
  created_at timestamptz not null default now()
);

create table if not exists blocked_slots (
  id uuid primary key default gen_random_uuid(),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text not null default '',
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index if not exists blocked_slots_range_idx on blocked_slots using gist (tstzrange(starts_at, ends_at));

-- ─── Patients ───────────────────────────────────────────────────────────────
create table if not exists patients (
  id uuid primary key default gen_random_uuid(),
  phone text not null unique check (phone ~ '^[6-9][0-9]{9}$'),
  name text not null,
  email text,
  age int check (age between 0 and 120),
  gender text check (gender in ('female', 'male', 'other', 'prefer_not_to_say')),
  is_returning boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ─── Bookings ───────────────────────────────────────────────────────────────
create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  ref text not null unique,
  patient_id uuid not null references patients (id),
  service_id uuid not null references services (id),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  -- the slot is blocked until ends_at + buffer
  blocked_until timestamptz not null,
  status booking_status not null default 'pending',
  payment_mode payment_mode not null default 'online',
  amount_paise int not null default 0,
  hold_expires_at timestamptz,
  manage_token_hash text not null,
  -- snapshot of what the patient entered at booking time
  patient_name text not null,
  patient_phone text not null,
  patient_email text,
  patient_age int,
  patient_gender text,
  is_new_patient boolean not null default true,
  notes text,
  source text not null default 'online' check (source in ('online', 'admin')),
  reminder_sent_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check (blocked_until >= ends_at)
);

-- ★ No double booking — enforced by Postgres, not the UI.
-- Any two "active" bookings may not overlap in time. A concurrent insert of an
-- overlapping slot blocks until the first transaction finishes, then fails
-- with exclusion_violation (23P01).
do $$ begin
  alter table bookings add constraint bookings_no_overlap
    exclude using gist (tstzrange(starts_at, blocked_until, '[)') with &&)
    where (status in ('pending', 'confirmed', 'completed'));
exception when duplicate_object then null; end $$;

create index if not exists bookings_starts_at_idx on bookings (starts_at);
create index if not exists bookings_status_idx on bookings (status);
create index if not exists bookings_patient_idx on bookings (patient_id);

-- ─── Payments ───────────────────────────────────────────────────────────────
create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references bookings (id) on delete cascade,
  razorpay_order_id text not null unique,
  razorpay_payment_id text unique,
  amount_paise int not null check (amount_paise >= 0),
  currency text not null default 'INR',
  status payment_status not null default 'created',
  method text,
  error_reason text,
  refund_id text,
  refund_amount_paise int,
  refunded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists payments_booking_idx on payments (booking_id);

-- Webhook idempotency (Razorpay can deliver the same event more than once)
create table if not exists webhook_events (
  id text primary key,
  event text not null,
  received_at timestamptz not null default now()
);

-- ─── Content ────────────────────────────────────────────────────────────────
create table if not exists reviews (
  id uuid primary key default gen_random_uuid(),
  author text not null,
  rating smallint not null default 5 check (rating between 1 and 5),
  text text not null,
  translation text,
  language text,
  active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists faqs (
  id uuid primary key default gen_random_uuid(),
  question text not null,
  answer text not null,
  service_slug text,
  active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

-- ─── updated_at trigger ─────────────────────────────────────────────────────
create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

do $$ declare t text; begin
  foreach t in array array['settings','services','patients','bookings','payments'] loop
    execute format('drop trigger if exists %1$s_touch on %1$s', t);
    execute format('create trigger %1$s_touch before update on %1$s for each row execute function touch_updated_at()', t);
  end loop;
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
--  Booking RPCs (called from the server with the service-role key)
-- ═══════════════════════════════════════════════════════════════════════════

-- Human-friendly reference, e.g. HT-7K3P9Q (no 0/O/1/I)
create or replace function gen_booking_ref() returns text language plpgsql as $$
declare
  alphabet text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  r text;
begin
  loop
    r := 'HT-';
    for i in 1..6 loop
      r := r || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from bookings where ref = r);
  end loop;
  return r;
end $$;

-- Release holds whose payment window has passed (also run by cron).
create or replace function expire_stale_holds() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update bookings set status = 'expired'
   where status = 'pending' and hold_expires_at is not null and hold_expires_at < now();
  get diagnostics n = row_count;
  return n;
end $$;

-- Atomically create a booking (a 'pending' hold, or 'confirmed' for pay-at-clinic / admin).
-- Raises SLOT_TAKEN / SLOT_BLOCKED / HOLIDAY / IN_PAST so the API can answer clearly.
create or replace function create_booking(
  p_service_id uuid,
  p_starts_at timestamptz,
  p_patient_id uuid,
  p_status booking_status,
  p_payment_mode payment_mode,
  p_amount_paise int,
  p_hold_minutes int,
  p_token_hash text,
  p_patient jsonb,
  p_source text default 'online'
) returns bookings
language plpgsql security definer set search_path = public as $$
declare
  svc services;
  st settings;
  v_end timestamptz;
  v_blocked_until timestamptz;
  v_row bookings;
begin
  select * into svc from services where id = p_service_id;
  if not found then raise exception 'SERVICE_NOT_FOUND'; end if;
  select * into st from settings where id = 1;

  if p_starts_at < now() then raise exception 'IN_PAST'; end if;

  v_end := p_starts_at + make_interval(mins => svc.duration_minutes);
  v_blocked_until := v_end + make_interval(mins => coalesce(st.buffer_minutes, 0));

  if exists (select 1 from holidays where date = (p_starts_at at time zone 'Asia/Kolkata')::date) then
    raise exception 'HOLIDAY';
  end if;

  if exists (
    select 1 from blocked_slots b
     where tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(p_starts_at, v_end, '[)')
  ) then
    raise exception 'SLOT_BLOCKED';
  end if;

  -- free up any expired holds that overlap this slot
  update bookings set status = 'expired'
   where status = 'pending'
     and hold_expires_at < now()
     and tstzrange(starts_at, blocked_until, '[)') && tstzrange(p_starts_at, v_blocked_until, '[)');

  begin
    insert into bookings (
      ref, patient_id, service_id, starts_at, ends_at, blocked_until, status, payment_mode,
      amount_paise, hold_expires_at, manage_token_hash, patient_name, patient_phone, patient_email,
      patient_age, patient_gender, is_new_patient, notes, source
    ) values (
      gen_booking_ref(), p_patient_id, p_service_id, p_starts_at, v_end, v_blocked_until, p_status, p_payment_mode,
      p_amount_paise,
      case when p_status = 'pending' then now() + make_interval(mins => p_hold_minutes) end,
      p_token_hash,
      p_patient->>'name', p_patient->>'phone', nullif(p_patient->>'email', ''),
      nullif(p_patient->>'age', '')::int, nullif(p_patient->>'gender', ''),
      coalesce((p_patient->>'is_new_patient')::boolean, true), nullif(p_patient->>'notes', ''),
      p_source
    ) returning * into v_row;
  exception when exclusion_violation then
    raise exception 'SLOT_TAKEN';
  end;

  return v_row;
end $$;

-- Move a booking to a new start time (same service); overlap is still enforced by the constraint.
create or replace function reschedule_booking(p_booking_id uuid, p_new_start timestamptz)
returns bookings
language plpgsql security definer set search_path = public as $$
declare
  b bookings;
  svc services;
  st settings;
  v_end timestamptz;
  v_row bookings;
begin
  select * into b from bookings where id = p_booking_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if b.status not in ('confirmed') then raise exception 'NOT_RESCHEDULABLE'; end if;
  if p_new_start < now() then raise exception 'IN_PAST'; end if;
  select * into svc from services where id = b.service_id;
  select * into st from settings where id = 1;
  v_end := p_new_start + make_interval(mins => svc.duration_minutes);

  if exists (select 1 from holidays where date = (p_new_start at time zone 'Asia/Kolkata')::date) then
    raise exception 'HOLIDAY';
  end if;
  if exists (select 1 from blocked_slots x
              where tstzrange(x.starts_at, x.ends_at, '[)') && tstzrange(p_new_start, v_end, '[)')) then
    raise exception 'SLOT_BLOCKED';
  end if;

  update bookings set status = 'expired'
   where status = 'pending' and hold_expires_at < now()
     and tstzrange(starts_at, blocked_until, '[)')
         && tstzrange(p_new_start, v_end + make_interval(mins => coalesce(st.buffer_minutes, 0)), '[)');

  begin
    update bookings
       set starts_at = p_new_start,
           ends_at = v_end,
           blocked_until = v_end + make_interval(mins => coalesce(st.buffer_minutes, 0)),
           reminder_sent_at = null
     where id = p_booking_id
     returning * into v_row;
  exception when exclusion_violation then
    raise exception 'SLOT_TAKEN';
  end;
  return v_row;
end $$;

-- Confirm a booking after a verified payment.captured webhook.
-- Returns: 'confirmed' | 'already_confirmed' | 'conflict' (slot lost → refund) | 'not_found'
create or replace function confirm_paid_booking(p_booking_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare b bookings;
begin
  select * into b from bookings where id = p_booking_id for update;
  if not found then return 'not_found'; end if;
  if b.status in ('confirmed', 'completed') then return 'already_confirmed'; end if;
  if b.status in ('cancelled', 'no_show') then return 'conflict'; end if;
  begin
    -- pending / expired / payment_failed → confirmed, if the slot is still free
    update bookings set status = 'confirmed', hold_expires_at = null where id = p_booking_id;
  exception when exclusion_violation then
    return 'conflict';
  end;
  return 'confirmed';
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
--  Row Level Security
--  • Public (anon) may read active services, reviews, FAQs, schedule and settings.
--  • Booking/patient/payment data is never exposed to anon; the server uses the
--    service-role key (bypasses RLS) inside validated API routes.
--  • Admins (rows in admin_users) get full access via their logged-in session.
-- ═══════════════════════════════════════════════════════════════════════════
alter table admin_users enable row level security;
alter table settings enable row level security;
alter table services enable row level security;
alter table working_hours enable row level security;
alter table holidays enable row level security;
alter table blocked_slots enable row level security;
alter table patients enable row level security;
alter table bookings enable row level security;
alter table payments enable row level security;
alter table webhook_events enable row level security;
alter table reviews enable row level security;
alter table faqs enable row level security;

do $$ declare t text; begin
  foreach t in array array['settings','services','working_hours','holidays','blocked_slots','patients',
                           'bookings','payments','reviews','faqs'] loop
    execute format('drop policy if exists admin_all on %I', t);
    execute format('create policy admin_all on %I for all to authenticated using (is_admin()) with check (is_admin())', t);
  end loop;
end $$;

drop policy if exists admin_read_self on admin_users;
create policy admin_read_self on admin_users for select to authenticated using (user_id = auth.uid());

drop policy if exists public_read on services;
create policy public_read on services for select to anon, authenticated using (active);
drop policy if exists public_read on reviews;
create policy public_read on reviews for select to anon, authenticated using (active);
drop policy if exists public_read on faqs;
create policy public_read on faqs for select to anon, authenticated using (active);
drop policy if exists public_read on working_hours;
create policy public_read on working_hours for select to anon, authenticated using (true);
drop policy if exists public_read on holidays;
create policy public_read on holidays for select to anon, authenticated using (true);
drop policy if exists public_read on settings;
create policy public_read on settings for select to anon, authenticated using (true);

-- RPCs are for the server only
revoke execute on function create_booking(uuid, timestamptz, uuid, booking_status, payment_mode, int, int, text, jsonb, text) from public, anon, authenticated;
revoke execute on function reschedule_booking(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function confirm_paid_booking(uuid) from public, anon, authenticated;
revoke execute on function expire_stale_holds() from public, anon, authenticated;
grant execute on function create_booking(uuid, timestamptz, uuid, booking_status, payment_mode, int, int, text, jsonb, text) to service_role;
grant execute on function reschedule_booking(uuid, timestamptz) to service_role;
grant execute on function confirm_paid_booking(uuid) to service_role;
grant execute on function expire_stale_holds() to service_role;
