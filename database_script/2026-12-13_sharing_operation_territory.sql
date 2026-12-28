-- Migration: 2026-12-13 — a sharing operation's territory follows its type.
--
-- Until now an operation only listed the communes it covers, whatever its type.
-- The rule now depends on the type (enforced by the service, not here):
--
--   * within a building (type 1): one commune at most, plus the building's address;
--   * CER (type 2): one commune, or several with the legal ground that allows it
--     (AGW of 17 March 2023, art. 24: same high-voltage substation, installation
--     spanning several communes, wind turbine within 9 km of an adjacent commune);
--   * CEC (type 3): any number of communes.
--
-- Below the commune, CER and CEC operations can name the neighbourhoods they act in.
--
--   * sharing_operation.id_building_address: the building of a type 1 operation.
--     SET NULL: the address row is shared (AddressRepository deduplicates), and
--     losing it must not delete the operation.
--   * sharing_operation.proximity_basis: why a CER covers several communes
--     (1 high-voltage substation, 2 installation across communes, 3 wind turbine).
--   * sharing_operation_municipality.districts: neighbourhood names, free text.
--
-- No CHECK ties the type to the number of communes: a constraint over existing rows
-- would make every legacy operation that breaks the rule impossible to update at all.
--
-- All additive (nullable or defaulted). Idempotent: safe to re-run.
--
-- Production applies the ported twin instead:
-- optimce-migrator/migrations/optimce-crm/023_sharing_operation_territory.sql.
-- crm-backend maps the three columns: run this BEFORE the image that carries them.

BEGIN;

ALTER TABLE sharing_operation
    ADD COLUMN IF NOT EXISTS id_building_address INT NULL
    REFERENCES address (id) ON DELETE SET NULL;

ALTER TABLE sharing_operation
    ADD COLUMN IF NOT EXISTS proximity_basis SMALLINT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'ck_sharing_operation_proximity_basis'
    ) THEN
        ALTER TABLE sharing_operation
            ADD CONSTRAINT ck_sharing_operation_proximity_basis
            CHECK (proximity_basis IS NULL OR proximity_basis IN (1, 2, 3));
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_sharing_operation_building_address
    ON sharing_operation (id_building_address)
    WHERE id_building_address IS NOT NULL;

ALTER TABLE sharing_operation_municipality
    ADD COLUMN IF NOT EXISTS districts TEXT [] NOT NULL DEFAULT '{}';

COMMIT;
