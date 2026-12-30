-- Profile provisioning, realtime publication and private media storage.
create or replace function public.snichat_handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  chosen_nickname text;
begin
  chosen_nickname := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'nickname'), ''),
    'User'
  );
  insert into public.snichat_profiles(user_id, phone, nickname)
  values (new.id, coalesce(new.phone, ''), left(chosen_nickname, 32))
  on conflict (user_id) do update
    set phone = excluded.phone,
        nickname = excluded.nickname,
        updated_at = now();
  return new;
end;
$$;

drop trigger if exists snichat_auth_user_created on auth.users;
create trigger snichat_auth_user_created
after insert or update of phone, raw_user_meta_data on auth.users
for each row execute function public.snichat_handle_new_auth_user();

-- Keep message events available to authenticated clients through Supabase Realtime.
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'snichat_messages'
  ) then
    alter publication supabase_realtime add table public.snichat_messages;
  end if;
exception
  when undefined_object then
    raise notice 'supabase_realtime publication is not present; enable it after applying this migration';
end;
$$;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values (
  'snichat-media',
  'snichat-media',
  false,
  52428800,
  array[
    'image/jpeg', 'image/png', 'image/webp', 'image/gif',
    'video/mp4', 'video/webm', 'audio/ogg', 'audio/webm',
    'audio/mpeg', 'application/pdf',
    'application/zip', 'application/octet-stream'
  ]
)
on conflict (id) do update
set public = false,
    file_size_limit = 52428800,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "chat members can read media" on storage.objects;
create policy "chat members can read media"
on storage.objects for select to authenticated
using (
  bucket_id = 'snichat-media'
  and split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  and public.snichat_is_member(split_part(name, '/', 1)::uuid)
);

drop policy if exists "members can upload own media" on storage.objects;
create policy "members can upload own media"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'snichat-media'
  and split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  and split_part(name, '/', 2) = auth.uid()::text
  and public.snichat_is_member(split_part(name, '/', 1)::uuid)
);

drop policy if exists "users can delete own chat media" on storage.objects;
create policy "users can delete own chat media"
on storage.objects for delete to authenticated
using (
  bucket_id = 'snichat-media'
  and split_part(name, '/', 2) = auth.uid()::text
  and split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  and public.snichat_is_member(split_part(name, '/', 1)::uuid)
);
