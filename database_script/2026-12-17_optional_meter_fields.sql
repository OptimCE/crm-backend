-- Migration: 2026-12-17 — a meter can be recorded with its core only.
--
-- A manager could not record a meter before holding its physical meter number, its
-- number of phases and its address. Only the core stays mandatory: EAN, entry date,
-- tariff group, reading frequency, rate and client type. A missing field is now a
-- warning on the meter (crm-backend, src/shared/meter/completeness.ts), never a
-- refusal.
--
--   * meter.meter_number
--   * meter.id_address
--   * meter.phases_number
--
-- meter_data.grd and the production fields were already nullable.
--
-- A field nobody filled in is NULL, never '' or 0. No unique constraint, CHECK,
-- index condition, view or trigger covers these columns: idx_meters_address is a
-- plain index (NULLs are indexed and never collide), and the regulatory alignment
-- trigger (2026-11-01) only copies meter_data rows. Existing rows are left alone:
-- the completeness rule reads a blank meter number as missing too.
--
-- Idempotent: DROP NOT NULL on a nullable column does nothing.
--
-- Run this BEFORE the crm-backend image that carries it: that version writes NULL
-- where the previous one refused the request. The previous version runs on the new
-- schema, but answers 500 on a meters list that holds a meter without address.
--
-- Production applies the ported twin instead (optimce-migrator, optimce-crm).

BEGIN;

ALTER TABLE meter ALTER COLUMN meter_number DROP NOT NULL;
ALTER TABLE meter ALTER COLUMN id_address DROP NOT NULL;
ALTER TABLE meter ALTER COLUMN phases_number DROP NOT NULL;

COMMIT;
