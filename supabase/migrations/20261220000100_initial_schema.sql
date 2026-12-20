-- Snichat Supabase schema v1
-- Apply only to a NEW/test Supabase project. Never run against production before backup.
create extension if not exists pgcrypto;

create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  phone text not null unique check (phone ~ '^[0-9]{7,15}$'),
  display_name text not null default '' check (char_length(display_name) <= 30),
  avatar_path text not null default '',
  about text not null default '' check (char_length(about) <= 160),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.chats (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('direct','group')),
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.chat_members (
  chat_id uuid not null references public.chats(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','admin','member')),
  joined_at timestamptz not null default now(),
  last_read_at timestamptz,
  hidden_at timestamptz,
  primary key (chat_id,user_id)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.chats(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  body text not null default '' check (char_length(body) <= 1000),
  media_type text check (media_type in ('photo','video','audio')),
  media_path text,
  reply_to uuid references public.messages(id) on delete set null,
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  constraint message_has_content check (body <> '' or media_path is not null)
);

create table if not exists public.message_receipts (
  message_id uuid not null references public.messages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  delivered_at timestamptz,
  read_at timestamptz,
  primary key (message_id,user_id)
);

create table if not exists public.user_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id,blocked_id),
  constraint no_self_block check (blocker_id <> blocked_id)
);

create table if not exists public.push_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  platform text not null check (platform in ('android','web','ios','other')),
  fcm_token text,
  web_push jsonb,
  updated_at timestamptz not null default now(),
  constraint push_device_has_token check (fcm_token is not null or web_push is not null)
);
create unique index if not exists push_devices_fcm_unique on public.push_devices(fcm_token) where fcm_token is not null;
create index if not exists chat_members_user_idx on public.chat_members(user_id,chat_id);
create index if not exists messages_chat_created_idx on public.messages(chat_id,created_at desc);
create index if not exists messages_sender_idx on public.messages(sender_id,created_at desc);
create index if not exists receipts_user_idx on public.message_receipts(user_id,read_at);
create index if not exists profiles_phone_idx on public.profiles(phone);

create or replace function public.is_chat_member(target_chat uuid)
returns boolean language sql stable security definer
set search_path = public
as $$ select exists(select 1 from public.chat_members cm where cm.chat_id=target_chat and cm.user_id=auth.uid()) $$;

create or replace function public.is_chat_creator(target_chat uuid)
returns boolean language sql stable security definer
set search_path = public
as $$ select exists(select 1 from public.chats c where c.id=target_chat and c.created_by=auth.uid()) $;

create or replace function public.is_chat_admin(target_chat uuid)
returns boolean language sql stable security definer
set search_path = public
as $$ select exists(select 1 from public.chat_members cm where cm.chat_id=target_chat and cm.user_id=auth.uid() and cm.role in ('owner','admin')) $;

create or replace function public.is_blocked_in_chat(target_chat uuid, sender uuid)
returns boolean language sql stable security definer
set search_path = public
as $$
 select exists(
   select 1 from public.chat_members mine
   join public.chat_members other on other.chat_id=mine.chat_id and other.user_id<>mine.user_id
   join public.user_blocks b on
     (b.blocker_id=mine.user_id and b.blocked_id=other.user_id)
     or (b.blocker_id=other.user_id and b.blocked_id=mine.user_id)
   where mine.chat_id=target_chat and mine.user_id=auth.uid()
     and other.user_id=sender
 )
$$;

alter table public.profiles enable row level security;
alter table public.chats enable row level security;
alter table public.chat_members enable row level security;
alter table public.messages enable row level security;
alter table public.message_receipts enable row level security;
alter table public.user_blocks enable row level security;
alter table public.push_devices enable row level security;

drop policy if exists profiles_read_authenticated on public.profiles;
create policy profiles_read_related on public.profiles for select to authenticated using (
  user_id=auth.uid() or exists(
    select 1 from public.chat_members mine
    join public.chat_members peer on peer.chat_id=mine.chat_id
    where mine.user_id=auth.uid() and peer.user_id=profiles.user_id
  )
);
drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles for update to authenticated using (user_id=auth.uid()) with check (user_id=auth.uid());
drop policy if exists profiles_insert_self on public.profiles;
create policy profiles_insert_self on public.profiles for insert to authenticated with check (user_id=auth.uid());

drop policy if exists chats_read_member on public.chats;
create policy chats_read_member on public.chats for select to authenticated using (public.is_chat_member(id));
drop policy if exists chats_create_authenticated on public.chats;
create policy chats_create_authenticated on public.chats for insert to authenticated with check (created_by=auth.uid());

drop policy if exists members_read_chat on public.chat_members;
create policy members_read_chat on public.chat_members for select to authenticated using (public.is_chat_member(chat_id));
drop policy if exists members_insert_self_or_owner on public.chat_members;
create policy members_insert_self_or_owner on public.chat_members for insert to authenticated
with check ((user_id=auth.uid() and role='owner' and public.is_chat_creator(chat_id)) or public.is_chat_admin(chat_id));
drop policy if exists members_update_owner on public.chat_members;
create policy members_update_owner on public.chat_members for update to authenticated
using (public.is_chat_admin(chat_id))
with check (public.is_chat_admin(chat_id));
drop policy if exists members_delete_self_or_owner on public.chat_members;
create policy members_delete_self_or_owner on public.chat_members for delete to authenticated
using (user_id=auth.uid() or public.is_chat_admin(chat_id));

drop policy if exists messages_read_member on public.messages;
create policy messages_read_member on public.messages for select to authenticated
using (public.is_chat_member(chat_id) and not public.is_blocked_in_chat(chat_id,sender_id));
drop policy if exists messages_insert_sender_member on public.messages;
create policy messages_insert_sender_member on public.messages for insert to authenticated
with check (sender_id=auth.uid() and public.is_chat_member(chat_id) and not public.is_blocked_in_chat(chat_id,sender_id));
drop policy if exists messages_update_own on public.messages;
create policy messages_update_own on public.messages for update to authenticated
using (sender_id=auth.uid() and media_path is null) with check (sender_id=auth.uid() and public.is_chat_member(chat_id) and media_path is null);
drop policy if exists messages_delete_own on public.messages;
create policy messages_delete_own on public.messages for delete to authenticated using (sender_id=auth.uid());

drop policy if exists receipts_read_participant on public.message_receipts;
create policy receipts_read_participant on public.message_receipts for select to authenticated
using (user_id=auth.uid() or exists(select 1 from public.messages m where m.id=message_id and public.is_chat_member(m.chat_id)));
drop policy if exists receipts_update_self on public.message_receipts;
create policy receipts_update_self on public.message_receipts for update to authenticated using (user_id=auth.uid()) with check (user_id=auth.uid() and exists(select 1 from public.messages m where m.id=message_id and public.is_chat_member(m.chat_id)));
drop policy if exists receipts_insert_self on public.message_receipts;
create policy receipts_insert_self on public.message_receipts for insert to authenticated with check (user_id=auth.uid() and exists(select 1 from public.messages m where m.id=message_id and public.is_chat_member(m.chat_id)));

drop policy if exists blocks_read_self on public.user_blocks;
create policy blocks_read_self on public.user_blocks for select to authenticated using (blocker_id=auth.uid());
drop policy if exists blocks_insert_self on public.user_blocks;
create policy blocks_insert_self on public.user_blocks for insert to authenticated with check (blocker_id=auth.uid());
drop policy if exists blocks_delete_self on public.user_blocks;
create policy blocks_delete_self on public.user_blocks for delete to authenticated using (blocker_id=auth.uid());

drop policy if exists devices_read_self on public.push_devices;
create policy devices_read_self on public.push_devices for select to authenticated using (user_id=auth.uid());
drop policy if exists devices_insert_self on public.push_devices;
create policy devices_insert_self on public.push_devices for insert to authenticated with check (user_id=auth.uid());
drop policy if exists devices_update_self on public.push_devices;
create policy devices_update_self on public.push_devices for update to authenticated using (user_id=auth.uid()) with check (user_id=auth.uid());
drop policy if exists devices_delete_self on public.push_devices;
create policy devices_delete_self on public.push_devices for delete to authenticated using (user_id=auth.uid());


-- Prevent a sender from moving a message to another chat or changing its author.
create or replace function public.guard_message_identity()
returns trigger language plpgsql
set search_path = public
as $$
begin
  if new.chat_id <> old.chat_id or new.sender_id <> old.sender_id or new.id <> old.id then
    raise exception 'message identity is immutable';
  end if;
  return new;
end;
$$;
drop trigger if exists messages_identity_immutable on public.messages;
create trigger messages_identity_immutable
before update on public.messages
for each row execute function public.guard_message_identity();

-- Realtime: publish messages and receipts only after RLS policies are verified.
do $$ begin
  alter publication supabase_realtime add table public.messages;
exception when duplicate_object then null;
when undefined_object then raise notice 'supabase_realtime publication not found; enable Realtime in Supabase first';
end $$;
