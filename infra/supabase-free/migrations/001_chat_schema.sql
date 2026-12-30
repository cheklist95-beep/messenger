-- Snichat v2 serverless chat schema.
-- Supabase Auth user IDs are used as principals. Message content is client-side ciphertext.
create extension if not exists pgcrypto;
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create table if not exists public.snichat_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  phone text not null unique,
  nickname text not null check (char_length(nickname) between 2 and 32),
  avatar_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.snichat_conversations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('direct', 'group')),
  title text,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  check ((kind = 'direct' and title is null) or kind = 'group')
);

create table if not exists public.snichat_members (
  conversation_id uuid not null references public.snichat_conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'admin', 'member')),
  joined_at timestamptz not null default now(),
  last_read_at timestamptz,
  primary key (conversation_id, user_id)
);

create table if not exists public.snichat_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null,
  sender_id uuid not null references auth.users(id),
  ciphertext text not null check (char_length(ciphertext) between 1 and 200000),
  nonce text not null check (char_length(nonce) between 8 and 256),
  crypto_version integer not null default 1 check (crypto_version > 0),
  attachment_path text,
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  reply_to uuid,
  constraint snichat_messages_member_fk
    foreign key (conversation_id, sender_id)
    references public.snichat_members(conversation_id, user_id) on delete cascade,
  constraint snichat_messages_reply_fk
    foreign key (reply_to) references public.snichat_messages(id) on delete set null
);

create index if not exists snichat_members_user_idx on public.snichat_members(user_id, joined_at desc);
create index if not exists snichat_messages_timeline_idx on public.snichat_messages(conversation_id, created_at desc);
create index if not exists snichat_messages_sender_idx on public.snichat_messages(sender_id, created_at desc);

create or replace function private.snichat_is_member(target_conversation uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.snichat_members m
    where m.conversation_id = target_conversation and m.user_id = auth.uid()
  );
$$;


create or replace function private.snichat_is_admin(target_conversation uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $
  select exists (
    select 1 from public.snichat_members m
    where m.conversation_id = target_conversation
      and m.user_id = auth.uid()
      and m.role in ('owner', 'admin')
  );
$;

create or replace function private.snichat_add_creator_as_owner()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.snichat_members(conversation_id, user_id, role)
  values (new.id, new.created_by, 'owner');
  return new;
end;
$$;

drop trigger if exists snichat_conversation_owner on public.snichat_conversations;
create trigger snichat_conversation_owner
after insert on public.snichat_conversations
for each row execute function private.snichat_add_creator_as_owner();

alter table public.snichat_profiles enable row level security;
alter table public.snichat_conversations enable row level security;
alter table public.snichat_members enable row level security;
alter table public.snichat_messages enable row level security;

drop policy if exists "profile visible to self and shared chat members" on public.snichat_profiles;
create policy "profile visible to self and shared chat members"
on public.snichat_profiles for select to authenticated
using (
  user_id = auth.uid()
  or exists (
    select 1
    from public.snichat_members mine
    join public.snichat_members theirs on theirs.conversation_id = mine.conversation_id
    where mine.user_id = auth.uid() and theirs.user_id = snichat_profiles.user_id
  )
);

drop policy if exists "profile owner can update" on public.snichat_profiles;
create policy "profile owner can update"
on public.snichat_profiles for update to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "profile owner can insert" on public.snichat_profiles;
create policy "profile owner can insert"
on public.snichat_profiles for insert to authenticated
with check (user_id = auth.uid());

drop policy if exists "members can view conversations" on public.snichat_conversations;
create policy "members can view conversations"
on public.snichat_conversations for select to authenticated
using (private.snichat_is_member(id));

drop policy if exists "authenticated user can create conversation" on public.snichat_conversations;
create policy "authenticated user can create conversation"
on public.snichat_conversations for insert to authenticated
with check (created_by = auth.uid());

drop policy if exists "members can view membership" on public.snichat_members;
create policy "members can view membership"
on public.snichat_members for select to authenticated
using (private.snichat_is_member(conversation_id));

drop policy if exists "owner or admin can add members" on public.snichat_members;
create policy "owner or admin can add members"
on public.snichat_members for insert to authenticated
with check (private.snichat_is_admin(conversation_id));

drop policy if exists "owner or admin can remove members" on public.snichat_members;
create policy "owner or admin can remove members"
on public.snichat_members for delete to authenticated
using (
  user_id = auth.uid()
  or private.snichat_is_admin(conversation_id)
);

drop policy if exists "members can read encrypted messages" on public.snichat_messages;
create policy "members can read encrypted messages"
on public.snichat_messages for select to authenticated
using (private.snichat_is_member(conversation_id));

drop policy if exists "members can send encrypted messages" on public.snichat_messages;
create policy "members can send encrypted messages"
on public.snichat_messages for insert to authenticated
with check (
  sender_id = auth.uid()
  and private.snichat_is_member(conversation_id)
);

drop policy if exists "sender can edit own messages" on public.snichat_messages;
create policy "sender can edit own messages"
on public.snichat_messages for update to authenticated
using (sender_id = auth.uid() and deleted_at is null)
with check (sender_id = auth.uid());

drop policy if exists "sender can delete own messages" on public.snichat_messages;
create policy "sender can delete own messages"
on public.snichat_messages for delete to authenticated
using (sender_id = auth.uid());

grant select, insert, update on public.snichat_profiles to authenticated;
grant select, insert on public.snichat_conversations to authenticated;
grant select, insert, delete on public.snichat_members to authenticated;
grant select, insert, update, delete on public.snichat_messages to authenticated;

revoke all on function private.snichat_is_member(uuid) from public, anon;
revoke all on function private.snichat_is_admin(uuid) from public, anon;
revoke all on function private.snichat_add_creator_as_owner() from public, anon;
grant execute on function private.snichat_is_member(uuid) to authenticated;
grant execute on function private.snichat_is_admin(uuid) to authenticated;
