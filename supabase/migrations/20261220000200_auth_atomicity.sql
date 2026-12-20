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
set search_path = public
as $$
declare
  allowed boolean;
  current_time timestamptz := clock_timestamp();
begin
  if p_phone !~ '^[0-9]{7,15}$' or p_limit < 1 or p_window_seconds < 1 then
    return false;
  end if;

  insert into public.snichat_auth_attempts(phone, window_started_at, attempts)
  values (p_phone, current_time, 1)
  on conflict (phone) do update
    set window_started_at = case
          when public.snichat_auth_attempts.window_started_at
               <= current_time - make_interval(secs => p_window_seconds)
          then current_time
          else public.snichat_auth_attempts.window_started_at
        end,
        attempts = case
          when public.snichat_auth_attempts.window_started_at
               <= current_time - make_interval(secs => p_window_seconds)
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
set search_path = public
as $$
declare
  changed integer;
begin
  if p_phone is null or p_token_hash is null or p_action is null
     or p_phone !~ '^[0-9]{7,15}
    return false;
  end if;

  if p_action = 'add' then
    update public.snichat_users u
       set credential =
         (u.credential - 'tokenHash' - 'tokenHashes')
         || jsonb_build_object(
              'tokenHashes',
              coalesce((
                select jsonb_agg(y.token_hash order by y.position desc)
                from (
                  select x.token_hash, x.position
                  from (
                    select distinct on (v.token_hash)
                           v.token_hash, v.position
                    from (
                      select e.value as token_hash, e.ordinality as position
                      from jsonb_array_elements_text(
                        case
                          when jsonb_typeof(u.credential->'tokenHashes') = 'array'
                          then u.credential->'tokenHashes'
                          else '[]'::jsonb
                        end
                      ) with ordinality as e(value, ordinality)
                      union all
                      select p_token_hash, 9223372036854775807::bigint
                    ) v
                    order by v.token_hash, v.position desc
                  ) x
                  order by x.position desc
                  limit 20
                ) y
              ), '[]'::jsonb)
            )
         || jsonb_build_object('lastLogin', floor(extract(epoch from clock_timestamp()) * 1000)::bigint),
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

     or p_token_hash !~ '^[0-9a-f]{64}
    return false;
  end if;

  if p_action = 'add' then
    update public.snichat_users u
       set credential =
         (u.credential - 'tokenHash' - 'tokenHashes')
         || jsonb_build_object(
              'tokenHashes',
              coalesce((
                select jsonb_agg(y.token_hash order by y.position desc)
                from (
                  select x.token_hash, x.position
                  from (
                    select distinct on (v.token_hash)
                           v.token_hash, v.position
                    from (
                      select e.value as token_hash, e.ordinality as position
                      from jsonb_array_elements_text(
                        case
                          when jsonb_typeof(u.credential->'tokenHashes') = 'array'
                          then u.credential->'tokenHashes'
                          else '[]'::jsonb
                        end
                      ) with ordinality as e(value, ordinality)
                      union all
                      select p_token_hash, 9223372036854775807::bigint
                    ) v
                    order by v.token_hash, v.position desc
                  ) x
                  order by x.position desc
                  limit 20
                ) y
              ), '[]'::jsonb)
            )
         || jsonb_build_object('lastLogin', floor(extract(epoch from clock_timestamp()) * 1000)::bigint),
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

     or p_action not in ('add', 'revoke') then
    return false;
  end if;

  if p_action = 'add' then
    update public.snichat_users u
       set credential =
         (u.credential - 'tokenHash' - 'tokenHashes')
         || jsonb_build_object(
              'tokenHashes',
              coalesce((
                select jsonb_agg(y.token_hash order by y.position desc)
                from (
                  select x.token_hash, x.position
                  from (
                    select distinct on (v.token_hash)
                           v.token_hash, v.position
                    from (
                      select e.value as token_hash, e.ordinality as position
                      from jsonb_array_elements_text(
                        case
                          when jsonb_typeof(u.credential->'tokenHashes') = 'array'
                          then u.credential->'tokenHashes'
                          else '[]'::jsonb
                        end
                      ) with ordinality as e(value, ordinality)
                      union all
                      select p_token_hash, 9223372036854775807::bigint
                    ) v
                    order by v.token_hash, v.position desc
                  ) x
                  order by x.position desc
                  limit 20
                ) y
              ), '[]'::jsonb)
            )
         || jsonb_build_object('lastLogin', floor(extract(epoch from clock_timestamp()) * 1000)::bigint),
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
