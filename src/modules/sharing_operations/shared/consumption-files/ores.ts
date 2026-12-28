import { normaliseEan } from "../../../meters/shared/ean.js";
import { type LinearEquation, type NumericCell, parseDecimalText, resolveDecimalShifts } from "./decimal.js";

/**
 * The two monthly files ORES sends the representative of an energy sharing
 * (ORES, « Guide explicatif de la facturation pour le représentant d'un partage
 * d'énergie », 07/2024). Both are long tables, one row per quarter-hour and EAN:
 *
 * - CONSUMPTION, one row per (quarter-hour, consuming EAN, iteration). The
 *   allocation runs in iterations: what a consumer did not use is offered
 *   again in the next one. So per quarter-hour and EAN:
 *     gross  = « Prélèvement brut » of the first iteration,
 *     shared = Σ « Prélèvement couvert par le partage » over the iterations
 *              (what the guide bills the consumer on),
 *     net    = « Allo Consommation » of the last iteration.
 * - PRODUCTION, one row per (quarter-hour, producing EAN):
 *     inj_gross  = « Production brute »,
 *     inj_shared = « Production allouée autoconsommée par le partage »
 *                  (what the guide pays the producer on),
 *     inj_net    = « Allo Production ».
 *
 * Each file fills only its own side of a reading; the other side is left to
 * the other file, so a prosumer listed in both keeps both.
 *
 * Pure: rows in, readings out, or a {@link ConsumptionFileError}.
 */

export type OresFileKind = "ores_consumption" | "ores_production";

export type ConsumptionFileErrorReason =
  | "unknown_format"
  | "missing_columns"
  | "ean_not_text"
  | "invalid_timestamp"
  | "invalid_number"
  | "duplicate_row"
  | "inconsistent_values"
  | "decimal_unrecoverable"
  // Only when files are normalised (normalize.ts).
  | "different_periods"
  | "duplicate_series"
  | "no_usable_series"
  | "ambiguous_number"
  | "wrong_step"
  | "too_many_missing"
  | "too_many_cells"
  | "workbook_too_large";

/**
 * Why a file cannot be imported. `line` is the 1-based line (spreadsheet row)
 * of the offending record and `column` the header it sits under, both shown to
 * the user; for `missing_columns`, `column` lists the missing headers. `detail`
 * is what else the message says: a number of minutes, of missing rows, ….
 */
export class ConsumptionFileError extends Error {
  /** The file's name, when the reader was given it. */
  file?: string;

  constructor(
    readonly reason: ConsumptionFileErrorReason,
    readonly line?: number,
    readonly column?: string,
    readonly detail?: string | number,
  ) {
    super(`${reason}${line !== undefined ? ` at line ${line}` : ""}${column ? ` (${column})` : ""}`);
    this.name = "ConsumptionFileError";
  }
}

/** One record of a table, with the 1-based line (spreadsheet row) it comes from. */
export interface TableRow {
  cells: readonly unknown[];
  line: number;
}

/** One meter's quarter-hour. Only the side the file carries is set. */
export interface DsoReading {
  ean: string;
  /** Start of the quarter-hour. */
  timestamp: Date;
  gross?: number;
  net?: number;
  shared?: number;
  inj_gross?: number;
  inj_net?: number;
  inj_shared?: number;
}

export interface OresParseResult {
  kind: OresFileKind;
  /** Readings of the authorised EANs only. */
  readings: DsoReading[];
  /** EANs in the file that are not part of the operation; their rows are skipped. */
  unknownEans: Set<string>;
  /** Cells whose stripped decimal separator was restored. */
  restoredCells: number;
}

// ---------------------------------------------------------------------------
// Headers
// ---------------------------------------------------------------------------

/** Accents folded away: "Prélèvement brut" → "prelevementbrut". */
function foldKey(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Every accented letter dropped instead of folded: "Pr�l�vement
 * brut" and "Prélèvement brut" both give "prlvementbrut". This is what matches
 * a header whose accents an encoding mix-up already replaced upstream.
 */
function skeletonKey(text: string): string {
  // Without NFD first, an accented letter is not in [a-z] and simply goes.
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

interface ColumnSpec {
  /** ORES's header, as the guide spells it. */
  label: string;
  required: boolean;
}

const CONSUMPTION_COLUMNS = {
  ean: { label: "EAN", required: true },
  iteration: { label: "Itération", required: true },
  coefficient: { label: "Coefficient", required: false },
  gross: { label: "Prélèvement brut", required: true },
  available: { label: "Production mise à disposition par le partage", required: false },
  covered: { label: "Prélèvement couvert par le partage", required: true },
  surplus: { label: "Surplus de production", required: false },
  remaining: { label: "Allo Consommation", required: true },
} satisfies Record<string, ColumnSpec>;

const PRODUCTION_COLUMNS = {
  ean: { label: "EAN", required: true },
  gross: { label: "Production brute", required: true },
  coefficient: { label: "Coefficient", required: false },
  allocated: { label: "Production allouée au partage", required: false },
  selfConsumed: { label: "Production allouée autoconsommée par le partage", required: true },
  unallocated: { label: "Production non allouée au partage", required: false },
  remaining: { label: "Allo Production", required: true },
} satisfies Record<string, ColumnSpec>;

type ConsumptionColumn = keyof typeof CONSUMPTION_COLUMNS;
type ProductionColumn = keyof typeof PRODUCTION_COLUMNS;

/** The timestamp column's header in the guide. A file may carry another one. */
const TIMESTAMP_LABEL = "Timestamp";

/** Labels that only one of the two files has, used to tell them apart. */
const DISTINCTIVE = {
  ores_consumption: ["iteration", "gross", "available", "covered", "surplus", "remaining"] as ConsumptionColumn[],
  ores_production: ["gross", "allocated", "selfConsumed", "unallocated", "remaining"] as ProductionColumn[],
};

function findColumn(headers: readonly string[], label: string): number {
  const fold = foldKey(label);
  const skeleton = skeletonKey(label);
  return headers.findIndex((header) => foldKey(header) === fold || skeletonKey(header) === skeleton);
}

export interface OresHeader {
  kind: OresFileKind;
  /** Column index per field; -1 when the file does not have it. */
  columns: Record<string, number>;
  timestampColumn: number;
  /** Headers as written in the file, by index. */
  headers: string[];
}

/**
 * Which ORES file a header row belongs to, and where its columns are.
 *
 * Columns are found by name, not position, insensitive to case, accents and
 * accents already lost to an encoding mix-up. The timestamp column is the one
 * headed « Timestamp », or else the first column.
 *
 * `null` when the row is neither file's header. A row that is recognisably one
 * of them but misses a column it needs throws `missing_columns`, naming them.
 */
export function classifyOresHeader(cells: readonly unknown[]): OresHeader | null {
  const headers = cells.map((cell) => (cell === null || cell === undefined ? "" : String(cell).trim()));
  if (findColumn(headers, "EAN") < 0) return null;

  const candidates = (["ores_consumption", "ores_production"] as const).map((kind) => {
    const specs: Record<string, ColumnSpec> = kind === "ores_consumption" ? CONSUMPTION_COLUMNS : PRODUCTION_COLUMNS;
    const columns: Record<string, number> = {};
    for (const [field, spec] of Object.entries(specs)) columns[field] = findColumn(headers, spec.label);
    const score = (DISTINCTIVE[kind] as string[]).filter((field) => columns[field] >= 0).length;
    const missing = Object.entries(specs)
      .filter(([field, spec]) => spec.required && columns[field] < 0)
      .map(([, spec]) => spec.label);
    return { kind, columns, score, missing };
  });

  // "gross" and "remaining" exist in both files under different labels, so a
  // consumption header scores 0 for production and the reverse.
  const best = candidates.reduce((a, b) => (b.score > a.score ? b : a));
  if (best.score < 2) return null;
  if (best.missing.length > 0) throw new ConsumptionFileError("missing_columns", undefined, best.missing.join(", "));

  let timestampColumn = findColumn(headers, TIMESTAMP_LABEL);
  if (timestampColumn < 0) {
    if (Object.values(best.columns).includes(0)) throw new ConsumptionFileError("missing_columns", undefined, TIMESTAMP_LABEL);
    timestampColumn = 0;
  }
  return { kind: best.kind, columns: best.columns, timestampColumn, headers };
}

// ---------------------------------------------------------------------------
// Cells
// ---------------------------------------------------------------------------

/**
 * ORES timestamps mark the END of the quarter-hour; they are stored as its
 * START, like RESA's (whose month runs 00:00 → 23:45). Not stated by the guide:
 * inferred from a real file, whose stamps run in summer time from 22:15Z on the
 * first day to 22:00Z on the last, i.e. whole Brussels days only on that reading.
 */
export const ORES_TIMESTAMP_SHIFT_MS = -15 * 60_000;

export const QUARTER_HOUR_MS = 15 * 60_000;

/** Spreadsheet date serial of 1970-01-01T00:00. */
const EXCEL_EPOCH_SERIAL = 25569;

const ISO_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * The instant a timestamp cell names, or `null`. ISO text ("2025-03-11 22:15:00Z",
 * with T or a space, any offset); text without an offset and spreadsheet date
 * serials are read as UTC, which is what ORES writes.
 */
export function parseOresInstant(cell: unknown): Date | null {
  if (typeof cell === "number" && Number.isFinite(cell)) {
    // Days since 1899-12-30 (the 1900 date system; 25569 is 1970-01-01). Only
    // serials after Excel's fictitious 1900-02-29 (serial 60) are meaningful.
    if (cell <= 60) return null;
    // Serials are binary fractions of a day: snap to the second.
    return new Date(Math.round(((cell - EXCEL_EPOCH_SERIAL) * 86_400_000) / 1000) * 1000);
  }
  if (typeof cell !== "string") return null;
  const match = ISO_TIMESTAMP.exec(cell.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s, , zone] = match;
  const wallClock = Date.UTC(+y, +mo - 1, +d, +h, +mi, s ? +s : 0);
  // Date.UTC rolls 2024-02-31 over to March: refuse instead. Checked on the
  // wall clock, before the offset moves the instant to another day.
  const calendar = new Date(wallClock);
  if (calendar.getUTCMonth() !== +mo - 1 || calendar.getUTCDate() !== +d || +h > 23 || +mi > 59) return null;
  let millis = wallClock;
  if (zone && zone.toUpperCase() !== "Z") {
    const sign = zone.startsWith("-") ? -1 : 1;
    const digits = zone.slice(1).replace(":", "");
    millis -= sign * (+digits.slice(0, 2) * 60 + +digits.slice(2, 4)) * 60_000;
  }
  return new Date(millis);
}

export function isBlank(cell: unknown): boolean {
  return cell === null || cell === undefined || (typeof cell === "string" && cell.trim() === "");
}

/** A number cell as read: `null` when blank, throws `invalid_number` when it is not a number. */
function numericCell(cell: unknown, line: number, column: string): NumericCell | null {
  if (isBlank(cell)) return null;
  if (typeof cell === "number") {
    if (!Number.isFinite(cell)) throw new ConsumptionFileError("invalid_number", line, column);
    return { value: cell, suspect: Number.isInteger(cell) && cell !== 0 };
  }
  if (typeof cell === "string") {
    const value = parseDecimalText(cell);
    if (value === null) return null;
    if (Number.isNaN(value)) throw new ConsumptionFileError("invalid_number", line, column);
    return { value, suspect: false };
  }
  throw new ConsumptionFileError("invalid_number", line, column);
}

/**
 * The energy columns each file is read for: the ones a reading stores, and the
 * ones its equations need. The others (the consumption file's coefficient,
 * « Production non allouée au partage ») are not read at all, so an oddity in
 * a column nobody uses cannot block an import.
 */
const ENERGY_FIELDS: Record<OresFileKind, readonly string[]> = {
  ores_consumption: ["gross", "available", "covered", "surplus", "remaining"] satisfies ConsumptionColumn[],
  ores_production: ["gross", "allocated", "selfConsumed", "remaining"] satisfies ProductionColumn[],
};

/**
 * A coefficient in %, only ever used to restore a separator: anything unreadable
 * is simply not used. A whole number up to 100 is genuine (100 is the usual one).
 */
function lenientCoefficient(cell: unknown): NumericCell | null {
  if (typeof cell === "number") return Number.isFinite(cell) ? { value: cell, suspect: cell > 100 } : null;
  if (typeof cell !== "string") return null;
  const value = parseDecimalText(cell.replace("%", ""));
  return value === null || Number.isNaN(value) ? null : { value, suspect: false };
}

/** Decimals of ORES's meter measurements: they are in kWh, down to the Wh. */
const MEASUREMENT_DECIMALS = 3;

/**
 * Whether the file shows that its meter measurements (« Prélèvement brut » of
 * the first iteration, « Production brute ») are written with 3 decimals.
 *
 * That settles the measurements no equation can: at night nothing is shared, so
 * a car charging at 1.850 kWh per quarter-hour reads 1850 = 1850 all the way
 * through. Excel only strips a point followed by at least 3 digits, and a
 * measurement has at most 3, so a stripped one hides exactly 3.
 *
 * The proof is the file's own text cells, i.e. the measurements below 1 that
 * Excel left alone: none with more than 3 decimals, at least one with 3. A
 * measurement of 1 or more still written « 1.234 » means something else than
 * Excel's rule damaged the file, and nothing is concluded.
 */
class MeasurementFormat {
  private longest = 0;
  private contradicted = false;

  observe(cell: unknown): void {
    if (typeof cell !== "string") return;
    const decimals = /[.,](\d+)\s*$/.exec(cell)?.[1].length ?? 0;
    this.longest = Math.max(this.longest, decimals);
    if (decimals >= MEASUREMENT_DECIMALS && Math.abs(parseDecimalText(cell) ?? 0) >= 1) this.contradicted = true;
  }

  /** What `resolveDecimalShifts` may assume for the measurement cell `name`. */
  knownDecimals(name: string): Map<string, number> {
    return new Map(this.longest === MEASUREMENT_DECIMALS && !this.contradicted ? [[name, MEASUREMENT_DECIMALS]] : []);
  }
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

interface ParseOptions {
  /** EANs of the operation's meters. Rows of any other EAN are skipped and reported. Without it, every EAN is read. */
  authorizedEans?: ReadonlySet<string>;
}

/** Every value a file's arithmetic holds to within this many kWh. */
const CHECK_TOLERANCE_KWH = 1e-6;

/** How many leading records may come before the header (a title, a blank line). */
export const HEADER_SEARCH_ROWS = 10;

interface ParsedRow {
  line: number;
  cells: Map<string, NumericCell | null>;
}

interface Group {
  ean: string;
  /** Start of the quarter-hour, in ms. */
  time: number;
  /** By iteration (consumption) or under key 0 (production). */
  rows: Map<number, ParsedRow>;
}

/**
 * Read an ORES file's table.
 *
 * Throws `unknown_format` when no header row of either ORES file is found in
 * the first rows, so the caller can tell "not an ORES file" from "a broken one".
 */
export function parseOresTable(rows: Iterable<TableRow>, options: ParseOptions = {}): OresParseResult {
  let header: OresHeader | null = null;
  const groups = new Map<string, Group>();
  const unknownEans = new Set<string>();
  const measurements = new MeasurementFormat();
  let seen = 0;

  for (const row of rows) {
    if (!header) {
      if (++seen > HEADER_SEARCH_ROWS) break;
      header = classifyOresHeader(row.cells);
      continue;
    }

    const tsCell = row.cells[header.timestampColumn];
    const eanCell = row.cells[header.columns.ean];
    // A blank line, or the totals line a spreadsheet adds under the data.
    if (isBlank(tsCell) && isBlank(eanCell)) continue;

    if (typeof eanCell === "number") throw new ConsumptionFileError("ean_not_text", row.line, header.headers[header.columns.ean]);
    if (isBlank(eanCell)) throw new ConsumptionFileError("inconsistent_values", row.line, header.headers[header.columns.ean]);
    const ean = normaliseEan(String(eanCell));
    if (options.authorizedEans && !options.authorizedEans.has(ean)) {
      unknownEans.add(ean);
      continue;
    }

    const instant = parseOresInstant(tsCell);
    const timestampHeader = header.headers[header.timestampColumn] || TIMESTAMP_LABEL;
    if (!instant || instant.getTime() % QUARTER_HOUR_MS !== 0) throw new ConsumptionFileError("invalid_timestamp", row.line, timestampHeader);
    const time = instant.getTime() + ORES_TIMESTAMP_SHIFT_MS;

    let iteration = 0;
    if (header.kind === "ores_consumption") {
      const raw = row.cells[header.columns.iteration];
      iteration = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : Number.NaN;
      if (!Number.isInteger(iteration) || iteration < 1) {
        throw new ConsumptionFileError("invalid_number", row.line, header.headers[header.columns.iteration]);
      }
    }

    const cells = new Map<string, NumericCell | null>();
    for (const field of ENERGY_FIELDS[header.kind]) {
      const index = header.columns[field];
      if (index >= 0) cells.set(field, numericCell(row.cells[index], row.line, header.headers[index]));
    }
    // Later iterations restart from a computed remainder, with up to 12 decimals.
    if (iteration <= 1) measurements.observe(row.cells[header.columns.gross]);
    if (header.kind === "ores_production" && header.columns.coefficient >= 0) {
      cells.set("coefficient", lenientCoefficient(row.cells[header.columns.coefficient]));
    }

    const key = `${ean}|${time}`;
    let group = groups.get(key);
    if (!group) {
      group = { ean, time, rows: new Map() };
      groups.set(key, group);
    }
    if (group.rows.has(iteration)) throw new ConsumptionFileError("duplicate_row", row.line);
    group.rows.set(iteration, { line: row.line, cells });
  }

  if (!header) throw new ConsumptionFileError("unknown_format");

  const readings: DsoReading[] = [];
  let restoredCells = 0;
  for (const group of groups.values()) {
    const outcome =
      header.kind === "ores_consumption" ? consumptionReading(group, header, measurements) : productionReading(group, header, measurements);
    readings.push(outcome.reading);
    restoredCells += outcome.restored;
  }
  readings.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime() || a.ean.localeCompare(b.ean));

  return { kind: header.kind, readings, unknownEans, restoredCells };
}

/** Cells of a group, named `<field>@<iteration>`. Blank cells are left out. */
function groupCells(group: Group): Map<string, NumericCell> {
  const cells = new Map<string, NumericCell>();
  for (const [iteration, row] of group.rows) {
    for (const [field, cell] of row.cells) if (cell) cells.set(`${field}@${iteration}`, cell);
  }
  return cells;
}

function cellOwner(name: string, group: Group, header: OresHeader): { line: number; column: string } {
  const [field, iteration] = name.split("@");
  return { line: group.rows.get(Number(iteration))!.line, column: header.headers[header.columns[field]] };
}

/**
 * The value of a cell the reading needs. Blank → `invalid_number`; a suspect
 * nothing could settle → `decimal_unrecoverable`.
 */
function required(name: string, values: Map<string, number>, unresolved: Set<string>, group: Group, header: OresHeader): number {
  const value = values.get(name);
  if (value !== undefined) return value;
  const { line, column } = cellOwner(name, group, header);
  throw new ConsumptionFileError(unresolved.has(name) ? "decimal_unrecoverable" : "invalid_number", line, column);
}

function holds(sum: number): boolean {
  return Math.abs(sum) <= CHECK_TOLERANCE_KWH;
}

function consumptionReading(group: Group, header: OresHeader, measurements: MeasurementFormat): { reading: DsoReading; restored: number } {
  const iterations = [...group.rows.keys()].sort((a, b) => a - b);
  // Iterations 1, 2, …, n with none missing: the first one holds the gross
  // consumption, and each next one starts from what the previous one left.
  iterations.forEach((iteration, index) => {
    if (iteration !== (index === 0 ? 1 : iterations[index - 1] + 1)) {
      throw new ConsumptionFileError("inconsistent_values", group.rows.get(iteration)!.line, header.headers[header.columns.iteration]);
    }
  });

  const equations: LinearEquation[] = [];
  const eq = (...terms: [string, number][]): LinearEquation => ({ terms: terms.map(([cell, factor]) => ({ cell, factor })) });
  iterations.forEach((n, index) => {
    // Prélèvement brut − Prélèvement couvert = Allo Consommation
    equations.push(eq([`gross@${n}`, 1], [`covered@${n}`, -1], [`remaining@${n}`, -1]));
    // Production mise à disposition − Prélèvement couvert = Surplus de production
    equations.push(eq([`available@${n}`, 1], [`covered@${n}`, -1], [`surplus@${n}`, -1]));
    // What is left after an iteration is what the next one starts from.
    if (index + 1 < iterations.length) equations.push(eq([`remaining@${n}`, 1], [`gross@${iterations[index + 1]}`, -1]));
  });

  const cells = groupCells(group);
  const { values, unresolved, restored } = resolveDecimalShifts(cells, equations, measurements.knownDecimals("gross@1"));

  // Every equation whose cells are all known must hold, solved or not: a file
  // that contradicts itself is refused rather than half believed.
  for (const equation of equations) {
    if (!equation.terms.every((term) => values.has(term.cell))) continue;
    const sum = equation.terms.reduce((total, term) => total + term.factor * values.get(term.cell)!, 0);
    if (!holds(sum)) {
      const { line, column } = cellOwner(equation.terms[0].cell, group, header);
      throw new ConsumptionFileError("inconsistent_values", line, column);
    }
  }

  const first = iterations[0];
  const last = iterations[iterations.length - 1];
  const gross = required(`gross@${first}`, values, unresolved, group, header);
  const net = required(`remaining@${last}`, values, unresolved, group, header);
  let shared = 0;
  for (const n of iterations) shared += required(`covered@${n}`, values, unresolved, group, header);

  if (!holds(gross - shared - net)) {
    const { line, column } = cellOwner(`remaining@${last}`, group, header);
    throw new ConsumptionFileError("inconsistent_values", line, column);
  }

  return { reading: { ean: group.ean, timestamp: new Date(group.time), gross, shared, net }, restored: restored.size };
}

function productionReading(group: Group, header: OresHeader, measurements: MeasurementFormat): { reading: DsoReading; restored: number } {
  const cells = groupCells(group);
  const equations: LinearEquation[] = [];
  // Production allouée au partage = Production brute × Coefficient %. Usable
  // only with a coefficient that is itself certain.
  const coefficient = cells.get("coefficient@0");
  if (coefficient && !coefficient.suspect) {
    equations.push({
      terms: [
        { cell: "allocated@0", factor: 1 },
        { cell: "gross@0", factor: -coefficient.value / 100 },
      ],
    });
  }

  const { values, unresolved, restored } = resolveDecimalShifts(cells, equations, measurements.knownDecimals("gross@0"));
  const inj_gross = required("gross@0", values, unresolved, group, header);
  const inj_shared = required("selfConsumed@0", values, unresolved, group, header);
  const inj_net = required("remaining@0", values, unresolved, group, header);

  // What the participants consumed cannot exceed what was offered to them.
  const allocated = values.get("allocated@0");
  if (allocated !== undefined && inj_shared - allocated > CHECK_TOLERANCE_KWH) {
    const { line, column } = cellOwner("selfConsumed@0", group, header);
    throw new ConsumptionFileError("inconsistent_values", line, column);
  }

  return { reading: { ean: group.ean, timestamp: new Date(group.time), inj_gross, inj_shared, inj_net }, restored: restored.size };
}
