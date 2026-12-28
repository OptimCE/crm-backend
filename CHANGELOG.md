# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Whether an allocation key is standard for the community's regulator.** `GET /keys` and
  `GET /keys/:id` carry `conformity`: invalid, standard, non-standard or not evaluated,
  every reason (a code, its values, the iteration and the participant), and each
  iteration's type and share of the injection still available. It is computed on reading,
  never stored: no key was changed. `POST /keys/conformity` evaluates 1 to 50 keys without
  saving them, `GET /keys/conformity/rules` says what the regulator allows. The rules live
  in `modules/keys/conformity/`, one rule set per regulator: the CWaPE's
  (CD-23d27-CWaPE-0928) today, and a regulator without one is "not evaluated", never held
  to the CWaPE's. Its figures come from `key-rules.json`, read beside `regulators.json`;
  the API does not start when that file is missing or wrong.

- **A member can be recorded with its core only**: type, name, status and, for an
  individual, the first name. The IBAN, both addresses, the national register number,
  the email, the social rate (false by default), the VAT number and the manager can be
  completed later. A blank string means "not given" and is stored as NULL; a format is
  checked only when there is a value; an address and a manager are given whole or not at
  all. Same rules when an invited person encodes themself. Apply
  `2026-12-17_optional_member_fields.sql` before this version runs.
- **`missing_fields` on the members list and on a member's detail** names what a record
  still lacks, and `GET /members?incomplete=true|false` filters on it (any other value is a
  422). A company without a
  manager now counts as incomplete. The rule lives in `shared/member/completeness.ts`
  only, in its TypeScript and SQL forms: the dashboard's `members.incomplete` and the
  filter share the SQL, so the tile counts exactly the members the list shows.
- `PATCH /members/invite` without `user_email` invites the email on the record, and
  answers 50014, translated, when the record has none. `GET /members/:id/link` without
  `email` finds any account linked or invited to the member, the guardian of an individual
  aside.

- **A meter can be recorded with its core only**: EAN, entry date, tariff group, reading
  frequency, rate and client type. Its meter number, address and number of phases, and
  its record's grid operator and powers, can be completed later; a blank is stored as
  NULL, never `""` or 0, a format is checked only on a value, and an address is whole or
  absent. Apply `2026-12-17_optional_meter_fields.sql` (`DROP NOT NULL` on
  `meter.meter_number`, `id_address`, `phases_number`) before this version runs. The
  detail and the lists answer `null` for what is empty, the powers and the grid operator
  of a record included (they read as 0 and `""`).
- **`missing_fields` on the meters list and on a meter's detail** names what a meter
  lacks for the filings: its address, its number, and on any record that has not ended
  (the one in force and the ones to come) the grid operator and the holder, plus the
  injection status, power and production chain of a producer. `GET /meters?incomplete=true|false` filters on
  it (anything else is a 422), and the community dashboard counts them in
  `meters.incomplete`. The rule lives in `shared/meter/completeness.ts` only, in its
  TypeScript and SQL forms, so the tile counts exactly the meters the list shows.
- **`PATCH /meters/data/complete`** fills fields that are empty on a meter and on its
  records that have not ended, in place, with no new period and no membership event. A
  value the record in force holds otherwise is refused (60023, 409); a record to come that
  holds another one keeps it. The holder and the sharing operation stay dated changes
  (60024); 60025 when nothing is sent, 60026 for a record field on a meter whose records
  have all ended. A completed power is above 0 (65009), a legacy 0 phases counts as
  empty, and an address lacking its street, postcode or city is replaced whole. It locks
  the meter first, like every writer of its records, and is audited as a meter / meter
  data update.
- **One rule on every write of a record** (a new period, a same-day correction, the edit
  of a record to come): an absent optional field is inherited or unchanged, an explicit
  `null` or a blank empties it. Blank powers, descriptions, grid operators, production
  chains and injection statuses become `null` before validation (a power was stored as 0,
  a description as `""`), and a new period no longer inherits a value sent `null`. An
  emptied grid operator takes its provenance with it. A power cannot be negative (65010).
- `PUT /meters/`: a field left out is unchanged, an optional one sent `null` or blank is
  cleared, and only what differs from the stored meter is checked, so a meter saved with
  a blank street or 0 phases stays editable. An address equal to the stored one keeps
  its row (no new address, no geocoding). Only an explicit `null` clears the address:
  `{}`, an array, or a box or a pin alone is a 422.

- **A meter data record that has not started yet can be edited in place**, its start
  date included: `PATCH /meters/data/future` (`id_meter_data`, every other field
  optional; `null` clears one that may be empty). The new start, in the past or not, must
  be after the previous record's start and before the next one's; the previous record's
  end follows it, the record's own end is kept. Same guards as `PATCH /meters/data`:
  holder and operation of the community, status left to the procedure that drives it
  (409). Refusals are 60016 and 60018 to 60021, and name the date in the way.
  The writers of a meter's records now lock the meter before reading them, in EAN
  order for a list, so two managers at once cannot leave records that overlap.
  When the edit changes when, or which, operation the meter enters or leaves, the
  outbox takes back what was announced and announces it again (`membershipCorrection`),
  from the record before it to the end of the meter's timeline: every later step of an
  operation whose earlier step moved is taken back (latest first) and announced again
  (in date order), so the last event an operation receives is where the meter ends up.
  An operation whose steps did not change receives nothing. A deletion is corrected the
  same way. An entry or an exit already sent to the GRD or the regulator is corrected
  like any other: administrative-document then prepares a corrective draft for the
  manager to check and send.
- **A meter and its records can be dated in the past**, for a community that existed before
  OptimCE. `PATCH /meters/data/future` no longer asks for a day to come, and also corrects
  the start date of a record that has started: `id_meter_data` and `start_date` alone, any
  other field or a deletion is still refused (60016). It stays after the previous record's
  start, before the next one's, within its own end, and not after today (60027). A record
  before the meter's first one is still refused (60006): correct that one's date.
  Correcting the entry of a meter already active in an operation, which left no other for
  it, notifies nobody: one `operation.meter_added` with the new day, `correction_id`,
  `already_authorised` and `previous_effective_date`. Any other is corrected as above.
- **`already_authorised` on `POST /sharing_operations/meter`**: the grid operator already
  shares these meters since `date`. They are ACTIVE from that day instead of waiting for
  it, and `operation.meter_added` carries the flag, so administrative-document prepares no
  procedure. Refused for a day after today (70062), and while a procedure drives the
  meter's status there (409). **Ship administrative-document before or with this
  version**: an earlier annexe ignores the flag and prepares a draft.
- `id_meter_data` on the rows of the meters lists that show a record still to come.
- **`correction_id` on `operation.meter_added` and `operation.meter_removed`**: one UUID
  per correction of what was announced, the same on every event of it, i.e. the steps
  taken back and announced again by one edit of a record still to come
  (`PATCH /meters/data/future`) or by one deletion of such a record
  (`PATCH /meters/data/delete`, or `DELETE /sharing_operations/:id/meter` with
  `hard_delete`). An ordinary event has none: a new dated change, a meter added to or
  removed from an operation on a date, a meter deleted. administrative-document reads it
  to tell one change moved from two moves, and keeps a change the manager deferred
  deferred when its date moves. Typed as `MeterMembershipPayload`
  (`shared/outbox/core-events.ts`); the field is optional, so an existing consumer is
  unaffected. A record posted on the same date as the meter's last one is merged into
  it: if that changes the operation, the step it had announced is replaced by an
  ordinary removal and addition (`configuration`, no `correction_id`).
  Each of its events also carries `correction_last`, `true` on the last one for its
  operation, `false` on the others: until it is read, the events of a correction add up to
  a state the meter was never in, so a consumer that writes the state back waits for it.
  Ordinary events do not carry it.
  **Ship administrative-document before or with this version**: an earlier annexe
  mishandles a correction of a step already sent (it skips the re-announcement and keeps
  a lone removal), where the web app now promises a corrective draft.
- A pending episode of `regulatory_link_status` (2, 3) may carry dates, the days it asks
  for (from the entry's own day to the day before the meter's next move), when
  administrative-document tracks the meter elsewhere too; no schema change.
  `GET /regulatory/status?date=` picks it on those days, and no reader takes its
  `valid_from` for an authorisation.
- **Several stays of a meter in one procedure**: `regulatory_link_status.episode_no`
  (from 1; every existing row, and every key, is 1) joins the key of
  `uq_regulatory_link_episode`. Two stays of one procedure may not overlap, like those of
  two. The API and the data export do not show the number: a stay has its own id and days.
  **Stop administrative-document and its worker before `2026-12-24_regulatory_episode_no.sql`,
  start their new images after it**: an older annexe cannot write once the key has four
  columns. crm-backend goes before or after.
- **A meter's regulatory status reads as of today.** `GET /regulatory/status` without a
  `date` takes today (Belgian calendar); it returned the newest episode, so a meter in
  force showed the comeback filed for later. For the day asked, or today: the episode
  covering it, else a live one, else one that is over or refused, else a withdrawn one, the
  newest of its kind. A refused or withdrawn episode covers no day, whatever date it kept,
  so an entry cancelled in a draft no longer hides the one being notified. Correcting the
  start of an active entry reads the status on that record's own start. A meter's status may
  be set by hand only once no episode of it is live in the operation and the newest,
  withdrawn ones aside, is not refused: a withdrawn comeback no longer frees a meter still
  active, nor one whose refusal is still to act on.
- **An audit entry can be retried without being doubled**: `audit_log.idempotency_key`,
  unique when given. An annexe that commits in its own database first inserts it with
  `ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`. crm-backend
  gives none, no screen or export shows it, and this version runs with or without
  `2026-12-24_audit_log_idempotency_key.sql`: only the annexe that gives a key needs it.

- **ORES's two monthly files import into a sharing operation**, through the same
  `POST /sharing_operations/consumptions`, as CSV or as a workbook, recognised by
  their content (`shared/consumption-files/`). The consumption file (one row per
  quarter-hour, consuming EAN and iteration) fills `gross` (« Prélèvement brut »
  of the first iteration), `shared` (Σ « Prélèvement couvert par le partage »)
  and `net` (« Allo Consommation » of the last iteration). The production file
  fills `inj_gross`, `inj_shared` (« Production allouée autoconsommée par le
  partage ») and `inj_net`. Each file writes only its own side of the readings,
  so a prosumer listed in both keeps both, whatever the order of the uploads.
  ORES stamps the end of a quarter-hour; it is stored as its start, like RESA's.
  Decimals written with a comma or a point are both read. A Belgian Excel takes
  ORES's decimal point for a thousands separator and stores « 1.333333333333 » as
  1333333333333: such a value is restored when the file's own arithmetic admits
  exactly one reading, or, for a meter measurement, from the 3 decimals the
  file's other measurements show. Otherwise nothing is imported and the 400 names
  the line and the column (70043 to 70049). An ORES file none of whose EANs is in
  the operation is refused (70001). The upload cap goes from 5 to 50 MB.

- **`POST /sharing_operations/consumptions/normalize`** turns one to three
  consumption files (`files`, 50 MB in total) into one canonical CSV, which the key
  simulation and generation services read with a column mapping. It takes RESA's
  workbook, ORES's files, and any table with a header row and one column of kWh per
  series, with or without a first column of dates. Managers only, no sharing
  operation needed, every EAN kept, nothing written. The answer is `text/csv`, so
  that the gateway streams it.
  - The files must cover the same period (70055) and have no series in common
    (70056); no file or more than three is 70054, files without any series 70057.
  - The rows must be a quarter-hour apart (70058, saying how many minutes they
    are). Up to 5 % of the quarter-hours may be missing: they are written as 0 and
    counted in the comment line (`filled_cells`). Above that, 70059 says how many
    and from when.
  - At most 5 million values (70060), and about 2 million for a workbook (70061),
    which is judged by the size it inflates to before it is opened: reading one
    holds the event loop four times longer than the same CSV.
  - A file that cannot be read is refused with the codes of the import (70040 to
    70049) and texts of its own, with the line, the column and, when there are
    several, the file. A number that can be read two ways is one of them: « 1.234 »
    in a table that writes « 0,5 » elsewhere.
  - A RESA column that names no EAN is left out and counted
    (`columns_without_ean`).
- RESA's sheets are read by `shared/consumption-files/resa.ts`, which changes the
  import in three ways. A text cell with a decimal comma is read as it is written
  (« 0,5 » was read as 0). A text cell that is not a number is refused with its line
  and column (70048), where « 12 kWh » was read as 12 and « n/a » left out without a
  word. Timestamps that are Excel dates instead of ISO text get the 400 of an
  invalid date (70001) instead of a 500.

- **A sharing operation's territory follows its type** (`shared/territory.ts`, the
  only place the rule lives). A sharing within a building covers one commune at
  most and may record the building's address. A CER covers one commune, or
  several with the legal ground that allows it (AGW of 17 March 2023, art. 24):
  `proximity_basis` 1 same high-voltage substation, 2 installation across
  communes, 3 wind turbine within 9 km of an adjacent commune. A CEC covers any
  number. CER and CEC may name neighbourhoods per commune (`districts`).
  Creation, `PUT /sharing_operations/:id` and `PUT /:id/municipalities` take
  `proximity_basis`, `municipality_districts` and (not the last) `building_address`;
  a violation is a 400 (70051 to 70053). What no longer applies to the type is
  dropped, not refused. An existing operation that breaks the rule stays readable
  and can be renamed; the rule applies once its territory is touched. The
  building's address is on the detail only, never in the public lists.
  `2026-12-13_sharing_operation_territory.sql` (optimce-migrator CRM migration 23
  in production) adds the three columns and must be applied before this version
  runs.

- `GET /dso/resolve` and `GET /dso/operators`, which prefill a meter's GRD from
  its address through the internal `dso-lookup` service (never an annex, never
  exposed itself). Advisory: `/dso/resolve` always answers 200 —
  `status: "unavailable"` when the service is off, down or slow — with warning
  codes `REGION_OUTSIDE_COMMUNITY_REGULATOR` and `EAN_SIBELGA_OUTSIDE_BRUSSELS`;
  `/dso/operators` answers `[]` then. `POST /meters` never calls it. Configured
  by `DSO_LOOKUP_URL` (empty = off, the default) and `DSO_LOOKUP_TIMEOUT_MS`
  (1000 per call).
- `meter_data.grd_source` (`auto` | `manual`) and `meter_data.grd_data_version`
  (the data release of an `auto` value), on the meter DTOs in and out. They
  travel with `grd`: a write without `grd` keeps all three.
  `2026-10-13_meter_data_grd_provenance.sql` adds them (optimce-migrator CRM
  migration 14 in production) and must be applied before this version runs.
- Address suggestions carry `post_name` on address rows: the Flemish postal
  name, else the Walloon part of municipality (`embed=partOfMunicipalities`).

### Changed

- **`POST` and `PUT /keys` refuse what the regulator's rules call invalid, and nothing
  else**: a 422 (45009) whose new `details` holds the whole evaluation. A fixed key adding
  up to less than 100 % is now accepted, as non-standard. A negative share, an iteration
  mixing fixed shares and pro rata, and a fourth iteration with a repeated number, which
  got through, are refused. An existing key that is invalid stays readable, but must be
  corrected to be saved again. With no rules, a key must only be possible: shares from 0
  to 1, never more than the whole injection. The `/keys` routes take a body of 2 MB.
- A key's Excel export gives each iteration's share of the injection still available, as
  the screens do. What is stored has not changed: a part of the whole injection.

- **`PUT /members`: a field left out is unchanged, an optional one sent `null` (or blank)
  is cleared**, where a blank used to be ignored. An address or a manager sent `null` is
  detached; its row stays. The name, the status and an individual's first name cannot be
  cleared (422). The audit log and the member's notification list a cleared field among the
  changed ones, and no longer one that was sent empty and already was. An invitation or an
  account link keeps the email it was made with, as when an email is replaced.
- `PUT /members`: a partial address for a member that has none is refused with 50015,
  translated, and a blank part no longer overwrites one of a complete address. A company's
  manager is no longer mandatory in the body, and may be sent in part.
- A manager's NRN, name and surname made of spaces, or a malformed email, are refused, as
  are an address's street, city and postcode made of spaces. When editing a member, only
  what changes is checked: a record saved before stays editable.
- Data export contract **1.1**: `crm/sharing-operations.json` gains `districts`,
  `proximity_basis` and `building_address`, all optional (a compatible addition).

- `meter_data.grd` stores the operator's stable id (`ores`, `fluvius-imewo`,
  `elia`). A legacy display name ("ORES", "Fluvius Imewo") is rewritten to its
  id on input and by the 2026-10-13 script; any other value is kept as free
  text. `grd` longer than 64 characters is now a 422.

### Fixed

- A failed audit entry no longer undoes the change it describes. It was caught on the
  caller's transaction, which Postgres had aborted: the COMMIT was answered with a ROLLBACK,
  behind a 200. It now runs in a savepoint.
- An authorisation with no last day no longer makes a comeback active. When the annexe wrote
  a meter ACTIVE while its exit was still in a draft, every later waiting record of the
  meter in the operation became active, and billing and live data read it as such. The
  trigger now stops at the first day out (`2026-12-24_regulatory_episode_no.sql`).
- **Security: `GET /meters?located=false` listed the unlocated meters of every
  community**, their holder and address included, and so did the map with the same
  filter. The filter's OR had no parentheses, and TypeORM pastes such a condition as it is:
  it escaped the community scope. The DataSource now also sets `isolateWhereStatements`,
  so that no condition can do that again. The map's cache key includes `located`.
- "Delete permanently" in an operation's meters list deleted a meter's only record; it
  is refused like `PATCH /meters/data/delete` does (60022).
- A meter's page, the meters list and the map stayed stale for up to a minute after the
  meter was added to an operation, had its status changed there or was removed from it,
  or after the operation was deleted; after a completion, the dashboard's count too.
- An address saved with an empty box was stored with `""`, never found again and
  inserted anew on every write; a blank box is now NULL, and the lookup finds both.
- `GET /me/members/:id` answered 500 for a company: the query never loaded the manager
  its mapper reads.
- A manager's phone number was mandatory, though declared optional.
- `PATCH /meters/data/delete` deleted any record, the one in force and the past ones
  included; it now refuses what has already started (60016) and a meter's only
  record, which would leave it without any configuration (60022). The previous record it
  reopens is looked up in the caller's community only, and deleting a record that
  another one follows announces the operation changes of both.
- Error 60006 (a configuration that cannot be added before an existing one) says when
  the existing one starts and what to do.

- A consumption upload that is neither RESA's workbook nor an ORES file is
  refused (70043) instead of answering 200 for an import of nothing.
- A RESA reading written as text with a decimal comma (« 0,5 ») was imported as
  0 (`parseFloat`); it is now read as 0.5.

- Changing an operation's territory, visibility or type now refreshes the public
  communities map at once; it kept the old zone for up to five minutes.

- `database_script/init.sql` (and `2026-05-03_sharing_operation_municipality.sql`)
  created `municipality_postal_code` without the `created_at` column its entity
  declares, so a database built from them failed every municipality read that
  loads postal codes. Both now carry it; `tests/sql/init.sql` always did.
  `2026-10-11_municipality_postal_code_created_at.sql` adds it to an existing
  database (optimce-migrator CRM migration 13 in production).
