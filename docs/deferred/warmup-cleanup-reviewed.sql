-- PREPARED ONLY. Outside prisma/migrations: no automatic deploy applies this.
-- Requires separately verified backups, deployed source and explicit apply review.
-- Set the exact review marker in the same session only after those checks.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
DO $$
DECLARE t text; n bigint;
BEGIN
  IF current_setting('ripple.warmup_cleanup_reviewed', true) IS DISTINCT FROM '8c6d4cc0e3e91a7ed6ffe99843597674ce901460' THEN
    RAISE EXCEPTION 'Deferred warmup cleanup requires the reviewed deployment marker';
  END IF;
  -- Lock before counting: a writer cannot insert after a successful empty check.
  FOREACH t IN ARRAY ARRAY['ConnectedAccount','ScheduledPost','VaWarmupTask','WarmupTask','WarmupEntitlement','VaTrendAlert'] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE', t);
    END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['VaWarmupTask','WarmupTask','WarmupEntitlement','VaTrendAlert'] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
      IF n <> 0 THEN RAISE EXCEPTION 'Deferred warmup table % is no longer empty', t; END IF;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='ConnectedAccount' AND column_name='autoWarmup') THEN
    EXECUTE 'SELECT count(*) FROM public."ConnectedAccount" WHERE "autoWarmup" IS TRUE' INTO n;
    IF n <> 0 THEN RAISE EXCEPTION 'Retired account warmup flag is active'; END IF;
  END IF;
  FOREACH t IN ARRAY ARRAY['recordWarmup','warmupScheduled'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='ScheduledPost' AND column_name=t) THEN
      EXECUTE format('SELECT count(*) FROM public."ScheduledPost" WHERE %I IS TRUE', t) INTO n;
      IF n <> 0 THEN RAISE EXCEPTION 'Retired post warmup flag % is active', t; END IF;
    END IF;
  END LOOP;
END $$;
-- Outbound FKs disappear with these tables. No CASCADE: unknown inbound
-- dependencies abort and roll back the WHOLE transaction instead of widening it.
DROP TABLE IF EXISTS public."VaWarmupTask";
DROP TABLE IF EXISTS public."WarmupTask";
DROP TABLE IF EXISTS public."WarmupEntitlement";
DROP TABLE IF EXISTS public."VaTrendAlert";
DROP TYPE IF EXISTS public."WarmupTaskStatus";
ALTER TABLE public."ConnectedAccount" DROP COLUMN IF EXISTS "autoWarmup";
ALTER TABLE public."ScheduledPost" DROP COLUMN IF EXISTS "recordWarmup";
ALTER TABLE public."ScheduledPost" DROP COLUMN IF EXISTS "warmupScheduled";
COMMIT;
