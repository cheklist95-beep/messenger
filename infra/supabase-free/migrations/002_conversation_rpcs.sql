-- Atomic conversation creation and private phone lookup RPCs.
alter table public.snichat_conversations
  add column if not exists direct_key text;

create unique index if not exists snichat_direct_key_unique
  on public.snichat_conversations(direct_key)
  where kind = 'direct' and direct_key is not null;

create or replace function private.snichat_create_conversation_internal(
  member_ids uuid[],
  conversation_kind text,
  conversation_title text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  all_members uuid[];
  member_count integer;
  key_value text;
  conversation_id uuid;
  member_id uuid;
begin
  if actor is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if conversation_kind not in ('direct', 'group') then
    raise exception 'invalid_conversation_kind' using errcode = '22023';
  end if;
  if conversation_kind = 'group'
     and (conversation_title is null or char_length(trim(conversation_title)) not between 1 and 80) then
    raise exception 'invalid_group_title' using errcode = '22023';
  end if;

  select array_agg(distinct uid order by uid)
    into all_members
    from unnest(coalesce(member_ids, '{}'::uuid[]) || array[actor]) as t(uid);
  member_count := coalesce(array_length(all_members, 1), 0);

  if conversation_kind = 'direct' and member_count <> 2 then
    raise exception 'direct_chat_requires_two_members' using errcode = '22023';
  end if;
  if conversation_kind = 'group' and (member_count < 2 or member_count > 100) then
    raise exception 'group_size_out_of_range' using errcode = '22023';
  end if;

  if exists (
    select 1 from unnest(all_members) as t(uid)
    left join auth.users u on u.id = t.uid
    where u.id is null
  ) then
    raise exception 'unknown_member' using errcode = '22023';
  end if;

  if conversation_kind = 'direct' then
    key_value := array_to_string(all_members, ':');
    select c.id into conversation_id
      from public.snichat_conversations c
      where c.kind = 'direct' and c.direct_key = key_value;
    if conversation_id is not null then
      return conversation_id;
    end if;
  end if;

  insert into public.snichat_conversations(kind, title, created_by, direct_key)
  values (
    conversation_kind,
    case when conversation_kind = 'group' then trim(conversation_title) else null end,
    actor,
    key_value
  )
  returning id into conversation_id;

  foreach member_id in array all_members loop
    if member_id <> actor then
      insert into public.snichat_members(conversation_id, user_id, role)
      values (conversation_id, member_id, 'member')
      on conflict do nothing;
    end if;
  end loop;

  return conversation_id;
exception
  when unique_violation then
    if conversation_kind = 'direct' then
      select c.id into conversation_id
      from public.snichat_conversations c
      where c.kind = 'direct' and c.direct_key = key_value;
      if conversation_id is not null then return conversation_id; end if;
    end if;
    raise;
end;
$$;

create or replace function private.snichat_find_user_by_phone_internal(target_phone text)
returns table(user_id uuid, nickname text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if target_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'invalid_phone' using errcode = '22023';
  end if;
  return query
    select p.user_id, p.nickname
    from public.snichat_profiles p
    where p.phone = target_phone and p.user_id <> auth.uid()
    limit 1;
end;
$$;


create or replace function public.snichat_create_conversation(
  member_ids uuid[],
  conversation_kind text,
  conversation_title text default null
)
returns uuid
language sql
security definer
set search_path = ''
as $$
  select private.snichat_create_conversation_internal(member_ids, conversation_kind, conversation_title);
$$;

create or replace function public.snichat_find_user_by_phone(target_phone text)
returns table(user_id uuid, nickname text)
language sql
security definer
set search_path = ''
as $$
  select * from private.snichat_find_user_by_phone_internal(target_phone);
$$;

revoke all on function private.snichat_create_conversation_internal(uuid[], text, text) from public, anon;
revoke all on function private.snichat_create_conversation_internal(uuid[], text, text) from authenticated;
revoke all on function private.snichat_find_user_by_phone_internal(text) from public, anon;
revoke all on function private.snichat_find_user_by_phone_internal(text) from authenticated;
revoke all on function public.snichat_create_conversation(uuid[], text, text) from public, anon;
grant execute on function public.snichat_create_conversation(uuid[], text, text) to authenticated;
revoke all on function public.snichat_find_user_by_phone(text) from public, anon;
grant execute on function public.snichat_find_user_by_phone(text) to authenticated;
