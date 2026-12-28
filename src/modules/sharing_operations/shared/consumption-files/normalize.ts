import { CANONICAL_COMMENT } from "./csv.js";
import { type ConsumptionSource, isWorkbook, openConsumptionFile } from "./detect.js";
import {
  classifyOresHeader,
  ConsumptionFileError,
  HEADER_SEARCH_ROWS,
  parseOresTable,
  QUARTER_HOUR_MS,
  type OresParseResult,
  type TableRow,
} from "./ores.js";
import { parseResaTimestamp, readResaSheet, readResaValue, RESA_SHEETS } from "./resa.js";
import { parseWideTable } from "./wide.js";
import { inflatedSizes } from "./zip.js";
import { normaliseEan } from "../../../meters/shared/ean.js";
import { CONSUMPTION_TIMEZONE } from "../../../../shared/utils/date.utils.js";

/**
 * One to three consumption files turned into ONE table, whatever DSO or
 * spreadsheet they come from: the canonical CSV the key simulation and
 * generation services read.
 *
 *   #optimce-consumption-v1;format=resa;restored_cells=0
 *   timestamp,consumption:541448…,injection:541448…
 *   2025-03-01T00:00:00Z,0.125,0
 *
 * One row per quarter-hour (its start, UTC), one column per series, in kWh:
 * `consumption:<EAN>` (gross, what a meter draws), `injection:<EAN>` (gross, what
 * it injects) and `series:<label>` (a column of a generic table).
 *
 * The files must cover the same period: ORES sends consumption and production
 * apart, and a sharing can span two DSOs. A quarter-hour that a file does not
 * have for a meter is 0, as when the services read the CRM's own data, and is
 * counted (`filled_cells`). That is for the odd missing reading: a file that is
 * not in quarter-hours, or lacks more than {@link MAX_MISSING_SHARE} of them, is
 * refused rather than padded.
 *
 * The comment line says what the reader should know of the conversion, as
 * `key=value` pairs; all but the first two are left out when they are 0.
 *
 * Pure: files in, text out, or a {@link ConsumptionFileError}.
 */

/** The most files one table is made from. */
export const MAX_NORMALISED_FILES = 3;

/** Of the quarter-hours between the first and the last row of a file. */
export const MAX_MISSING_SHARE = 0.05;

/**
 * Rows × series of the table. The key services refuse a larger run
 * (simulation-key, shared/problem_size.py). Reading this much from a CSV holds
 * the event loop for 4 to 5 s and takes 0.6 GB (measured 2026-12-17, Node 22).
 */
export const MAX_TABLE_CELLS = 5_000_000;

/**
 * What a workbook may inflate to: XML is 38 bytes per value, so a sheet of about
 * 2 million values, and three of them, which is how RESA sends a month. SheetJS
 * is four times slower than the CSV reader: a year of 50 series (1.75 million
 * values, 67 MB of XML, 9.4 MB zipped) already takes 5 to 7 s and 0.7 GB.
 */
const MAX_SHEET_XML_BYTES = 80_000_000;
const MAX_WORKBOOK_XML_BYTES = 3 * MAX_SHEET_XML_BYTES;
/** A legacy .xls is not zipped, and about three times smaller than the XML would be. */
const MAX_XLS_BYTES = MAX_SHEET_XML_BYTES / 3;

export type NormalisedFormat = "resa" | "ores" | "table";

/** A file, with the name an error shows. */
export interface NamedFile {
  name: string;
  content: Buffer;
}

/** What one file gives, on its own rows. */
interface SourceSeries {
  format: NormalisedFormat;
  restoredCells: number;
  /** RESA's data columns that name no meter. They are left out. */
  columnsWithoutEan: number;
  /** Start of each row's quarter-hour, in ms; `null` when the file has no dates. */
  times: number[] | null;
  rowCount: number;
  /** `values[i]` belongs to `times[i]`; a hole in the array is a missing reading. */
  series: { id: string; values: (number | undefined)[] }[];
}

export interface NormalisedTable {
  format: NormalisedFormat;
  /** Decimal separators restored in damaged ORES files. */
  restoredCells: number;
  /** Missing readings written as 0. */
  filledCells: number;
  /** Data columns of a RESA workbook left out for want of an EAN. */
  columnsWithoutEan: number;
  /** Start of the first quarter-hour, in ms; `null` when the dates are unknown. */
  start: number | null;
  rowCount: number;
  series: { id: string; values: Float64Array }[];
}

export function normaliseConsumptionFiles(files: readonly NamedFile[]): NormalisedTable {
  // One at a time, so that an opened workbook is let go before the next one.
  const parsed = files.map(({ name, content }) => {
    try {
      return readSource(open(content));
    } catch (err) {
      if (err instanceof ConsumptionFileError) err.file = name;
      throw err;
    }
  });

  const seen = new Set<string>();
  for (const { series } of parsed) {
    for (const { id } of series) {
      if (seen.has(id)) throw new ConsumptionFileError("duplicate_series", undefined, id);
      seen.add(id);
    }
  }

  const periods = parsed.map(periodOf);
  const [period] = periods;
  if (periods.some((other) => !samePeriod(period, other)) || (periods.length > 1 && period === null)) {
    throw new ConsumptionFileError("different_periods", undefined, describePeriods(files, periods));
  }

  const rowCount = period ? (period.last - period.start) / QUARTER_HOUR_MS + 1 : parsed[0].rowCount;
  if (rowCount * seen.size > MAX_TABLE_CELLS) throw new ConsumptionFileError("too_many_cells");
  let filledCells = 0;
  const series = parsed.flatMap((source) =>
    source.series.map(({ id, values }) => {
      const aligned = new Float64Array(rowCount);
      let missing = rowCount;
      for (let i = 0; i < source.rowCount; i++) {
        const value = values[i];
        if (value === undefined) continue;
        aligned[period ? (source.times![i] - period.start) / QUARTER_HOUR_MS : i] = value;
        missing--;
      }
      filledCells += missing;
      return { id, values: aligned };
    }),
  );

  const formats = new Set(parsed.map((source) => source.format));
  return {
    format: formats.size === 1 ? parsed[0].format : "table",
    restoredCells: parsed.reduce((total, source) => total + source.restoredCells, 0),
    filledCells,
    columnsWithoutEan: parsed.reduce((total, source) => total + source.columnsWithoutEan, 0),
    start: period?.start ?? null,
    rowCount,
    series,
  };
}

// ---------------------------------------------------------------------------
// One file
// ---------------------------------------------------------------------------

/** Opens a file, unless it is a workbook that would take too long to read. */
function open(content: Buffer): ConsumptionSource {
  if (isWorkbook(content)) {
    const sizes = inflatedSizes(content);
    const tooLarge = sizes
      ? Math.max(...sizes) > MAX_SHEET_XML_BYTES || sizes.reduce((total, size) => total + size, 0) > MAX_WORKBOOK_XML_BYTES
      : content.length > MAX_XLS_BYTES;
    if (tooLarge) throw new ConsumptionFileError("workbook_too_large");
  }
  try {
    // Only the gross values are wanted, and each sheet costs as much to read.
    return openConsumptionFile(content, [RESA_SHEETS[0]]);
  } catch {
    // A workbook SheetJS cannot read is no consumption file.
    throw new ConsumptionFileError("unknown_format");
  }
}

function readSource(source: ConsumptionSource): SourceSeries {
  if (source.type === "resa") return readResa(source.workbook);

  // Which table it is takes its first rows, and a CSV is read only once.
  const iterator = source.rows[Symbol.iterator]();
  const head: TableRow[] = [];
  let ores = false;
  while (!ores && head.length < HEADER_SEARCH_ROWS) {
    const next = iterator.next();
    if (next.done) break;
    head.push(next.value);
    ores = classifyOresHeader(next.value.cells) !== null;
  }
  const rows = chain(head, iterator);
  return ores ? readOres(parseOresTable(rows)) : readWide(rows);
}

function* chain(head: readonly TableRow[], rest: Iterator<TableRow>): Generator<TableRow> {
  yield* head;
  for (let next = rest.next(); !next.done; next = rest.next()) yield next.value;
}

function readResa(workbook: Extract<ConsumptionSource, { type: "resa" }>["workbook"]): SourceSeries {
  const sheet = readResaSheet(workbook.Sheets[RESA_SHEETS[0]]);
  // A column without an EAN belongs to no meter one could name: left out, and said.
  const columns = (sheet?.columns ?? []).filter((column) => column.ean !== null);
  if (!sheet || columns.length === 0 || sheet.rows.length === 0) throw new ConsumptionFileError("no_usable_series");
  if (columns.some((column) => column.numericEan)) throw new ConsumptionFileError("ean_not_text");

  const times = sheet.rows.map(({ cells, line }) => {
    const time = parseResaTimestamp(cells[0])?.getTime();
    if (time === undefined || time % QUARTER_HOUR_MS !== 0) throw new ConsumptionFileError("invalid_timestamp", line, "A");
    return time;
  });
  requireQuarterHours(
    times,
    sheet.rows.map((row) => row.line),
    "A",
  );

  return {
    format: "resa",
    restoredCells: 0,
    columnsWithoutEan: sheet.columns.length - columns.length,
    times,
    rowCount: times.length,
    series: columns.map((column) => ({
      id: `${column.type}:${normaliseEan(column.ean!)}`,
      values: sheet.rows.map((row) => readResaValue(row, column) ?? undefined),
    })),
  };
}

function readOres(result: OresParseResult): SourceSeries {
  const [role, field] = result.kind === "ores_consumption" ? (["consumption", "gross"] as const) : (["injection", "inj_gross"] as const);
  if (result.readings.length === 0) throw new ConsumptionFileError("no_usable_series");
  // Readings come sorted by quarter-hour.
  const times: number[] = [];
  const series = new Map<string, (number | undefined)[]>();
  for (const reading of result.readings) {
    const time = reading.timestamp.getTime();
    if (times[times.length - 1] !== time) times.push(time);
    let values = series.get(reading.ean);
    if (!values) series.set(reading.ean, (values = []));
    values[times.length - 1] = reading[field];
  }
  requireQuarterHours(times);
  return {
    format: "ores",
    restoredCells: result.restoredCells,
    columnsWithoutEan: 0,
    times,
    rowCount: times.length,
    series: [...series].map(([ean, values]) => ({ id: `${role}:${ean}`, values })),
  };
}

function readWide(rows: Iterable<TableRow>): SourceSeries {
  const table = parseWideTable(rows, MAX_TABLE_CELLS);
  if (table.times) requireQuarterHours(table.times, table.lines, table.timestampHeader);
  return { format: "table", restoredCells: 0, columnsWithoutEan: 0, times: table.times, rowCount: table.lines.length, series: table.series };
}

/**
 * Refuse a quarter-hour that appears twice, rows that do not follow each other by
 * a quarter-hour (hourly data would come out as one quarter-hour in four), and a
 * file with too many of them missing. The usual step decides, not each one: an
 * isolated hole is tolerated.
 */
function requireQuarterHours(times: readonly number[], lines?: readonly number[], column?: string): void {
  const seen = new Set<number>();
  times.forEach((time, index) => {
    if (seen.has(time)) throw new ConsumptionFileError("duplicate_row", lines?.[index], column);
    seen.add(time);
  });
  if (times.length < 2) return;

  const sorted = Float64Array.from(times).sort();
  const steps = new Map<number, number>();
  for (let i = 1; i < sorted.length; i++) {
    const step = sorted[i] - sorted[i - 1];
    steps.set(step, (steps.get(step) ?? 0) + 1);
  }
  const [[usual]] = [...steps].sort(([stepA, countA], [stepB, countB]) => countB - countA || stepA - stepB);
  if (usual !== QUARTER_HOUR_MS) throw new ConsumptionFileError("wrong_step", undefined, undefined, usual / 60_000);

  const expected = (sorted[sorted.length - 1] - sorted[0]) / QUARTER_HOUR_MS + 1;
  const missing = expected - sorted.length;
  if (missing > MAX_MISSING_SHARE * expected) {
    const hole = sorted.findIndex((time, index) => index > 0 && time - sorted[index - 1] !== QUARTER_HOUR_MS);
    throw new ConsumptionFileError("too_many_missing", undefined, LOCAL_MINUTE.format(sorted[hole - 1] + QUARTER_HOUR_MS), missing);
  }
}

// ---------------------------------------------------------------------------
// The common period
// ---------------------------------------------------------------------------

interface Period {
  start: number;
  last: number;
}

function periodOf({ times }: SourceSeries): Period | null {
  if (!times) return null;
  return times.reduce(({ start, last }, time) => ({ start: Math.min(start, time), last: Math.max(last, time) }), {
    start: Infinity,
    last: -Infinity,
  });
}

function samePeriod(a: Period | null, b: Period | null): boolean {
  return a === b || (a !== null && b !== null && a.start === b.start && a.last === b.last);
}

const LOCAL_MINUTE = new Intl.DateTimeFormat("sv-SE", { timeZone: CONSUMPTION_TIMEZONE, dateStyle: "short", timeStyle: "short" });

/** « a.csv: 2025-03-01 00:00 → 2025-03-31 23:45; b.csv: ? » */
function describePeriods(files: readonly NamedFile[], periods: readonly (Period | null)[]): string {
  return files
    .map(({ name }, index) => {
      const period = periods[index];
      return `${name}: ${period ? `${LOCAL_MINUTE.format(period.start)} → ${LOCAL_MINUTE.format(period.last)}` : "?"}`;
    })
    .join("; ");
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

/** The canonical CSV of a table. */
export function toCanonicalCsv(table: NormalisedTable): string {
  const { format, restoredCells, start, rowCount, series } = table;
  const comment = [CANONICAL_COMMENT, `format=${format}`, `restored_cells=${restoredCells}`];
  if (table.filledCells > 0) comment.push(`filled_cells=${table.filledCells}`);
  if (table.columnsWithoutEan > 0) comment.push(`columns_without_ean=${table.columnsWithoutEan}`);
  const lines = [comment.join(";"), ["timestamp", ...series.map(({ id }) => quoted(id))].join(",")];
  for (let row = 0; row < rowCount; row++) {
    let line = start === null ? "" : new Date(start + row * QUARTER_HOUR_MS).toISOString().replace(".000Z", "Z");
    for (const { values } of series) line += `,${decimalText(values[row])}`;
    lines.push(line);
  }
  return lines.join("\n") + "\n";
}

function quoted(field: string): string {
  return /[",]/.test(field) ? `"${field.replace(/"/g, '""')}"` : field;
}

/** Plain decimals, never an exponent. */
function decimalText(value: number): string {
  const text = String(value);
  return text.includes("e") ? value.toFixed(12).replace(/\.?0+$/, "") : text;
}
