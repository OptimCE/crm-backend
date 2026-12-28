import * as xlsx from "xlsx";
import { parseDecimalText } from "./decimal.js";
import { ConsumptionFileError } from "./ores.js";

/**
 * A sheet of RESA's monthly workbook (« Brut Rep » gross, « Partagé Rep »
 * shared, « Net Rep » net), one column per meter and direction:
 *
 *   row 1  BRUT        Prélèvement 1        Injection 1
 *   row 2  EAN         541448…              541448…
 *   row 3  Date/heure  A+ (kWh)             A- (kWh)
 *   row 4              <total of the month>
 *   row 5  2025-02-01T00:00:00+01:00  0.0325  0
 *
 * A timestamp is the START of its quarter-hour. Pure: a sheet in, its columns
 * and rows out; what to do with an unknown EAN is the caller's.
 */

/** The three sheets the workbook is read from. */
export const RESA_SHEETS = ["Brut Rep", "Partagé Rep", "Net Rep"] as const;

/** Index of the first data row: the totals above it are not readings. */
const FIRST_DATA_ROW = 4;

export interface ResaColumn {
  /** Index in the rows' cells. */
  index: number;
  header: string;
  /** « Prélèvement »: what the meter draws. « Injection »: what it injects. */
  type: "consumption" | "injection";
  /** The EAN under the header, `null` when the cell is empty. */
  ean: string | null;
  /** The EAN is stored as a number: its last digits are already lost. */
  numericEan: boolean;
}

export interface ResaRow {
  cells: readonly unknown[];
  /** 1-based row in the sheet. */
  line: number;
}

export interface ResaSheet {
  /** The « Prélèvement » and « Injection » columns, whatever their EAN. */
  columns: ResaColumn[];
  /** Rows with a timestamp (their first cell). */
  rows: ResaRow[];
}

/** `null` when the sheet holds no more than a header. */
export function readResaSheet(sheet: xlsx.WorkSheet): ResaSheet | null {
  const rows = xlsx.utils.sheet_to_json(sheet, { header: 1 }) as unknown[][];
  if (rows.length < 2) return null;

  const eanCells = readEanRow(sheet);
  const columns: ResaColumn[] = [];
  rows[0].forEach((header, index) => {
    if (typeof header !== "string") return;
    const type = header.includes("Prélèvement") ? "consumption" : header.includes("Injection") ? "injection" : null;
    if (!type) return; // not a data column at all
    const cell = eanCells[index] ?? { text: null, numeric: false };
    columns.push({ index, header, type, ean: cell.text, numericEan: cell.numeric });
  });

  const firstRow = xlsx.utils.decode_range(sheet["!ref"]!).s.r;
  const data: ResaRow[] = [];
  for (let i = FIRST_DATA_ROW; i < rows.length; i++) {
    if (rows[i][0]) data.push({ cells: rows[i], line: firstRow + i + 1 });
  }
  return { columns, rows: data };
}

/**
 * Read the EAN header row (sheet row 2) from the CELLS, keeping their type.
 *
 * NOT from `sheet_to_json`, and this is the whole point. SheetJS returns a
 * numeric cell as a JS number, and an 18-digit EAN is far past
 * Number.MAX_SAFE_INTEGER: `541448200000000001` arrives as
 * `541448200000000000`. That matched no authorized EAN, so the column was
 * dropped in silence and a whole meter's month of consumption disappeared
 * from an upload that still returned 200.
 *
 * There is no lossless recovery. `.w` is derived from the already-rounded
 * `.v` and renders General-formatted big numbers as "5.41448E+17", so
 * `raw: false` is worse, not better. The digits are gone inside the file. So the
 * type is carried out of here and the caller rejects the workbook instead of
 * guessing.
 *
 * Indices are relative to the sheet range's first column, matching
 * `sheet_to_json`'s own `hdr[C] = C - r.s.c`, so they line up with the header
 * row's even when the range does not start at A1.
 */
function readEanRow(sheet: xlsx.WorkSheet): { text: string | null; numeric: boolean }[] {
  const ref = sheet["!ref"] as string | undefined;
  if (!ref) return [];

  const range = xlsx.utils.decode_range(ref);
  const row = range.s.r + 1;
  const cells: { text: string | null; numeric: boolean }[] = [];

  for (let column = range.s.c; column <= range.e.c; column++) {
    const cell = sheet[xlsx.utils.encode_cell({ r: row, c: column })] as xlsx.CellObject | undefined;
    if (!cell || cell.v === undefined || cell.v === null) {
      cells.push({ text: null, numeric: false });
    } else if (cell.t === "n" && typeof cell.v === "number") {
      // Already wrong in the file; rendered without an exponent only so the
      // error message names something the operator can recognise.
      cells.push({ text: Number.isFinite(cell.v) ? cell.v.toFixed(0) : null, numeric: true });
    } else {
      const text = String(cell.v).trim();
      cells.push({ text: text || null, numeric: false });
    }
  }

  return cells;
}

/**
 * A timestamp cell, ISO text with its offset (« 2025-02-01T00:00:00+01:00 »).
 * `null` for anything else, an Excel date included: RESA writes none, and it
 * would not say which zone its clock is in.
 */
export function parseResaTimestamp(cell: unknown): Date | null {
  if (typeof cell !== "string") return null;
  const date = new Date(cell);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * The energy a row holds in a column, `null` when the cell is empty. A cell that
 * is not a number throws `invalid_number`, as in an ORES file: left out, it would
 * be a reading nobody knows is missing. « 0,5 » is 0.5 (parseFloat read 0) and
 * « 12 kWh » is not 12.
 */
export function readResaValue(row: ResaRow, column: ResaColumn): number | null {
  const cell = row.cells[column.index];
  if (cell === null || cell === undefined) return null;
  const value = typeof cell === "number" ? cell : parseDecimalText(String(cell));
  if (value !== null && !Number.isFinite(value)) throw new ConsumptionFileError("invalid_number", row.line, column.header);
  return value;
}
