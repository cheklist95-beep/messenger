-- PostgreSQL integration checks for the Snichat staging migrations.
-- Run only against an ephemeral CI database.
\set ON_ERROR_STOP on
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;

CREATE PUBLICATION supabase_realtime;

\i supabase/migrations/0001_snichat_staging.sql
\i supabase/migrations/20261220000200_auth_atomicity.sql
\i supabase/migrations/20261220000300_atomic_push_registration.sql

DO $$
DECLARE
  i integer;
  allowed boolean;
  v_credential jsonb;
  token text;
BEGIN
  INSERT INTO public.snichat_users(phone, credential)
  VALUES ('491234567890', '{"salt":"00","passwordHash":"00","tokenHashes":[]}'::jsonb);
  BEGIN
    INSERT INTO public.snichat_users(phone, credential)
    VALUES ('491234567890', '{}'::jsonb);
    RAISE EXCEPTION 'duplicate phone was accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  DELETE FROM public.snichat_auth_attempts WHERE phone = '491234567890';
  FOR i IN 1..8 LOOP
    SELECT public.snichat_auth_rate_limit('491234567890', 8, 900) INTO allowed;
    IF NOT allowed THEN RAISE EXCEPTION 'rate limit rejected attempt %', i; END IF;
  END LOOP;
  SELECT public.snichat_auth_rate_limit('491234567890', 8, 900) INTO allowed;
  IF allowed THEN RAISE EXCEPTION 'rate limit allowed attempt 9'; END IF;

  FOR i IN 1..22 LOOP
    token := lpad(to_hex(i), 64, '0');
    IF NOT public.snichat_auth_session('491234567890', token, 'add') THEN
      RAISE EXCEPTION 'session add failed at %', i;
    END IF;
  END LOOP;
  SELECT u.credential INTO v_credential FROM public.snichat_users u WHERE u.phone = '491234567890';
  IF jsonb_array_length(v_credential->'tokenHashes') <> 20 THEN
    RAISE EXCEPTION 'session cap is not 20';
  END IF;
  IF v_credential->'tokenHashes' ? lpad(to_hex(1), 64, '0') THEN
    RAISE EXCEPTION 'oldest session was not evicted';
  END IF;
  IF NOT public.snichat_auth_session('491234567890', lpad(to_hex(22), 64, '0'), 'revoke') THEN
    RAISE EXCEPTION 'session revoke failed';
  END IF;
  SELECT u.credential INTO v_credential FROM public.snichat_users u WHERE u.phone = '491234567890';
  IF v_credential->'tokenHashes' ? lpad(to_hex(22), 64, '0') THEN
    RAISE EXCEPTION 'revoked session still exists';
  END IF;

  IF public.snichat_auth_session('bad', repeat('a',64), 'add') THEN
    RAISE EXCEPTION 'invalid session input was accepted';
  END IF;

  FOR i IN 1..12 LOOP
    IF NOT public.snichat_push_register(
      '491234567890', 'fcm.register', 'fcm-token-' || lpad(i::text, 24, '0'), NULL
    ) THEN
      RAISE EXCEPTION 'FCM token registration failed at %', i;
    END IF;
  END LOOP;
  IF (SELECT jsonb_array_length(fcm_tokens) FROM public.snichat_push WHERE phone='491234567890') <> 10 THEN
    RAISE EXCEPTION 'FCM token cap is not 10';
  END IF;
  IF (SELECT fcm_tokens ? ('fcm-token-' || lpad(1::text, 24, '0')) FROM public.snichat_push WHERE phone='491234567890') THEN
    RAISE EXCEPTION 'oldest FCM token was not evicted';
  END IF;
  IF NOT public.snichat_push_register(
    '491234567890', 'web.subscribe', NULL,
    '{"endpoint":"https://push.example.test/subscription","keys":{"p256dh":"test","auth":"test"}}'::jsonb
  ) THEN
    RAISE EXCEPTION 'web subscription registration failed';
  END IF;
  IF NOT public.snichat_push_register(
    '491234567890', 'fcm.register', 'fcm-token-final-000000000000000000', NULL
  ) THEN
    RAISE EXCEPTION 'FCM registration after web subscription failed';
  END IF;
  IF (SELECT web_subscription->>'endpoint' FROM public.snichat_push WHERE phone='491234567890')
      <> 'https://push.example.test/subscription' THEN
    RAISE EXCEPTION 'FCM registration overwrote web subscription';
  END IF;
  IF public.snichat_push_register('491234567890', 'web.subscribe', NULL, '{"endpoint":"http://bad"}'::jsonb) THEN
    RAISE EXCEPTION 'insecure web subscription was accepted';
  END IF;
END $$;

SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM 1 FROM public.snichat_users;
    RAISE EXCEPTION 'anon unexpectedly read snichat_users';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.snichat_auth_rate_limit('491234567890', 8, 900);
    RAISE EXCEPTION 'anon unexpectedly executed auth rate-limit RPC';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.snichat_push_register('491234567890', 'fcm.register', repeat('x', 30), NULL);
    RAISE EXCEPTION 'anon unexpectedly executed push registration RPC';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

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
