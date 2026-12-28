import * as xlsx from "xlsx";
import { isCommentRow } from "./csv.js";
import { DecimalConvention, parseDecimalText } from "./decimal.js";
import { ConsumptionFileError, isBlank, parseOresInstant, QUARTER_HOUR_MS, type TableRow } from "./ores.js";

/**
 * A generic consumption table, whoever made it: a header row, then one row per
 * quarter-hour with one column of kWh per series.
 *
 *   Date;Boulangerie;Famille Dupont;Toiture école
 *   01/03/2025 00:00;0,125;0,040;1,5
 *
 * Nothing says what a column is, so each becomes a `series:<header>`, except the
 * ones already named like the canonical file's (`consumption:<EAN>`, …): that
 * file can be edited and sent back.
 *
 * The first column may date the rows (the START of each quarter-hour). Without
 * one, the period of the table is unknown and its rows are taken in order.
 *
 * Strict, since the file has no arithmetic to check it against: a cell that is
 * empty, not a number, or a number that can be read two ways is refused with its
 * line and column, never skipped or guessed.
 *
 * Pure: rows in, series out, or a {@link ConsumptionFileError}.
 */

export interface WideTable {
  /** Start of each row's quarter-hour, in ms; `null` when the table has no dates. */
  times: number[] | null;
  /** 1-based line of each row in the file. */
  lines: number[];
  /** Header of the column of dates. */
  timestampHeader: string;
  /** `values[i]` belongs to row `i`. */
  series: { id: string; values: number[] }[];
}

/** Headers, accents and punctuation folded away, of a first column that dates the rows. */
const TIMESTAMP_HEADERS = new Set(["timestamp", "date", "datetime", "horodatage", "dateheure", "dateetheure", "datum"]);

/** A column that already says what it is. */
const CANONICAL_ID = /^(?:consumption|injection|series):\S/;

/** Days between two quarter-hours, in spreadsheet serials, which are rounded fractions. */
const QUARTER_HOUR_SERIAL = 1 / 96;

function foldKey(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** On one line: a label ends up in the header of a CSV. */
function label(cell: unknown): string {
  return isBlank(cell) ? "" : String(cell).replace(/\s+/g, " ").trim();
}

interface Column {
  index: number;
  name: string;
  id: string;
  values: number[];
  /** Line of its first empty cell, as long as the column might be entirely empty. */
  emptySince: number | null;
}

/** @param maxCells - Refuse a larger table as soon as it is (`too_many_cells`). */
export function parseWideTable(rows: Iterable<TableRow>, maxCells = Infinity): WideTable {
  const iterator = filledRows(rows)[Symbol.iterator]();
  const header = iterator.next();
  if (header.done) throw new ConsumptionFileError("no_usable_series");

  // Two rows are enough to recognise dates; the rest is read as it comes.
  const head: TableRow[] = [];
  while (head.length < 2) {
    const next = iterator.next();
    if (next.done) break;
    head.push(next.value);
  }

  const dated = datesRows(header.value.cells[0], head);
  const timestampHeader = label(header.value.cells[0]) || "A";
  const columns = readColumns(header.value, dated ? 1 : 0);
  const instants: (Instant | null)[] = [];
  const lines: number[] = [];
  const convention = new DecimalConvention();

  const read = (row: TableRow): void => {
    if (dated) {
      const cell = row.cells[0];
      const instant = parseInstant(cell);
      if (!instant && !isBlank(cell)) throw new ConsumptionFileError("invalid_timestamp", row.line, timestampHeader);
      instants.push(instant);
    }
    lines.push(row.line);
    if (lines.length * columns.length > maxCells) throw new ConsumptionFileError("too_many_cells");
    for (const column of columns) readCell(column, row, convention);
    // « 0,5 » in a file separated by commas makes two cells: one more than the
    // header has, and a wrong value in the column before it.
    if (row.cells.slice(header.value.cells.length).some((cell) => !isBlank(cell))) {
      throw new ConsumptionFileError("invalid_number", row.line, columns[columns.length - 1]?.name ?? timestampHeader);
    }
  };
  head.forEach(read);
  for (let next = iterator.next(); !next.done; next = iterator.next()) read(next.value);

  const doubtful = convention.contradiction();
  if (doubtful) throw new ConsumptionFileError("ambiguous_number", doubtful.line, doubtful.column);

  const series = columns.filter((column) => column.values.length > 0 || !column.emptySince);
  for (const column of series) {
    if (column.emptySince) throw new ConsumptionFileError("invalid_number", column.emptySince, column.name);
  }
  if (series.length === 0 || lines.length === 0) throw new ConsumptionFileError("no_usable_series");

  return {
    times: dated ? toTimes(instants, lines, timestampHeader) : null,
    lines,
    timestampHeader,
    series: series.map(({ id, values }) => ({ id, values })),
  };
}

/** The rows that hold something, without the comment lines above the header. */
function* filledRows(rows: Iterable<TableRow>): Generator<TableRow> {
  let started = false;
  for (const row of rows) {
    if (row.cells.every(isBlank)) continue;
    if (!started && isCommentRow(row.cells)) continue;
    started = true;
    yield row;
  }
}

function readColumns(header: TableRow, first: number): Column[] {
  const columns: Column[] = [];
  for (let index = first; index < header.cells.length; index++) {
    const cell = header.cells[index];
    // An EAN typed as a number has already lost its last digits: two meters
    // could end up under the same name.
    if (typeof cell === "number" && !Number.isSafeInteger(cell) && cell >= Number.MAX_SAFE_INTEGER) {
      throw new ConsumptionFileError("ean_not_text", header.line, xlsx.utils.encode_col(index));
    }
    const name = label(cell) || xlsx.utils.encode_col(index);
    // One row per EAN is another DSO's layout, not a column of kWh per series.
    if (foldKey(name) === "ean") throw new ConsumptionFileError("unknown_format");
    columns.push({ index, name, id: CANONICAL_ID.test(name) ? name : `series:${name}`, values: [], emptySince: null });
  }
  return columns;
}

function readCell(column: Column, row: TableRow, convention: DecimalConvention): void {
  const cell = row.cells[column.index];
  if (isBlank(cell)) {
    if (column.values.length > 0) throw new ConsumptionFileError("invalid_number", row.line, column.name);
    column.emptySince ??= row.line;
    return;
  }
  const value = typeof cell === "number" ? cell : typeof cell === "string" ? parseDecimalText(cell) : Number.NaN;
  if (value === null || !Number.isFinite(value)) throw new ConsumptionFileError("invalid_number", row.line, column.name);
  if (typeof cell === "string") convention.observe(cell, row.line, column.name);
  column.values.push(value);
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/** A date as written: an exact instant, or a wall clock whose zone the file does not give. */
interface Instant {
  /** The instant in ms, or the wall clock read as if it were UTC. */
  time: number;
  zoned: boolean;
}

/** « 01/03/2025 00:15 », day first, with any of the usual separators. */
const DAY_FIRST = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[T ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ZONE = /:\d{2}(?:\.\d+)?\s*(?:Z|[+-]\d{2}:?\d{2})$/i;

function parseInstant(cell: unknown): Instant | null {
  if (typeof cell === "number") {
    const date = parseOresInstant(cell);
    return date && { time: date.getTime(), zoned: false };
  }
  if (typeof cell !== "string") return null;
  let text = cell.trim();
  const dayFirst = DAY_FIRST.exec(text);
  if (dayFirst) {
    const [, day, month, year, hour = "0", minute = "00", second = "00"] = dayFirst;
    text = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")} ${hour.padStart(2, "0")}:${minute}:${second}`;
  } else if (DATE_ONLY.test(text)) {
    text = `${text} 00:00`;
  }
  const date = parseOresInstant(text);
  return date && { time: date.getTime(), zoned: ZONE.test(text) };
}

/** Whether the first column dates the rows: by its header, or by what its first cells hold. */
function datesRows(header: unknown, head: readonly TableRow[]): boolean {
  if (TIMESTAMP_HEADERS.has(foldKey(label(header)))) return true;
  const [first, second] = head.map((row) => row.cells[0]);
  if (typeof first === "string") return parseInstant(first) !== null;
  // Spreadsheet dates are plain numbers here. Two of them a quarter-hour apart,
  // between 2000 and 2100, are not an energy.
  return (
    typeof first === "number" &&
    typeof second === "number" &&
    first > 36526 &&
    first < 73051 &&
    Math.abs(Math.abs(second - first) - QUARTER_HOUR_SERIAL) < 1e-6
  );
}

/**
 * Each row's quarter-hour, or `null` when the column of dates is empty (the
 * canonical file of a table without dates).
 *
 * Dates without a zone are Belgian local time, unless that reading leaves holes
 * that reading them as UTC does not: a table whose clock neither skips an hour
 * in March nor repeats one in October is not in local time.
 */
function toTimes(instants: (Instant | null)[], lines: number[], header: string): number[] | null {
  if (instants.every((instant) => instant === null)) return null;
  const known = instants.map((instant, index) => {
    if (!instant || instant.time % QUARTER_HOUR_MS !== 0) throw new ConsumptionFileError("invalid_timestamp", lines[index], header);
    return instant;
  });

  const asWritten = known.map((instant) => instant.time);
  if (known.every((instant) => instant.zoned)) return asWritten;
  const local = brusselsTimes(known);
  return local && holes(local) <= holes(asWritten) ? local : asWritten;
}

/** Quarter-hours missing between the first and the last one. Repeated ones count as holes: neither is a clean reading. */
function holes(times: readonly number[]): number {
  let first = Infinity;
  let last = -Infinity;
  for (const time of times) {
    first = Math.min(first, time);
    last = Math.max(last, time);
  }
  return Math.abs((last - first) / QUARTER_HOUR_MS + 1 - times.length) + (times.length - new Set(times).size);
}

const HOUR_MS = 3_600_000;

/** Belgian summer time: from the last Sunday of March to the last Sunday of October, at 01:00 UTC. */
function brusselsOffset(time: number): number {
  const year = new Date(time).getUTCFullYear();
  const lastSunday = (month: number): number => {
    const last = new Date(Date.UTC(year, month + 1, 0));
    return Date.UTC(year, month, last.getUTCDate() - last.getUTCDay(), 1);
  };
  return time >= lastSunday(2) && time < lastSunday(9) ? 2 * HOUR_MS : HOUR_MS;
}

/**
 * The wall clocks as instants, read in Belgian local time. The hour October
 * repeats is told apart by the order of the rows. `null` when a row names an
 * hour that March skips.
 */
function brusselsTimes(instants: readonly Instant[]): number[] | null {
  const times: number[] = [];
  for (const { time, zoned } of instants) {
    if (zoned) {
      times.push(time);
      continue;
    }
    const candidates = [time - 2 * HOUR_MS, time - HOUR_MS].filter((candidate) => candidate + brusselsOffset(candidate) === time);
    if (candidates.length === 0) return null;
    const previous = times.length > 0 ? times[times.length - 1] : -Infinity;
    times.push(candidates.find((candidate) => candidate > previous) ?? candidates[0]);
  }
  return times;
}
