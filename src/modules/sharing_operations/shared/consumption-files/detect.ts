import * as xlsx from "xlsx";
import { csvRows, decodeText, detectTableDelimiter } from "./csv.js";
import type { TableRow } from "./ores.js";
import { RESA_SHEETS } from "./resa.js";

/**
 * What an uploaded consumption file is, judged by its content (never by its
 * name or MIME type, which the browser makes up):
 * - `resa`: a workbook with RESA's « Brut Rep » sheet, returned parsed;
 * - `table`: anything else, as rows to be read as an ORES file (or, when the file
 *   is only normalised, as a generic table). A workbook gives its first sheet;
 *   any other file is read as CSV text.
 */
export type ConsumptionSource = { type: "resa"; workbook: xlsx.WorkBook } | { type: "table"; rows: Iterable<TableRow> };

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** An .xlsx (a ZIP) or a legacy .xls (an OLE compound file). */
export function isWorkbook(buffer: Uint8Array): boolean {
  const starts = (bytes: number[]): boolean => bytes.every((byte, index) => buffer[index] === byte);
  return starts(ZIP_SIGNATURE) || starts(OLE_SIGNATURE);
}

/**
 * Open an uploaded consumption file.
 *
 * Workbooks are opened twice, cheaply: once for the sheet names only, then for
 * the sheets actually read. Without the formatted text of the cells (`.w`):
 * nothing reads it, and formatting tens of thousands of cells costs a quarter
 * to a third of the parse.
 *
 * @param resaSheets - The sheets to parse of a RESA workbook; each costs as much.
 */
export function openConsumptionFile(buffer: Buffer, resaSheets: readonly string[] = RESA_SHEETS): ConsumptionSource {
  if (!isWorkbook(buffer)) {
    const text = decodeText(buffer);
    return { type: "table", rows: csvRows(text, detectTableDelimiter(text)) };
  }

  const { SheetNames } = xlsx.read(buffer, { type: "buffer", bookSheets: true });
  if (SheetNames.includes(RESA_SHEETS[0])) {
    const workbook = xlsx.read(buffer, { type: "buffer", sheets: [...resaSheets], cellText: false, cellHTML: false });
    return { type: "resa", workbook };
  }

  const first = SheetNames[0];
  if (!first) return { type: "table", rows: [] };
  const workbook = xlsx.read(buffer, { type: "buffer", sheets: [first], dense: true, cellText: false, cellHTML: false });
  const sheet = workbook.Sheets[first];
  const ref = sheet?.["!ref"];
  if (!sheet || !ref) return { type: "table", rows: [] };

  // raw: numbers stay numbers (a stripped separator is recognised by its type),
  // text stays text. blankrows keeps the indices aligned with sheet rows.
  const records = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null, blankrows: true });
  const firstRow = xlsx.utils.decode_range(ref).s.r;
  return { type: "table", rows: records.map((cells, index) => ({ cells, line: firstRow + index + 1 })) };
}
