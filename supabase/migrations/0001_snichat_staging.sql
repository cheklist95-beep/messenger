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
