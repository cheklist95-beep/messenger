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
