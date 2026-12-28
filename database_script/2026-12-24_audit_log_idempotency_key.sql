-- 2026-12-24 — audit_log: a key that makes a retried entry harmless.
--
-- An annexe commits in its own database first, then writes its audit entry here. A
-- crash in between loses the entry, and a blind retry would write it twice. It can
-- now keep the entry until it lands, and insert it with a key:
--
--   INSERT INTO audit_log (..., idempotency_key) VALUES (..., :key)
--   ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
--
-- The WHERE is needed: the index is partial, and Postgres picks it only when the
-- predicate is repeated. NULL (every writer that gives no key, crm-backend
-- included) never conflicts.
--
-- No screen and no export shows the column.
--
-- The grants do not change. ON CONFLICT reads the column, so it needs SELECT on it
-- besides INSERT; every annexe role already has SELECT on all of crm_db
-- (postgres/provision/30-crm-grants.sql).
--
-- Apply it before the administrative-document images that give a key. crm-backend and
-- its export worker run the same with or without it: their entity leaves the column
-- out, so their INSERT never names it.
--
-- database_script/init.sql and tests/sql/init.sql carry the same objects.
-- Re-running the script changes nothing.
--
-- There is no migration runner. Apply it by hand:
--
--   psql <conn> -v ON_ERROR_STOP=1 -f database_script/2026-12-24_audit_log_idempotency_key.sql

BEGIN;

ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128);

CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_log_idempotency_key
    ON audit_log (idempotency_key) WHERE idempotency_key IS NOT NULL;

COMMIT;
