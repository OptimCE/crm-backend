import type { Meter, MeterData } from "../../modules/meters/domain/meter.models.js";

/**
 * A field of a meter that must be filled in for the meter to be usable by the regulator filings.
 *
 * None of them is required to create a meter: only the core is (EAN, entry date, tariff group,
 * reading frequency, rate and client type). A missing one is a warning on the meter, never a
 * refusal. These are the string values a client renders, so they are part of the API contract:
 * each one needs a label key in all four locale files.
 *
 * Why these, read from what the annexes print (administrative-document, `domain/prefill.py` and
 * `engine/filing.py`): the sharing form (annexe 6) shows each withdrawal point's address, meter
 * number and grid operator, and for an installation its producer status, its power (`puissance_kva`)
 * and its production chain (« filière »); the grid operator also decides which operator a procedure
 * is filed with. A meter without holder is left off the participants list and is not billed.
 * `phases_number` is read by nothing, so it is not asked for.
 *
 *  - `address`, `meter_number`: on the meter;
 *  - `grd`, `holder`: on each record that has not ended ({@link openRecords}): the one in force and
 *    the ones to come, since a record still to come is what the filings of its operation read;
 *  - `injection_status`, `total_generating_capacity`, `production_chain`: on those records too, and
 *    only on a producing one (one that has any of the three): a consumer has none of them.
 */
export type MeterMissingField = "address" | "meter_number" | "grd" | "holder" | "injection_status" | "total_generating_capacity" | "production_chain";

/** The record fields of {@link MeterMissingField} that a meter's records carry. */
type RecordFields = Pick<MeterData, "grd" | "member" | "injection_status" | "total_generating_capacity" | "production_chain">;

/**
 * The records a meter is judged on, and the ones `PATCH /meters/data/complete` fills: those that have
 * not ended on `today` (the one in force and the ones to come), by start date. A meter whose records
 * have all ended has none: only its own fields are judged.
 *
 * @param today - `YYYY-MM-DD`, from `appTodayISO()`. Dates are compared as text, which is calendar
 *   order for that format.
 */
export function openRecords<T extends Pick<MeterData, "id" | "start_date" | "end_date">>(
  records: readonly T[] | null | undefined,
  today: string,
): T[] {
  const open = (records ?? []).filter((record) => record.end_date === null || record.end_date === undefined || record.end_date >= today);
  return open.sort((a, b) => (a.start_date === b.start_date ? a.id - b.id : a.start_date < b.start_date ? -1 : 1));
}

/**
 * The first of {@link openRecords}: the record in force today, or, for a meter none of whose records
 * has started yet, the one that starts first. A field it holds is the meter's current value, which a
 * completion may not change.
 */
export function referenceRecord<T extends Pick<MeterData, "id" | "start_date" | "end_date">>(
  records: readonly T[] | null | undefined,
  today: string,
): T | null {
  return openRecords(records, today)[0] ?? null;
}

/**
 * Which fields of `meter` are missing: NULL, or an empty/whitespace string.
 *
 * **{@link meterIncompleteSql} below is the same rule in SQL**, used where meters are counted or
 * filtered without being loaded. The two must agree, or the dashboard counts meters the list does
 * not show. `meter-completeness.functional.test.ts` pins the agreement.
 *
 * Reads only what the caller loaded: the meter's address, and its open records with their holder
 * (`member`). A query that did not load them would report them missing.
 *
 * @param records - The meter's {@link openRecords}; a field is missing when any of them lacks it.
 */
export function meterMissingFields(meter: Pick<Meter, "meter_number" | "address">, records: readonly RecordFields[]): MeterMissingField[] {
  const lacks = new Set<MeterMissingField>();
  for (const record of records) {
    for (const field of recordMissingFields(record)) lacks.add(field);
  }
  const missing: MeterMissingField[] = [];
  if (isAddressBlank(meter.address)) missing.push("address");
  if (isBlank(meter.meter_number)) missing.push("meter_number");
  const order: MeterMissingField[] = ["grd", "holder", "injection_status", "total_generating_capacity", "production_chain"];
  return [...missing, ...order.filter((field) => lacks.has(field))];
}

/** What one record lacks. */
function recordMissingFields(record: RecordFields): MeterMissingField[] {
  const missing: MeterMissingField[] = [];
  if (isBlank(record.grd)) missing.push("grd");
  if (!record.member) missing.push("holder");
  if (isProducing(record)) {
    if (record.injection_status === null || record.injection_status === undefined) missing.push("injection_status");
    if (!hasCapacity(record.total_generating_capacity)) missing.push("total_generating_capacity");
    if (record.production_chain === null || record.production_chain === undefined) missing.push("production_chain");
  }
  return missing;
}

/** A meter that produces: any of its production fields is set. A power of 0 is no power. */
function isProducing(record: Pick<MeterData, "injection_status" | "total_generating_capacity" | "production_chain">): boolean {
  return (
    (record.injection_status !== null && record.injection_status !== undefined) ||
    (record.production_chain !== null && record.production_chain !== undefined) ||
    hasCapacity(record.total_generating_capacity)
  );
}

function hasCapacity(value: number | null | undefined): boolean {
  return value !== null && value !== undefined && value > 0;
}

function isBlank(value: string | null | undefined): boolean {
  return (value ?? "").trim() === "";
}

/**
 * An address is incomplete when it is absent, or when any of street / postcode / city is blank:
 * the rule of the member's addresses (src/shared/member/completeness.ts), and the same three columns
 * the SQL checks. `number` is not counted: a rural address legitimately has none.
 */
export function isAddressBlank(address: { street?: string | null; postcode?: string | null; city?: string | null } | null | undefined): boolean {
  if (!address) return true;
  return isBlank(address.street) || isBlank(address.postcode) || isBlank(address.city);
}

/**
 * The SQL twin of {@link meterMissingFields} and {@link openRecords}: true when at least one
 * field is missing.
 *
 * One text for its two uses, the community dashboard's `meters.incomplete` and the `incomplete`
 * filter of `GET /meters`, so that the tile and the list it opens cannot disagree. Never NULL, so
 * it can be negated.
 *
 * `~ '\S'` holds when the column has a character that is not white space, and is NULL — which a
 * WHERE treats as false — when the column is. Not `TRIM()`: a tab is blank for JS `.trim()`, not
 * for SQL's `TRIM()`.
 *
 * @param meter - Alias of the `meter` table in the caller's query. Never user input.
 * @param today - The SQL text of the reference day, a named parameter such as `:as_of` that the
 *   caller sets to a `YYYY-MM-DD`. Never user input.
 */
export function meterIncompleteSql(meter: string, today: string): string {
  const producing = `(inc_md.injection_status IS NOT NULL OR inc_md.production_chain IS NOT NULL OR COALESCE(inc_md.total_generating_capacity, 0) > 0)`;
  return `(
          COALESCE(${meter}.meter_number, '') !~ '\\S'
       OR NOT EXISTS (SELECT 1 FROM address inc_ma
                       WHERE inc_ma.id = ${meter}.id_address
                         AND inc_ma.street ~ '\\S' AND inc_ma.postcode ~ '\\S' AND inc_ma.city ~ '\\S')
       OR EXISTS (SELECT 1 FROM meter_data inc_md
                   WHERE inc_md.ean = ${meter}.ean
                     AND (inc_md.end_date IS NULL OR inc_md.end_date >= CAST(${today} AS date))
                     AND (   COALESCE(inc_md.grd, '') !~ '\\S'
                          OR inc_md.id_member IS NULL
                          OR (${producing}
                              AND (   inc_md.injection_status IS NULL
                                   OR inc_md.production_chain IS NULL
                                   OR COALESCE(inc_md.total_generating_capacity, 0) <= 0))))
        )`;
}
