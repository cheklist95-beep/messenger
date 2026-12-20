-- Snichat: unified initial database setup for the existing Supabase project.
-- Apply only after confirming the target project's public schema is empty.
-- This script does not drop, truncate, or overwrite application data.
-- It is wrapped in one transaction: any error rolls back all changes.
-- Never put Supabase service_role credentials in a client app.

begin;

do $preflight$
begin
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'Preflight failed: Supabase service_role role is missing';
  end if;
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise exception 'Preflight failed: supabase_realtime publication is missing';
  end if;
end
$preflight$;

-- ============================================================
-- SOURCE: supabase/migrations/0001_snichat_staging.sql
-- ============================================================
-- Snichat staging schema. Apply ONLY to a new Supabase project.
-- All access is server-mediated with the service_role key in Edge Functions.
-- Never expose service_role credentials to the browser or Android client.

create table if not exists public.snichat_users (
  phone text primary key check (phone ~ '^[0-9]{7,15}$'),
  credential jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.snichat_profiles (
  phone text primary key references public.snichat_users(phone) on delete cascade,
  profile jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists public.snichat_groups (
  group_id text primary key,
  owner_phone text not null references public.snichat_users(phone),
  payload jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists public.snichat_messages (
  chat_key text not null,
  sender_phone text not null references public.snichat_users(phone),
  message_id text not null,
  payload jsonb not null,
  sent_at timestamptz not null default now(),
  primary key (chat_key, sender_phone, message_id)
);
create index if not exists snichat_messages_chat_time on public.snichat_messages(chat_key, sent_at desc);
create table if not exists public.snichat_inbox (
  recipient_phone text not null references public.snichat_users(phone) on delete cascade,
  sender_phone text not null,
  message_id text not null,
  group_id text not null default '',
  payload jsonb not null,
  created_at timestamptz not null default now(),
  primary key (recipient_phone, sender_phone, message_id, group_id)
);
create index if not exists snichat_inbox_recipient_time on public.snichat_inbox(recipient_phone, created_at);
create table if not exists public.snichat_blocks (
  blocker_phone text not null references public.snichat_users(phone) on delete cascade,
  blocked_phone text not null references public.snichat_users(phone) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_phone, blocked_phone),
  check (blocker_phone <> blocked_phone)
);
create table if not exists public.snichat_media (
  media_id text primary key,
  media_type text not null check (media_type in ('photo','video','audio')),
  owner_phone text not null references public.snichat_users(phone),
  payload jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists public.snichat_push (
  phone text primary key references public.snichat_users(phone) on delete cascade,
  web_subscription jsonb,
  fcm_tokens jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists public.snichat_presence (
  phone text primary key references public.snichat_users(phone) on delete cascade,
  last_seen timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- All application tables are private to trusted Edge Functions.
do $$
declare t text;
begin
  foreach t in array array[
    'snichat_users','snichat_profiles','snichat_groups','snichat_messages',
    'snichat_inbox','snichat_blocks','snichat_media','snichat_push','snichat_presence'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
  end loop;
end $$;

-- Realtime publishes message mutations to trusted subscribers. Client-side
-- authorization still must be implemented in Edge Functions before release.
do $$
begin
  alter publication supabase_realtime add table public.snichat_messages;
exception when duplicate_object then null;
end $$;

-- ============================================================
-- SOURCE: supabase/migrations/20261220000200_auth_atomicity.sql
-- ============================================================
-- Atomic per-device auth sessions and shared rate limiting for Snichat staging.
-- Apply only after 0001_snichat_staging.sql in the NEW staging project.

create table if not exists public.snichat_auth_attempts (
  phone text primary key check (phone ~ '^[0-9]{7,15}$'),
  window_started_at timestamptz not null default now(),
  attempts integer not null default 0 check (attempts >= 0)
);

alter table public.snichat_auth_attempts enable row level security;
revoke all on table public.snichat_auth_attempts from anon, authenticated;
grant all on table public.snichat_auth_attempts to service_role;

create or replace function public.snichat_auth_rate_limit(
  p_phone text,
  p_limit integer default 8,
  p_window_seconds integer default 900
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  allowed boolean;
  v_now timestamptz := clock_timestamp();
begin
  if p_phone is null or p_limit is null or p_window_seconds is null
     or p_phone !~ '^[0-9]{7,15}$'
     or p_limit < 1 or p_window_seconds < 1 then
    return false;
  end if;

  insert into public.snichat_auth_attempts(phone, window_started_at, attempts)
  values (p_phone, v_now, 1)
  on conflict (phone) do update
    set window_started_at = case
          when public.snichat_auth_attempts.window_started_at
               <= v_now - make_interval(secs => p_window_seconds)
          then v_now
          else public.snichat_auth_attempts.window_started_at
        end,
        attempts = case
          when public.snichat_auth_attempts.window_started_at
               <= v_now - make_interval(secs => p_window_seconds)
          then 1
          else public.snichat_auth_attempts.attempts + 1
        end
  returning attempts <= p_limit into allowed;

  return coalesce(allowed, false);
end;
$$;

create or replace function public.snichat_auth_session(
  p_phone text,
  p_token_hash text,
  p_action text
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  changed integer;
begin
  if p_phone is null or p_token_hash is null or p_action is null
     or p_phone !~ '^[0-9]{7,15}$'
     or p_token_hash !~ '^[0-9a-f]{64}$'
     or p_action not in ('add', 'revoke') then
    return false;
  end if;

  if p_action = 'add' then
    update public.snichat_users u
       set credential =
         (u.credential - 'tokenHash' - 'tokenHashes')
         || jsonb_build_object(
              'tokenHashes',
              (
                select coalesce(jsonb_agg(z.token_hash order by z.position), '[]'::jsonb)
                from (
                  select q.token_hash, max(q.position) as position
                  from (
                    select e.value as token_hash, e.ordinality::bigint as position
                    from jsonb_array_elements_text(
                      case
                        when jsonb_typeof(u.credential->'tokenHashes') = 'array'
                        then u.credential->'tokenHashes'
                        else '[]'::jsonb
                      end
                    ) with ordinality as e(value, ordinality)
                    union all
                    select p_token_hash, 9223372036854775807::bigint
                  ) q
                  group by q.token_hash
                  order by max(q.position) desc
                  limit 20
                ) z
              )
            )
         || jsonb_build_object(
              'lastLogin',
              floor(extract(epoch from clock_timestamp()) * 1000)::bigint
            ),
           updated_at = clock_timestamp()
     where u.phone = p_phone;
  else
    update public.snichat_users u
       set credential =
         (u.credential - 'tokenHash' - 'tokenHashes')
         || jsonb_build_object(
              'tokenHashes',
              coalesce((
                select jsonb_agg(e.value)
                from jsonb_array_elements_text(
                  case
                    when jsonb_typeof(u.credential->'tokenHashes') = 'array'
                    then u.credential->'tokenHashes'
                    else '[]'::jsonb
                  end
                ) as e(value)
                where e.value <> p_token_hash
              ), '[]'::jsonb)
            ),
           updated_at = clock_timestamp()
     where u.phone = p_phone;
  end if;

  get diagnostics changed = row_count;
  return changed = 1;
end;
$$;

revoke all on function public.snichat_auth_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.snichat_auth_rate_limit(text, integer, integer) to service_role;
revoke all on function public.snichat_auth_session(text, text, text) from public, anon, authenticated;
grant execute on function public.snichat_auth_session(text, text, text) to service_role;

-- ============================================================
-- SOURCE: supabase/migrations/20261220000300_atomic_push_registration.sql
-- ============================================================
-- Atomic push-device registration. Prevent concurrent devices from overwriting each other's tokens.
-- Apply after 0001_snichat_staging.sql in the NEW staging project.

create or replace function public.snichat_push_register(
  p_phone text,
  p_action text,
  p_fcm_token text default null,
  p_web_subscription jsonb default null
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  valid_subscription boolean;
begin
  if p_phone is null or p_phone !~ '^[0-9]{7,15}$' then
    return false;
  end if;

  if p_action = 'fcm.register' then
    if p_fcm_token is null or length(p_fcm_token) < 20 or length(p_fcm_token) > 4096 then
      return false;
    end if;

    insert into public.snichat_push(phone, fcm_tokens)
    values (p_phone, jsonb_build_array(p_fcm_token))
    on conflict (phone) do update
      set fcm_tokens = (
        select coalesce(jsonb_agg(x.token order by x.last_position), '[]'::jsonb)
        from (
          select token, max(position) as last_position
          from (
            select e.value as token, e.ordinality::bigint as position
            from jsonb_array_elements_text(
              case
                when jsonb_typeof(public.snichat_push.fcm_tokens) = 'array'
                then public.snichat_push.fcm_tokens
                else '[]'::jsonb
              end
            ) with ordinality as e(value, ordinality)
            union all
            select p_fcm_token, 9223372036854775807::bigint
          ) candidates
          group by token
          order by max(position) desc
          limit 10
        ) x
      ),
      updated_at = clock_timestamp();
    return true;
  elsif p_action = 'web.subscribe' then
    valid_subscription :=
      jsonb_typeof(p_web_subscription) = 'object'
      and coalesce(p_web_subscription->>'endpoint', '') like 'https://%'
      and length(coalesce(p_web_subscription->>'endpoint', '')) <= 4096;
    if not coalesce(valid_subscription, false) then
      return false;
    end if;

    insert into public.snichat_push(phone, web_subscription)
    values (p_phone, p_web_subscription)
    on conflict (phone) do update
      set web_subscription = excluded.web_subscription,
          updated_at = clock_timestamp();
    return true;
  end if;

  return false;
end;
$$;

revoke all on function public.snichat_push_register(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.snichat_push_register(text, text, text, jsonb) to service_role;

commit;
