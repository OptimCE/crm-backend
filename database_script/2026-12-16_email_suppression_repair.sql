-- Migration: 2026-12-16 — repair email_suppression.
--
-- Data only, no schema change. Undoes two defects of notification-dispatch, fixed
-- in the release that ships with this file:
--
--   1. Wrong reason. Two of Brevo's unsubscribe codes (unsubscribedViaMA,
--      unsubscribedViaEmail) were unknown to the worker and stored as
--      1 HARD_BOUNCE. The address stays blocked either way, but the reason is
--      shown in the user's data export. They become 3 UNSUBSCRIBED.
--
--   2. Valid addresses blocked. Any `invalid_parameter` answer to a send blocked
--      the recipient, including when the sender or the replyTo was at fault. The
--      row keeps Brevo's message and not its code, so the wrong rows cannot be
--      told from the right ones: all the rows written at send time by the Brevo
--      transport are removed. An address Brevo really blocks comes back by itself,
--      because the worker's first pass after a start reads Brevo's whole list.
--
-- Run it BEFORE the fixed notification-dispatch image starts, or restart that
-- worker afterwards: later passes only read the last day.
--
-- Not touched: rows from the blocked-contact list with another reason, rows of
-- the SMTP transport, rows added by hand. Messages already dropped
-- (outbound_message.status = 4) are not sent again.
--
-- Idempotent: safe to re-run.
--
-- Apply on existing databases with:
--   psql -d <db> -f database_script/2026-12-16_email_suppression_repair.sql
--
-- Production applies the ported twin instead:
-- optimce-migrator/migrations/optimce-crm/024_email_suppression_repair.sql.

BEGIN;

-- `detail` is "brevo blockedContacts: {'code': 'unsubscribedViaMA', ...}".
UPDATE email_suppression
SET reason = 3
WHERE
    reason = 1
    AND detail LIKE 'brevo blockedContacts: %'
    AND detail LIKE '%''code'': ''unsubscribedVia%';

-- `detail` is "[permanent] brevo 400: <message>".
DELETE FROM email_suppression
WHERE
    reason = 1
    AND detail LIKE '[permanent] brevo %';

COMMIT;
