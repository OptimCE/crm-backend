DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public;

CREATE OR REPLACE FUNCTION update_changetimestamp_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS community (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(255) NOT NULL UNIQUE,
    website_url VARCHAR(255) NULL,
    logo_url VARCHAR(255) NULL,
    description TEXT NULL,
    -- Energy-market regulator the community is notified to (region -> regulator is 1:1).
    -- Coded value from the shared registry; see reference/regulators.json.
    regulator VARCHAR(32) NOT NULL DEFAULT 'BE-WAL-CWAPE'
        CHECK (regulator IN ('BE-WAL-CWAPE', 'BE-BRU-BRUGEL', 'BE-VLA-VREG')),
    -- Legal & bank identity (all optional). The legal/registered address reuses
    -- headquarters_address. account_holder_name is only set when it differs from legal_name.
    vat_number VARCHAR(32) NULL,
    legal_name VARCHAR(255) NULL,
    iban VARCHAR(34) NULL,
    account_holder_name VARCHAR(255) NULL,
    -- The representative towards the GRD and the CWaPE, and the dates of the
    -- statutes and internal rules in force (espace administratif, phase 4).
    representative_first_name VARCHAR(255) NULL,
    representative_last_name VARCHAR(255) NULL,
    representative_email VARCHAR(255) NULL,
    statutes_date DATE NULL,
    internal_rules_date DATE NULL,
    -- Public contact shown in the communities directory (both optional, set by an
    -- ADMIN). Unlike representative_email, these are meant to be published.
    contact_email VARCHAR(255) NULL,
    contact_phone VARCHAR(32) NULL,
    headquarters_address_id INTEGER NULL,
    auth_community_id VARCHAR(255) UNIQUE, -- External Auth provider link
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp
);
CREATE TRIGGER update_community_modtime
BEFORE UPDATE ON community
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS address (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    street VARCHAR(255) NOT NULL,
    -- A Belgian house number is not a number: the federal BeSt Address register
    -- returns 12A, 2B, 12-14, 1/3. See
    -- database_script/2026-08-30_address_number_country_best.sql.
    number VARCHAR(32) NOT NULL,
    postcode VARCHAR(255) NOT NULL,
    supplement VARCHAR(255),
    city VARCHAR(255) NOT NULL,
    country CHAR(2) NOT NULL DEFAULT 'BE',
    -- The register's stable id for this address, written when a user PICKS it
    -- from the register rather than typing it.
    best_address_id VARCHAR(64),
    -- Geolocation. See database_script/2026-08-20_address_geolocation.sql for
    -- the enum meanings: geo_precision 1 MANUAL / 2 ROOFTOP / 3 STREET /
    -- 4 MUNICIPALITY, geocode_status 0 NEVER / 1 OK / 2 NOT_FOUND / 3 ERROR.
    latitude NUMERIC(9, 6),
    longitude NUMERIC(9, 6),
    geo_precision SMALLINT,
    geo_source VARCHAR(32),
    geocoded_at TIMESTAMP,
    geocode_status SMALLINT NOT NULL DEFAULT 0,
    id_community INT REFERENCES community (id) ON DELETE SET NULL,
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp,
    -- An INT NOT NULL column could not be blank; a VARCHAR one can.
    CONSTRAINT chk_address_number_not_blank CHECK (btrim(number) <> ''),
    CONSTRAINT chk_address_country CHECK (country ~ '^[A-Z]{2}$'),
    -- A half-set coordinate plots on the equator; keep the pair atomic.
    CONSTRAINT chk_address_geo_pair CHECK (
        (latitude IS NULL) = (longitude IS NULL)
    ),
    CONSTRAINT chk_address_geo_range CHECK (
        latitude IS NULL
        OR (
            latitude BETWEEN -90 AND 90
            AND longitude BETWEEN -180 AND 180
        )
    )
);

-- The geocoding backfill only ever scans for status 0; once drained the index
-- is empty and free.
CREATE INDEX idx_address_geocode_queue
ON address (geocode_status) WHERE geocode_status = 0;

-- Partial, for the same reason: empty until addresses are matched.
CREATE INDEX idx_address_best_id
ON address (best_address_id) WHERE best_address_id IS NOT NULL;

-- addAddress dedups on these three on every write and had no index for it.
CREATE INDEX idx_address_dedup
ON address (postcode, street, number);

ALTER TABLE community ADD CONSTRAINT fk_community_headquarters_address FOREIGN KEY (
    headquarters_address_id
) REFERENCES address (id);

CREATE TRIGGER update_address_modtime
BEFORE UPDATE ON address
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS allocation_key
(
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    description TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
    updated_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
    id_community INT NOT NULL REFERENCES community (id) ON DELETE CASCADE
);
CREATE INDEX idx_key_community ON allocation_key (id_community);

CREATE TRIGGER update_key_modtime
BEFORE UPDATE ON allocation_key
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS iteration
(
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    number INT NOT NULL,
    energy_allocated_percentage FLOAT NOT NULL,
    id_key INT NOT NULL REFERENCES allocation_key (id) ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
    updated_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
    id_community INT NOT NULL REFERENCES community (id) ON DELETE CASCADE
);
CREATE INDEX idx_iteration_key ON iteration (id_key);
CREATE INDEX idx_iteration_community ON iteration (id_community);

CREATE TRIGGER update_iteration_modtime
BEFORE UPDATE ON iteration
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();


CREATE TABLE IF NOT EXISTS consumer (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    energy_allocated_percentage FLOAT NOT NULL,
    id_iteration INT NOT NULL REFERENCES iteration (id) ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
    updated_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
    id_community INT NOT NULL REFERENCES community (id) ON DELETE CASCADE
);
CREATE INDEX idx_consumer_iteration ON consumer (id_iteration);
CREATE INDEX idx_consumer_community ON consumer (id_community);

CREATE TRIGGER update_consumer_modtime
BEFORE UPDATE ON consumer
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS member (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY UNIQUE,
    name VARCHAR(255) NOT NULL,
    -- The name, the type and the status are the only fields a member must have.
    -- Anything else may be NULL until somebody fills it in (never a blank string);
    -- crm-backend's shared/member/completeness.ts says what is still missing.
    id_home_address INT NULL,
    FOREIGN KEY (id_home_address) REFERENCES address (id) ON DELETE CASCADE,
    id_billing_address INT NULL,
    FOREIGN KEY (id_billing_address) REFERENCES address (id) ON DELETE CASCADE,
    iban VARCHAR(255) NULL,
    -- 1: Active; 2: Inactive; 3: Pending
    status INT NOT NULL CHECK (status IN (1, 2, 3)),
    -- 1: Individuals; 2: Company
    member_type INT NOT NULL CHECK (member_type IN (1, 2)),
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp,
    id_community INT NOT NULL REFERENCES community (id) ON DELETE CASCADE
);
CREATE INDEX idx_member_home_addr ON member (id_home_address);
CREATE INDEX idx_member_billing_addr ON member (id_billing_address);
CREATE INDEX idx_member_community ON member (id_community);

CREATE TRIGGER update_members_modtime
BEFORE UPDATE ON member
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS manager (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY UNIQUE,
    nrn VARCHAR(255) NOT NULL,
    name VARCHAR(255) NOT NULL,
    surname VARCHAR(255) NOT NULL,
    email VARCHAR(255) NOT NULL,
    phone_number VARCHAR(255),
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp,
    id_community INT NOT NULL REFERENCES community (id) ON DELETE CASCADE
);
CREATE INDEX idx_manager_community ON manager (id_community);

CREATE TRIGGER update_managers_modtime
BEFORE UPDATE ON manager
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS individual (
    -- Same ID as MEMBER
    id INT PRIMARY KEY REFERENCES member (id) ON DELETE CASCADE,
    first_name VARCHAR(255) NOT NULL,
    nrn VARCHAR(255) NULL,
    email VARCHAR(255) NULL,
    phone_number VARCHAR(255),
    social_rate BOOLEAN NOT NULL DEFAULT FALSE,
    id_manager INT NULL REFERENCES manager (id)
);

CREATE INDEX idx_individual_manager ON individual (id_manager);

CREATE TABLE IF NOT EXISTS company (
    -- Same ID as MEMBER
    id INT PRIMARY KEY REFERENCES member (id) ON DELETE CASCADE,
    vat_number VARCHAR(255) NULL,
    id_manager INT NULL REFERENCES manager (id)
);
CREATE INDEX idx_companies_manager ON company (id_manager);


CREATE TABLE IF NOT EXISTS document (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id_member INT NOT NULL REFERENCES member (id) ON DELETE CASCADE,
    file_name VARCHAR(255) NOT NULL,
    file_url VARCHAR(255) NOT NULL,
    file_size INT NOT NULL,
    file_type VARCHAR(255) NOT NULL,
    upload_date DATE NOT NULL,
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp,
    id_community INT NOT NULL REFERENCES community (id) ON DELETE CASCADE
);
CREATE INDEX document_member ON document (id_member);
CREATE INDEX idx_document_community ON document (id_community);

CREATE TRIGGER update_document_modtime
BEFORE UPDATE ON document
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS meter (
    ean VARCHAR PRIMARY KEY,
    -- Optional since 2026-12-17 (database_script/2026-12-17_optional_meter_fields.sql):
    -- NULL until somebody fills it in, like id_address and phases_number.
    meter_number VARCHAR(255),
    id_address INT REFERENCES address (id),
    -- 1: Low tension ; 2: High tension
    tarif_group INT NOT NULL CHECK (tarif_group IN (1, 2)),
    phases_number INT,
    -- 1 : Monthly, 2 : Yearly
    reading_frequency INT NOT NULL CHECK (reading_frequency IN (1, 2)),
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp,
    id_community INT NOT NULL REFERENCES community (id) ON DELETE CASCADE,
    -- A Belgian EAN is exactly 18 digits. See
    -- database_script/2026-09-22_meter_ean_18_digits.sql.
    CONSTRAINT chk_meter_ean_18_digits CHECK (ean ~ '^[0-9]{18}$')
);
CREATE INDEX idx_meter_community ON meter (id_community);

CREATE INDEX idx_meters_address ON meter (id_address);
CREATE TRIGGER update_meters_modtime
BEFORE UPDATE ON meter
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

-- Belgian municipalities reference data (source: opendata.brussels.be,
-- "codes-ins-nis-postaux-belgique"). The dataset is loaded separately;
-- this DDL only creates the structure.
CREATE TABLE IF NOT EXISTS municipality (
    nis_code   INT PRIMARY KEY,
    fr_name    VARCHAR(255) NOT NULL,
    nl_name    VARCHAR(255),
    de_name    VARCHAR(255),
    region_fr  VARCHAR(64),
    region_nl  VARCHAR(64),
    geo_point  JSONB,
    geo_shape  JSONB,
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp
);
CREATE INDEX idx_municipality_fr_name ON municipality (fr_name);
CREATE INDEX idx_municipality_nl_name ON municipality (nl_name);

CREATE TRIGGER update_municipality_modtime
BEFORE UPDATE ON municipality
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS municipality_postal_code (
    postal_code VARCHAR(10) NOT NULL,
    nis_code    INT NOT NULL REFERENCES municipality (nis_code) ON DELETE CASCADE,
    created_at TIMESTAMP DEFAULT current_timestamp,
    PRIMARY KEY (postal_code, nis_code)
);
CREATE INDEX idx_municipality_postal_code_nis ON municipality_postal_code (
    nis_code
);

CREATE TABLE IF NOT EXISTS sharing_operation (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    type INT NOT NULL CHECK (type IN (1, 2, 3)), -- 1: Local 2: CER 3: CEC
    is_public BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp,
    id_community INT NOT NULL REFERENCES community (id) ON DELETE CASCADE,
    -- The building of a type 1 operation (within a building). Address rows are
    -- shared, so losing one only clears the link.
    id_building_address INT NULL REFERENCES address (id) ON DELETE SET NULL,
    -- Why a CER (type 2) covers several communes (AGW of 17 March 2023, art. 24):
    -- 1 same high-voltage substation, 2 installation across communes,
    -- 3 wind turbine within 9 km of an adjacent commune.
    proximity_basis SMALLINT NULL CONSTRAINT ck_sharing_operation_proximity_basis CHECK (
        proximity_basis IS NULL OR proximity_basis IN (1, 2, 3)
    )
);
CREATE INDEX idx_sharing_operation_community ON sharing_operation (
    id_community
);
CREATE INDEX idx_sharing_operation_building_address ON sharing_operation (
    id_building_address
) WHERE id_building_address IS NOT NULL;

CREATE TRIGGER update_sharing_operation_modtime
BEFORE UPDATE ON sharing_operation
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

-- Many-to-many join: sharing operations <-> municipalities they cover.
CREATE TABLE IF NOT EXISTS sharing_operation_municipality (
    id_sharing_operation INT NOT NULL REFERENCES sharing_operation (
        id
    ) ON DELETE CASCADE,
    nis_code             INT NOT NULL REFERENCES municipality (
        nis_code
    ) ON DELETE RESTRICT,
    -- Neighbourhoods the operation acts in within this commune (CER, CEC), free text.
    districts            TEXT [] NOT NULL DEFAULT '{}',
    created_at           TIMESTAMP DEFAULT current_timestamp,
    PRIMARY KEY (id_sharing_operation, nis_code)
);
CREATE INDEX idx_sharing_op_muni_nis ON sharing_operation_municipality (
    nis_code
);

CREATE TABLE IF NOT EXISTS sharing_operation_key (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id_sharing_operation INT NOT NULL REFERENCES sharing_operation (
        id
    ) ON DELETE CASCADE,
    id_key INT NOT NULL REFERENCES allocation_key (id) ON DELETE CASCADE,
    start_date DATE NOT NULL,
    end_date DATE,
    -- 1: Approved; 2: Pending; 3: Rejected
    status INT NOT NULL CHECK (status IN (1, 2, 3)),
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp,
    id_community INT NOT NULL REFERENCES community (id) ON DELETE CASCADE
);
CREATE INDEX idx_sharing_operation_key_sharing_op ON sharing_operation_key (
    id_sharing_operation
);
CREATE INDEX idx_sharing_operation_key_key ON sharing_operation_key (id_key);
CREATE INDEX idx_sharing_operation_key_community ON sharing_operation_key (
    id_community
);
CREATE TRIGGER update_sharing_operation_key_modtime
BEFORE UPDATE ON sharing_operation_key
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS meter_data (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    description TEXT,
    ean VARCHAR(255) NOT NULL REFERENCES meter (ean) ON DELETE CASCADE,
    status INT NOT NULL CHECK (status IN (1, 2, 3, 4)), -- 1: Active; 2: Inactive; 3: Waiting confirmation from GRD, 4: Waiting confirmation from manager
    sampling_power FLOAT,
    amperage FLOAT,
    -- 1: Simple ; 2: Bi-horaire; 3: Exclusif nuit
    rate INT NOT NULL CHECK (rate IN (1, 2, 3)),
    -- 1: Résidentiel; 2: Professionnel; 3: Industriel
    client_type INT NOT NULL CHECK (client_type IN (1, 2, 3)),
    -- TODO: Is that the right way ?
    id_member INT REFERENCES member (id) ON DELETE SET NULL,
    start_date DATE NOT NULL,
    end_date DATE,
    injection_status INT CHECK (injection_status IN (1, 2, 3, 4)), -- 1: Autoproducteur propriétaire; 2: Autorpoducteur droit de jouissance; 3: Injection pure propriétaire; 4: Injection pure droit de jouissance
    production_chain INT CHECK (production_chain IN (1, 2, 3, 4, 5, 6, 7)), -- 1: Photovoltaique; 2: éolien; 3: hydroélectrique; 4: biomasse solide ; 5 : biogaz; 6: cogénération fossile; 7: autre
    total_generating_capacity FLOAT,
    -- The DSO's stable id from the belgian-dso-map release ('ores', 'fluvius-imewo', 'elia'). Free text: no CHECK.
    grd VARCHAR(255),
    -- Who chose grd: 'auto' (prefilled from the address by dso-lookup) or 'manual'. NULL = origin unknown.
    grd_source VARCHAR(16),
    -- The belgian-dso-map release an 'auto' grd came from ('2026.10.0'; '-draft' suffix in dev).
    grd_data_version VARCHAR(32),
    -- TODO: Is that the right way ?
    id_sharing_operation INT REFERENCES sharing_operation (
        id
    ) ON DELETE SET NULL,
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp,
    id_community INT NOT NULL REFERENCES community (id) ON DELETE CASCADE
);
CREATE INDEX idx_meter_data_meter ON meter_data (ean);
CREATE INDEX idx_meter_data_sharing_operation ON meter_data (
    id_sharing_operation
);
CREATE INDEX idx_meter_data_member ON meter_data (id_member);
CREATE INDEX idx_meter_data_community ON meter_data (id_community);

CREATE TRIGGER update_meter_data_modtime
BEFORE UPDATE ON meter_data
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS meter_consumption (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ean VARCHAR(255) NOT NULL REFERENCES meter (ean) ON DELETE CASCADE,
    id_sharing_operation INTEGER REFERENCES sharing_operation (id),
    timestamp TIMESTAMPTZ NOT NULL,
    gross FLOAT,
    net FLOAT,
    shared FLOAT,
    inj_gross FLOAT,
    inj_shared FLOAT,
    inj_net FLOAT,
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp,
    id_community INT NOT NULL REFERENCES community (id) ON DELETE CASCADE
);
CREATE INDEX idx_meter_consumption_meter ON meter_consumption (ean);
CREATE INDEX idx_meter_consumption_sharing_operation ON meter_consumption (
    id_sharing_operation
);
CREATE INDEX idx_meter_consumption_community ON meter_consumption (
    id_community
);

CREATE TRIGGER update_meter_consumption_modtime
BEFORE UPDATE ON meter_consumption
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS sharing_op_consumption (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id_sharing_operation INTEGER NOT NULL REFERENCES sharing_operation (
        id
    ) ON DELETE CASCADE,
    timestamp TIMESTAMPTZ NOT NULL,
    gross FLOAT,
    net FLOAT,
    shared FLOAT,
    inj_gross FLOAT,
    inj_shared FLOAT,
    inj_net FLOAT,
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp,
    id_community INT NOT NULL REFERENCES community (id) ON DELETE CASCADE
);
CREATE INDEX idx_sharing_op_consumption_sharing_op ON sharing_op_consumption (
    id_sharing_operation
);
CREATE INDEX idx_sharing_op_consumption_community ON sharing_op_consumption (
    id_community
);

CREATE TRIGGER update_sharing_op_consumption_modtime
BEFORE UPDATE ON sharing_op_consumption
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS app_user (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    first_name TEXT NULL,
    last_name TEXT NULL,
    nrn TEXT NULL,
    phone_number TEXT NULL,
    iban TEXT NULL,
    -- Preferred language, persisted from the profile. Email has no other source
    -- of truth: the frontend picks a language client-side per session.
    locale VARCHAR(8) NULL,
    id_home_address INT,
    FOREIGN KEY (id_home_address) REFERENCES address (id),
    id_billing_address INT,
    FOREIGN KEY (id_billing_address) REFERENCES address (id),
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp,
    auth_user_id VARCHAR(255) UNIQUE -- External Auth provider link
);
CREATE INDEX idx_home_addr_user ON app_user (id_home_address);
CREATE INDEX idx_billing_addr_user ON app_user (id_billing_address);
CREATE TRIGGER update_user_modtime
BEFORE UPDATE ON app_user
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS community_user (
    id_community INTEGER REFERENCES community (id) ON DELETE CASCADE,
    id_user INTEGER REFERENCES app_user (id) ON DELETE CASCADE,
    -- (String matches IAM role name)
    role VARCHAR(50) CHECK (role IN ('ADMIN', 'MANAGER', 'MEMBER')),

    PRIMARY KEY (id_community, id_user)
);
CREATE INDEX idx_community_user_community ON community_user (id_community);
CREATE INDEX idx_community_user_user ON community_user (id_user);


CREATE TABLE IF NOT EXISTS user_member_link (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- references User.id
    id_user INT NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    id_member INT NOT NULL REFERENCES member (id) ON DELETE CASCADE,
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp
);
CREATE INDEX idx_user_member_link_user ON user_member_link (id_user);
CREATE INDEX idx_user_member_link_member ON user_member_link (id_member);
CREATE TRIGGER update_user_member_link_modtime
BEFORE UPDATE ON user_member_link
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS user_member_invitation (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    member_id INT REFERENCES member (id) ON DELETE CASCADE,
    member_name TEXT,
    user_email TEXT,       -- The invitee's email
    id_user INT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    to_be_encoded BOOLEAN NOT NULL DEFAULT FALSE, -- True if invitation, false if member added and invitation automatically created
    id_community INT REFERENCES community (id) ON DELETE CASCADE NOT NULL,
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp
);
CREATE INDEX idx_user_member_invitation_community ON user_member_invitation (
    id_community
);
CREATE INDEX idx_user_member_invitation_user ON user_member_invitation (
    id_user
);
CREATE INDEX idx_user_member_invitation_member ON user_member_invitation (
    member_id
);
CREATE TRIGGER update_user_member_invitation_modtime
BEFORE UPDATE ON user_member_invitation
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

CREATE TABLE IF NOT EXISTS gestionnaire_invitation (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_email TEXT NOT NULL,
    id_user INT REFERENCES app_user (id),
    id_community INT NOT NULL REFERENCES community (id) ON DELETE CASCADE,
    created_at TIMESTAMP DEFAULT current_timestamp,
    updated_at TIMESTAMP DEFAULT current_timestamp
);

CREATE INDEX idx_gestionnaire_invitation_user ON gestionnaire_invitation (
    id_user
);
CREATE INDEX idx_gestionnaire_invitation_community ON gestionnaire_invitation (
    id_community
);
CREATE TRIGGER update_gestionnaire_invitation_modtime
BEFORE UPDATE ON gestionnaire_invitation
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

-- Tracks per-feature subscription state for each community. Rows are written
-- by external annex services through their own /subscribe and /unsubscribe
-- endpoints; the CRM backend reads this table to expose which annex modules
-- a community has active.
CREATE TABLE IF NOT EXISTS community_subscription (
    id           INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id_community INTEGER     NOT NULL,
    feature      VARCHAR(64) NOT NULL,
    is_active    BOOLEAN     NOT NULL DEFAULT FALSE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_community_subscription_community_feature
        UNIQUE (id_community, feature)
);
CREATE INDEX idx_community_subscription_community ON community_subscription (
    id_community
);

CREATE TRIGGER update_community_subscription_modtime
BEFORE UPDATE ON community_subscription
FOR EACH ROW
EXECUTE FUNCTION update_changetimestamp_column();

-- Append-only audit trail. Rows are inserted via the AuditLogService helper
-- and are never updated or deleted by application code. `user_id` is NOT a
-- foreign key on purpose: `user_email` is denormalized at write time so the
-- log survives user deletion / anonymization. `id_community` is nullable so
-- background jobs running outside a request context can still emit entries.
-- `idempotency_key` is given by a writer that may retry (an annexe, once its own
-- database is committed): the same key lands once. NULL never conflicts. See
-- database_script/2026-12-24_audit_log_idempotency_key.sql.
CREATE TABLE IF NOT EXISTS audit_log (
    id              BIGSERIAL PRIMARY KEY,
    id_community    INT REFERENCES community (id) ON DELETE CASCADE,
    timestamp       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    action          VARCHAR(128) NOT NULL,
    source          VARCHAR(32)  NOT NULL,
    entity_type     VARCHAR(64)  NOT NULL,
    entity_id       VARCHAR(64),
    user_id         INT,
    user_email      VARCHAR(256),
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    idempotency_key VARCHAR(128)
);
CREATE INDEX IF NOT EXISTS idx_audit_log_community_timestamp
    ON audit_log (id_community, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_community_entity
    ON audit_log (id_community, entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_community_action
    ON audit_log (id_community, action);
CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_log_idempotency_key
    ON audit_log (idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Durable per-user notifications. `id_user` is the recipient and mandatory scope
-- (cascade-deleted with the user). `id_community` is nullable: a user can receive
-- notifications outside any community context; when present it scopes the row to a
-- community. `data` is a JSONB payload for type-specific context. Indexes are
-- recipient-centric: list ordering / cursor, a partial unread-count index, and
-- community scoping. Real-time delivery (SSE) is not part of this layer.
CREATE TABLE IF NOT EXISTS notification (
    id            BIGSERIAL PRIMARY KEY,
    id_community  INT REFERENCES community (id) ON DELETE CASCADE,
    id_user       INT NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    type          VARCHAR(128) NOT NULL,
    data          JSONB NOT NULL DEFAULT '{}'::jsonb,
    read_at       TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notification_user_id
    ON notification (id_user, id DESC);
CREATE INDEX IF NOT EXISTS idx_notification_user_unread
    ON notification (id_user) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_notification_community
    ON notification (id_community);

-- ---- Notification delivery layer -------------------------------------------
-- Mirrors database_script/2026-08-03_notification_delivery.sql; see that file
-- for the full rationale (nullable id_notification for account-less invitees,
-- literal recipient, persisted category, the CLAIMED status, and the fact that
-- `data` is the idempotency key for all time).

-- Channel-agnostic outbound queue. One row per (message, channel, recipient).
CREATE TABLE IF NOT EXISTS outbound_message (
    id              BIGSERIAL PRIMARY KEY,
    id_notification BIGINT NULL REFERENCES notification (id) ON DELETE SET NULL,
    id_community    INT NULL REFERENCES community (id) ON DELETE CASCADE,
    -- Channel: 1 INAPP, 2 EMAIL
    channel         SMALLINT NOT NULL CHECK (channel IN (1, 2)),
    recipient       VARCHAR(320) NOT NULL,
    recipient_name  VARCHAR(255) NULL,
    -- '' means "unknown"; the dispatcher applies its own default locale.
    locale          VARCHAR(8) NOT NULL DEFAULT '',
    type            VARCHAR(128) NOT NULL,
    -- NotificationCategory: 1 TRANSACTIONAL, 2 INFORMATIONAL
    category        SMALLINT NOT NULL CHECK (category IN (1, 2)),
    data            JSONB NOT NULL DEFAULT '{}'::jsonb,
    dedupe_key      VARCHAR(200) NOT NULL,
    -- 1 PENDING, 2 SENT, 3 FAILED, 4 SUPPRESSED, 5 CLAIMED
    status          SMALLINT NOT NULL DEFAULT 1 CHECK (status IN (1, 2, 3, 4, 5)),
    attempts        SMALLINT NOT NULL DEFAULT 0,
    last_error      TEXT NULL,
    scheduled_for   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    claimed_at      TIMESTAMPTZ NULL,
    sent_at         TIMESTAMPTZ NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_outbound_message_dedupe
    ON outbound_message (dedupe_key);
CREATE INDEX IF NOT EXISTS ix_outbound_message_due
    ON outbound_message (scheduled_for) WHERE status = 1;
CREATE INDEX IF NOT EXISTS ix_outbound_message_stale
    ON outbound_message (claimed_at) WHERE status = 5;

-- Addresses that must never be emailed again. Stored lower-cased.
CREATE TABLE IF NOT EXISTS email_suppression (
    email      VARCHAR(320) PRIMARY KEY,
    -- 1 HARD_BOUNCE, 2 COMPLAINT, 3 UNSUBSCRIBED, 4 MANUAL
    reason     SMALLINT NOT NULL CHECK (reason IN (1, 2, 3, 4)),
    detail     TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Per-recipient channel policy. Consulted only for INFORMATIONAL notifications;
-- TRANSACTIONAL overrides preference entirely and is not opt-out-able.
CREATE TABLE IF NOT EXISTS notification_preference (
    id_user     INT NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    -- '' = default for every type; else the first dot-segment of the type key.
    type_prefix VARCHAR(128) NOT NULL,
    -- Channel: 1 INAPP, 2 EMAIL
    channel     SMALLINT NOT NULL CHECK (channel IN (1, 2)),
    -- 1 IMMEDIATE, 3 OFF (2 DAILY_DIGEST reserved, no runner yet)
    mode        SMALLINT NOT NULL CHECK (mode IN (1, 3)),

    PRIMARY KEY (id_user, type_prefix, channel)
);

-- Which in-app onboarding tours a user was offered (one row per user and tour).
-- No row = never offered; any row = already offered. tour_key is validated by
-- the API (ONBOARDING_TOUR_KEYS), not here, so a new tour needs no migration.
-- See database_script/2026-10-25_user_onboarding.sql.
CREATE TABLE IF NOT EXISTS user_onboarding (
    id_user      INT NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    tour_key     VARCHAR(64) NOT NULL,
    outcome      VARCHAR(16) NOT NULL
                 CHECK (outcome IN ('dismissed', 'started', 'completed', 'abandoned', 'backfilled')),
    tour_version VARCHAR(128),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (id_user, tour_key)
);

-- Transactional outbox of the core's domain events (shared/outbox/core-events.ts).
-- A row is written IN THE SAME TRANSACTION as the CRM change it describes;
-- crm-outbox-relay publishes it on core.evt.<event_type> with event_id as
-- Nats-Msg-Id (JetStream drops a republished duplicate), then stamps
-- published_at. No FK on id_community: the event outlives what it describes.
-- See database_script/2026-10-29_outbox_event.sql.
CREATE TABLE IF NOT EXISTS outbox_event (
    id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id       UUID NOT NULL UNIQUE,
    id_community   INT NOT NULL,
    aggregate_type VARCHAR(32) NOT NULL,
    aggregate_id   VARCHAR(64) NOT NULL,
    event_type     VARCHAR(64) NOT NULL,
    payload        JSONB NOT NULL DEFAULT '{}'::jsonb,
    occurred_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at   TIMESTAMPTZ,
    attempts       SMALLINT NOT NULL DEFAULT 0,
    last_error     TEXT
);
-- The relay's claim query. Partial so the index stays the size of the backlog.
CREATE INDEX IF NOT EXISTS ix_outbox_event_unpublished ON outbox_event (id) WHERE published_at IS NULL;

-- The regulatory status of an operation's meters and keys: what the GRD and the
-- regulator have authorised, as opposed to meter_data / sharing_operation_key,
-- which say what the CRM wants. One row = one episode of a subject (a meter's
-- EAN, or a key id) in an operation, opened by one dossier of the
-- administrative annexe. A dossier that takes a meter in, out and in again opens
-- one episode per stay, numbered from 1 by `episode_no` (a key is always 1), set
-- when the episode is opened and never moved. No row = not tracked (module
-- inactive).
--
-- WRITTEN BY THE ANNEXE ONLY, through the four effect columns
-- (regulatory_status, valid_from, valid_to, regulatory_ref): its DB role has
-- INSERT on the table and UPDATE on those columns, nothing else
-- (postgres/provision/30-crm-grants.sql). crm-backend only reads it, and no
-- trigger or code of the core emits an outbox event for it: no loop
-- core -> annexe -> core.
--
--   subject_type       1 meter (subject_ref = EAN), 2 key (subject_ref = key id)
--   regulatory_status  1 to_notify, 2 pending_grd, 3 pending_regulator,
--                      4 authorized, 5 active, 6 leaving, 7 ended, 8 refused,
--                      9 withdrawn (filed, then cancelled or excluded before
--                      it was authorised: tracked, but nothing to show)
--
-- ex_regulatory_link_one_operation is the invariant "an EAN is pending,
-- authorised or active in a single operation on a given date", enforced for
-- every writer. NULL bounds are open (daterange). Deleting an operation drops
-- its episodes, so its meters are free to join another one; the dossier
-- history stays in the annexe.
-- A pending episode (2, 3) has no bounds, except when the meter has another
-- tracked episode (2 to 5): it then carries the days it asks for, from the
-- entry's own day to the day before the meter's next move, so that the two
-- do not overlap. Its valid_from is a requested day, not an authorisation.
-- See database_script/2026-10-29_regulatory_link_status.sql,
-- 2026-10-30_regulatory_status_withdrawn.sql and
-- 2026-12-24_regulatory_episode_no.sql.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE IF NOT EXISTS regulatory_link_status (
    id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id_community         INT NOT NULL REFERENCES community (id) ON DELETE CASCADE,
    id_sharing_operation INT NOT NULL REFERENCES sharing_operation (id) ON DELETE CASCADE,
    subject_type         SMALLINT NOT NULL CHECK (subject_type IN (1, 2)),
    subject_ref          VARCHAR(64) NOT NULL,
    id_dossier_origin    BIGINT NOT NULL,
    episode_no           SMALLINT NOT NULL DEFAULT 1,
    regulatory_status    SMALLINT NOT NULL,
    valid_from           DATE,
    valid_to             DATE,
    regulatory_ref       VARCHAR(64),
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT ck_regulatory_link_status_code CHECK (regulatory_status BETWEEN 1 AND 9),
    CONSTRAINT ck_regulatory_link_episode_no CHECK (episode_no >= 1),
    CONSTRAINT uq_regulatory_link_episode UNIQUE (id_dossier_origin, subject_type, subject_ref, episode_no),
    CONSTRAINT ck_regulatory_link_validity CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_from <= valid_to),
    CONSTRAINT ex_regulatory_link_one_operation EXCLUDE USING gist (
        subject_ref WITH =,
        daterange(valid_from, valid_to, '[]') WITH &&
    ) WHERE (subject_type = 1 AND regulatory_status IN (2, 3, 4, 5))
);
CREATE INDEX IF NOT EXISTS ix_regulatory_link_operation ON regulatory_link_status (id_community, id_sharing_operation);
DROP TRIGGER IF EXISTS update_regulatory_link_status_modtime ON regulatory_link_status;
CREATE TRIGGER update_regulatory_link_status_modtime BEFORE UPDATE ON regulatory_link_status FOR EACH ROW EXECUTE PROCEDURE update_changetimestamp_column();

-- One status for a meter in an operation: an episode written ACTIVE turns the
-- meter's waiting rows of that operation ACTIVE from valid_from, for the STAY
-- the episode is about only: the rows that follow one another without a day out
-- of the operation, from the first that reaches valid_from. An episode with no
-- valid_to (its exit is still in a draft) says nothing of a later comeback. See
-- database_script/2026-11-01_regulatory_meter_alignment.sql, and
-- 2026-12-24_regulatory_episode_no.sql for the stay.
CREATE OR REPLACE FUNCTION meter_data_split(p_id INT, p_at DATE) RETURNS INT
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_columns TEXT;
    v_new_id  INT;
BEGIN
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum)
      INTO v_columns
      FROM pg_attribute
     WHERE attrelid = 'meter_data'::regclass
       AND attnum > 0
       AND NOT attisdropped
       AND attidentity = ''
       AND attgenerated = ''
       AND attname NOT IN ('id', 'start_date', 'created_at', 'updated_at');
    EXECUTE format(
        'INSERT INTO meter_data (start_date, %1$s) SELECT $2, %1$s FROM meter_data WHERE id = $1 RETURNING id',
        v_columns
    ) INTO v_new_id USING p_id, p_at;
    UPDATE meter_data SET end_date = p_at - 1 WHERE id = p_id;
    RETURN v_new_id;
END;
$$;
REVOKE ALL ON FUNCTION meter_data_split(INT, DATE) FROM PUBLIC;

CREATE OR REPLACE FUNCTION align_meter_data_with_regulatory() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    r        RECORD;
    v_target INT;
    v_next   DATE;  -- the day the next row of the same stay starts on
BEGIN
    FOR r IN
        SELECT id, start_date, end_date, status
          FROM meter_data
         WHERE id_community = NEW.id_community
           AND id_sharing_operation = NEW.id_sharing_operation
           AND ean = NEW.subject_ref
           AND (end_date IS NULL OR end_date >= NEW.valid_from)
           AND (NEW.valid_to IS NULL OR start_date <= NEW.valid_to)
         ORDER BY start_date
         FOR UPDATE
    LOOP
        EXIT WHEN r.start_date <> v_next;  -- out in between: another stay (never on the first row, v_next is NULL)
        v_next := r.end_date + 1;
        CONTINUE WHEN r.status NOT IN (3, 4);
        v_target := r.id;
        IF r.start_date < NEW.valid_from THEN
            v_target := meter_data_split(r.id, NEW.valid_from);
        END IF;
        IF NEW.valid_to IS NOT NULL AND (r.end_date IS NULL OR r.end_date > NEW.valid_to) THEN
            PERFORM meter_data_split(v_target, NEW.valid_to + 1);
        END IF;
        UPDATE meter_data SET status = 1 WHERE id = v_target;
    END LOOP;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS align_meter_data_on_activation ON regulatory_link_status;
CREATE TRIGGER align_meter_data_on_activation
    AFTER INSERT OR UPDATE OF regulatory_status, valid_from, valid_to ON regulatory_link_status
    FOR EACH ROW
    WHEN (NEW.subject_type = 1 AND NEW.regulatory_status = 5 AND NEW.valid_from IS NOT NULL)
    EXECUTE FUNCTION align_meter_data_with_regulatory();

-- Data export (RGPD art. 15 and 20), 2026-11-15: export_job and its parts.
-- See database_script/2026-11-15_data_export.sql for what each column means.
CREATE TABLE IF NOT EXISTS export_job (
    id                UUID PRIMARY KEY,
    scope_type        VARCHAR(16) NOT NULL CHECK (scope_type IN ('user', 'community')),
    scope_id          VARCHAR(255) NOT NULL,
    id_community      INT NULL REFERENCES community (id) ON DELETE CASCADE,
    requester_user_id VARCHAR(255) NOT NULL,
    id_requester      INT NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    status            VARCHAR(16) NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'collecting', 'assembling', 'ready', 'failed', 'expired')),
    schema_version    VARCHAR(16) NOT NULL,
    locale            VARCHAR(8) NOT NULL CHECK (locale IN ('fr', 'en', 'nl', 'de')),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at        TIMESTAMPTZ NULL,
    completed_at      TIMESTAMPTZ NULL,
    expires_at        TIMESTAMPTZ NULL,
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    object_key        TEXT NULL,
    size_bytes        BIGINT NULL,
    sha256            CHAR(64) NULL,
    assembly_attempts SMALLINT NOT NULL DEFAULT 0,
    error_code        VARCHAR(64) NULL,
    error_detail      TEXT NULL,
    CONSTRAINT ck_export_job_scope CHECK ((scope_type = 'community') = (id_community IS NOT NULL)),
    CONSTRAINT ck_export_job_ready CHECK (status <> 'ready' OR (object_key IS NOT NULL AND expires_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_export_job_active
    ON export_job (requester_user_id, scope_type, scope_id)
    WHERE status IN ('pending', 'collecting', 'assembling');
CREATE INDEX IF NOT EXISTS ix_export_job_scope_created
    ON export_job (scope_type, scope_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_export_job_requester
    ON export_job (id_requester, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_export_job_community
    ON export_job (id_community, created_at DESC) WHERE id_community IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_export_job_open
    ON export_job (created_at) WHERE status IN ('pending', 'collecting', 'assembling');
CREATE INDEX IF NOT EXISTS ix_export_job_expiry
    ON export_job (expires_at) WHERE status = 'ready';

CREATE TABLE IF NOT EXISTS export_part (
    id            UUID PRIMARY KEY,
    export_job_id UUID NOT NULL REFERENCES export_job (id) ON DELETE CASCADE,
    service       VARCHAR(64) NOT NULL CHECK (service ~ '^[a-z][a-z0-9-]{1,62}$'),
    status        VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
    attempts      SMALLINT NOT NULL DEFAULT 0,
    requested_at  TIMESTAMPTZ NULL,
    result        JSONB NULL,
    last_error    TEXT NULL,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_export_part_service UNIQUE (export_job_id, service)
);
