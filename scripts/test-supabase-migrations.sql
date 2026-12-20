-- PostgreSQL integration checks for the Snichat staging migrations.
-- Run only against an ephemeral CI database.
\set ON_ERROR_STOP on

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;

CREATE PUBLICATION supabase_realtime;

\i supabase/migrations/0001_snichat_staging.sql
\i supabase/migrations/20261220000200_auth_atomicity.sql

DO $$
DECLARE
  i integer;
  allowed boolean;
  credential jsonb;
  token text;
BEGIN
  -- Phone uniqueness and validation.
  INSERT INTO public.snichat_users(phone, credential)
  VALUES ('491234567890', '{"salt":"00","passwordHash":"00","tokenHashes":[]}'::jsonb);
  BEGIN
    INSERT INTO public.snichat_users(phone, credential)
    VALUES ('491234567890', '{}'::jsonb);
    RAISE EXCEPTION 'duplicate phone was accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- Shared atomic rate limit: exactly 8 allowed attempts in a 15-minute window.
  DELETE FROM public.snichat_auth_attempts WHERE phone = '491234567890';
  FOR i IN 1..8 LOOP
    SELECT public.snichat_auth_rate_limit('491234567890', 8, 900) INTO allowed;
    IF NOT allowed THEN RAISE EXCEPTION 'rate limit rejected attempt %', i; END IF;
  END LOOP;
  SELECT public.snichat_auth_rate_limit('491234567890', 8, 900) INTO allowed;
  IF allowed THEN RAISE EXCEPTION 'rate limit allowed attempt 9'; END IF;

  -- Device sessions are independently added, capped at 20, and individually revoked.
  FOR i IN 1..22 LOOP
    token := lpad(to_hex(i), 64, '0');
    IF NOT public.snichat_auth_session('491234567890', token, 'add') THEN
      RAISE EXCEPTION 'session add failed at %', i;
    END IF;
  END LOOP;
  SELECT credential INTO credential FROM public.snichat_users WHERE phone = '491234567890';
  IF jsonb_array_length(credential->'tokenHashes') <> 20 THEN
    RAISE EXCEPTION 'session cap is not 20';
  END IF;
  IF credential->'tokenHashes' ? lpad(to_hex(1), 64, '0') THEN
    RAISE EXCEPTION 'oldest session was not evicted';
  END IF;
  IF NOT public.snichat_auth_session('491234567890', lpad(to_hex(22), 64, '0'), 'revoke') THEN
    RAISE EXCEPTION 'session revoke failed';
  END IF;
  SELECT credential INTO credential FROM public.snichat_users WHERE phone = '491234567890';
  IF credential->'tokenHashes' ? lpad(to_hex(22), 64, '0') THEN
    RAISE EXCEPTION 'revoked session still exists';
  END IF;

  -- Invalid RPC inputs must fail closed.
  IF public.snichat_auth_session('bad', repeat('a',64), 'add') THEN
    RAISE EXCEPTION 'invalid session input was accepted';
  END IF;
END $$;

-- Anonymous clients must not read application tables or execute auth RPCs.
DO $$
BEGIN
  BEGIN
    EXECUTE 'SET LOCAL ROLE anon';
    PERFORM 1 FROM public.snichat_users;
    RAISE EXCEPTION 'anon unexpectedly read snichat_users';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.snichat_auth_rate_limit('491234567890', 8, 900);
    -- This call runs as the migration owner in this block and should succeed.
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'auth rate-limit RPC failed: %', SQLERRM;
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'snichat_messages'
  ) THEN
    RAISE EXCEPTION 'snichat_messages is missing from supabase_realtime';
  END IF;
END $$;

ROLLBACK;
