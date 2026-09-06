-- ⛔ DELIBERATELY A NO-OP, for the same reason as
-- `20260808170000_delete_in_app_warmup_product` — read that file's header.
--
-- This one dropped the same four tables and the same enum with `IF EXISTS`
-- throughout. Holding back only the 2026-08-08 migration achieved nothing,
-- because this one arrived later and re-did the teardown on the very next
-- push. Both are neutered together; both are restored together, after launch.
--
-- SQL preserved in `docs/deferred/drop-warmup-tables.sql`.
SELECT 1;
