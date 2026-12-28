import { describe, expect, it } from "@jest/globals";
import { csvRows, decodeText, detectDelimiter, type TextRow } from "../../../src/modules/sharing_operations/shared/consumption-files/csv.js";

const rows = (text: string): TextRow[] => [...csvRows(text)];

describe("(Unit) Consumption files — CSV", () => {
  describe("decodeText", () => {
    it("reads UTF-8 and drops its BOM", () => {
      const buffer = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("Prélèvement brut", "utf8")]);
      expect(decodeText(buffer)).toBe("Prélèvement brut");
    });

    it("falls back to windows-1252 when the bytes are not UTF-8", () => {
      expect(decodeText(Buffer.from("Prélèvement brut", "latin1"))).toBe("Prélèvement brut");
    });

    it("reads UTF-16 LE with a BOM (Excel's « Unicode text »)", () => {
      const buffer = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Itération", "utf16le")]);
      expect(decodeText(buffer)).toBe("Itération");
    });
  });

  describe("detectDelimiter", () => {
    it.each([
      ["Timestamp;EAN;Itération\n2024;1;1", ";"],
      ["Timestamp,EAN,Itération\n", ","],
      ["Timestamp\tEAN\tItération\n", "\t"],
      ['"A;B",C,D\n', ","],
    ])("finds the separator of %j", (text, expected) => {
      expect(detectDelimiter(text)).toBe(expected);
    });
  });

  describe("csvRows", () => {
    it("splits a semicolon file whose decimals use a comma", () => {
      expect(rows("Timestamp;EAN;Prélèvement brut\r\n2025-03-11 22:15:00Z;541448200000000001;0,043\r\n")).toEqual([
        { cells: ["Timestamp", "EAN", "Prélèvement brut"], line: 1 },
        { cells: ["2025-03-11 22:15:00Z", "541448200000000001", "0,043"], line: 2 },
      ]);
    });

    it("reads a comma file whose decimals are quoted", () => {
      expect(rows('EAN,Prélèvement brut\n541448200000000001,"1,333333333333"\n').map((row) => row.cells)).toEqual([
        ["EAN", "Prélèvement brut"],
        ["541448200000000001", "1,333333333333"],
      ]);
    });

    it('unescapes "" inside a quoted field and keeps its line breaks', () => {
      expect(rows('a;"say ""hi""\nthere";b\nc;d').map((row) => row)).toEqual([
        { cells: ["a", 'say "hi"\nthere', "b"], line: 1 },
        { cells: ["c", "d"], line: 3 },
      ]);
    });

    it("keeps blank lines (one empty cell) so line numbers stay true, and empty trailing fields", () => {
      expect(rows("a;b\n\nc;\n")).toEqual([
        { cells: ["a", "b"], line: 1 },
        { cells: [""], line: 2 },
        { cells: ["c", ""], line: 3 },
      ]);
    });

    it("reads a last line without a line break", () => {
      expect(rows("a;b\nc;d").map((row) => row.cells)).toEqual([
        ["a", "b"],
        ["c", "d"],
      ]);
    });

    it("yields nothing for an empty file", () => {
      expect(rows("")).toEqual([]);
    });
  });
});
