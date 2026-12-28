/**
 * The CSV that ORES sends, read as TEXT and nothing else.
 *
 * Hand-written on purpose: SheetJS reads a CSV by guessing which fields are
 * numbers, and that guess is exactly what turns "1,589999999999" into
 * 1589999999999. Here every field stays a string, and the caller parses the
 * numbers it expects with `parseDecimalText`.
 */

const UTF8_BOM = [0xef, 0xbb, 0xbf];
const UTF16LE_BOM = [0xff, 0xfe];

function startsWith(buffer: Uint8Array, bytes: number[]): boolean {
  return bytes.every((byte, index) => buffer[index] === byte);
}

/**
 * The file's text. UTF-8 (with or without a BOM), UTF-16 LE with a BOM (Excel's
 * "Unicode text"), and windows-1252 otherwise: a file that is not valid UTF-8
 * is decoded as the Windows code page rather than with replacement characters,
 * so "Prélèvement" keeps its accents.
 */
export function decodeText(buffer: Uint8Array): string {
  if (startsWith(buffer, UTF16LE_BOM)) return new TextDecoder("utf-16le").decode(buffer.subarray(2));
  const body = startsWith(buffer, UTF8_BOM) ? buffer.subarray(3) : buffer;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return new TextDecoder("windows-1252").decode(body);
  }
}

const DELIMITERS = [";", "\t", ","] as const;

/**
 * The field separator, read from the first non-blank line (the header): the
 * candidate that appears there most often outside quotes. Ties go to the
 * order of {@link DELIMITERS}; a comma comes last because it is also ORES's
 * decimal separator, so a comma-separated file must quote its decimals.
 */
export function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r\n|\n|\r/).find((line) => line.trim() !== "") ?? "";
  const unquoted = firstLine.replace(/"[^"]*"/g, "");
  let best: string = DELIMITERS[0];
  let bestCount = 0;
  for (const delimiter of DELIMITERS) {
    const count = unquoted.split(delimiter).length - 1;
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return best;
}

/** The comment that opens the canonical CSV (normalize.ts). */
export const CANONICAL_COMMENT = "#optimce-consumption-v1";

/**
 * Whether a row above a table is a comment: `#…` and nothing beside it. With
 * other cells filled, its `#` is the header of a first column (`#id;A;P`). The
 * canonical comment is known by its text: a spreadsheet cuts it into cells.
 */
export function isCommentRow([first, ...others]: readonly unknown[]): boolean {
  if (typeof first !== "string" || !first.startsWith("#")) return false;
  return first.startsWith(CANONICAL_COMMENT) || others.every((cell) => cell === null || cell === undefined || String(cell).trim() === "");
}

/** How many lines are looked through for a table's header: a bound, not a format. */
const MAX_LINES_ABOVE = 100;

/**
 * The field separator of the table under a file's comments, whose own text may
 * hold others. A comment line is judged by the separators that also cut the line
 * under it.
 */
export function detectTableDelimiter(text: string): string {
  const lines = firstLines(text, MAX_LINES_ABOVE);
  const cut = (line: string, delimiter: string): string[] => csvRows(line, delimiter).next().value?.cells ?? [];
  const header = lines.find((line, index) => {
    const under = lines[index + 1] ?? "";
    const shared = DELIMITERS.filter((delimiter) => cut(under, delimiter).length > 1);
    return !(shared.length > 0 ? shared : [DELIMITERS[0]]).every((delimiter) => isCommentRow(cut(line, delimiter)));
  });
  return detectDelimiter(header ?? "");
}

/** The first non-blank lines, without cutting the whole text up. */
function firstLines(text: string, count: number): string[] {
  const lines: string[] = [];
  const line = /[^\r\n]+/g;
  for (let match = line.exec(text); match && lines.length < count; match = line.exec(text)) {
    if (match[0].trim() !== "") lines.push(match[0]);
  }
  return lines;
}

/** One record of the file, with the 1-based line it starts on. */
export interface TextRow {
  cells: string[];
  line: number;
}

/**
 * The records of a CSV, one at a time so that a month of quarter-hours is never
 * held twice in memory. RFC 4180 quoting (`"a;b"`, `""` for a quote), any line
 * ending. Blank lines come out as one empty cell, so line numbers stay true.
 */
export function* csvRows(text: string, delimiter: string = detectDelimiter(text)): Generator<TextRow> {
  const length = text.length;
  let cells: string[] = [];
  let line = 1;
  let recordLine = 1;
  let i = 0;

  // Fields are sliced out of the text, not built a character at a time: a
  // month of quarter-hours is tens of megabytes.
  while (i < length) {
    let field: string;
    if (text[i] === '"') {
      const parts: string[] = [];
      let start = i + 1;
      let j = start;
      for (;;) {
        const quote = text.indexOf('"', j);
        if (quote < 0) {
          // Unterminated quote: the rest of the file is the field.
          parts.push(text.slice(start));
          j = length;
          break;
        }
        if (text[quote + 1] === '"') {
          parts.push(text.slice(start, quote + 1));
          start = j = quote + 2;
          continue;
        }
        parts.push(text.slice(start, quote));
        j = quote + 1;
        break;
      }
      field = parts.join("");
      line += (field.match(/\r\n|\r|\n/g) ?? []).length;
      // Anything between the closing quote and the next separator is kept.
      let k = j;
      while (k < length && text[k] !== delimiter && text[k] !== "\n" && text[k] !== "\r") k++;
      field += text.slice(j, k);
      i = k;
    } else {
      let k = i;
      while (k < length && text[k] !== delimiter && text[k] !== "\n" && text[k] !== "\r") k++;
      field = text.slice(i, k);
      i = k;
    }
    cells.push(field);

    if (i >= length) break;
    if (text[i] === delimiter) {
      i++;
      if (i >= length) cells.push("");
      continue;
    }
    // End of record.
    i += text[i] === "\r" && text[i + 1] === "\n" ? 2 : 1;
    yield { cells, line: recordLine };
    cells = [];
    line++;
    recordLine = line;
  }
  if (cells.length > 0) yield { cells, line: recordLine };
}
