-- Snichat staging: create/update the private media bucket.
-- Safe to run more than once. Does not delete files or alter application tables.
-- The Edge Function uses the service-role key and signed URLs; clients never receive it.
begin;

insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
values (
  'chat-photos',
  'chat-photos',
  false,
  52428800,
  array[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'video/mp4',
    'video/webm',
    'video/quicktime',
    'video/3gpp',
    'video/x-m4v',
    'audio/webm',
    'audio/ogg',
    'audio/mp4',
    'audio/mpeg',
    'audio/wav',
    'audio/x-m4a'
  ]::text[]
)
on conflict (id) do update
set
  name = excluded.name,
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

commit;

-- Verify the bucket is private and has the expected upload ceiling.
select id, name, public, file_size_limit, allowed_mime_types
from storage.buckets
where id = 'chat-photos';
