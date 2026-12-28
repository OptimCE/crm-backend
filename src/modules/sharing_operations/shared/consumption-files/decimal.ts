/**
 * Numbers in the DSOs' consumption files, and the decimal separator that a pass
 * through Excel can strip from them.
 *
 * Text is no problem: {@link parseDecimalText} reads a comma as well as a point.
 * The damage happens when the CSV goes through a spreadsheet before reaching
 * us. ORES writes a decimal POINT, which is the THOUSANDS separator of a
 * Belgian Excel. What Excel makes of each field (checked with Excel, fr-BE):
 *
 *   0.043, 1.23     → left as text (a leading 0, or fewer than 3 digits after)
 *   1.234           → the number 1234
 *   1.2345, 12.345  → the number 12345, both of them
 *   1.333333333333  → the number 1333333333333
 *
 * The digits are all there, only the position of the point is lost, so a whole
 * number read from a numeric spreadsheet cell is a SUSPECT: it may be genuine,
 * or it may be a value whose separator went missing.
 *
 * A suspect is never guessed. {@link resolveDecimalShifts} restores it when the
 * file's own arithmetic (gross − covered = remaining, …) admits exactly one
 * reading of it, or when the caller knows how many decimals its column is
 * written with. Anything else stays unresolved, and the caller refuses the file
 * rather than store a consumption off by a power of ten.
 */

/**
 * A decimal written as text, with a comma or a point as the decimal separator.
 *
 * - Blank (or only whitespace): `null`.
 * - One separator kind: it is the decimal separator ("0,030", "0.030"). Twice
 *   or more ("1.234.567") cannot be told from a thousands grouping: `NaN`.
 * - Both kinds: the LAST one is the decimal separator and the other one groups
 *   thousands ("1.234,5" and "1,234.5" are both 1234.5).
 * - Whitespace inside (including no-break spaces) is ignored. An exponent is
 *   accepted ("1.5E-3").
 *
 * Anything else is `NaN`, never a partial read: `parseFloat("0,5")` is 0, which
 * is how a comma used to turn a reading into a silent zero.
 */
export function parseDecimalText(raw: string): number | null {
  const text = raw.replace(/[\s\u00a0\u202f]+/g, "");
  if (text === "") return null;

  const lastComma = text.lastIndexOf(",");
  const lastPoint = text.lastIndexOf(".");
  let normalised: string;
  if (lastComma >= 0 && lastPoint >= 0) {
    normalised = lastComma > lastPoint ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, "");
  } else if (lastComma >= 0) {
    if (text.indexOf(",") !== lastComma) return Number.NaN;
    normalised = text.replace(",", ".");
  } else {
    if (lastPoint >= 0 && text.indexOf(".") !== lastPoint) return Number.NaN;
    normalised = text;
  }

  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(normalised)) return Number.NaN;
  return Number(normalised);
}

/** « 1.234 » or « 12,500 »: a decimal number, or thousands. */
const DOUBTFUL_NUMBER = /^\s*[+-]?[1-9]\d{0,2}[.,]\d{3}\s*$/;

/**
 * Which separators a file writes its decimals with, from the numbers that can
 * only be read one way (« 0,5 », « 12,75 »), and the first number that this makes
 * doubtful: in a file with « 0,5 », « 1.234 » may well mean 1234. Without such a
 * contradiction {@link parseDecimalText} reads it as a decimal number.
 *
 * The same rule as the key services' (shared/decimal_text.py).
 */
export class DecimalConvention {
  private readonly proved = { ",": false, ".": false };
  private readonly doubtful: { ","?: { line: number; column: string }; "."?: { line: number; column: string } } = {};

  /** Takes a cell's text into account, once it is known to be a number. */
  observe(text: string, line: number, column: string): void {
    const comma = text.lastIndexOf(",");
    const point = text.lastIndexOf(".");
    if (comma < 0 && point < 0) return;
    const mark = comma > point ? "," : ".";
    if (comma >= 0 && point >= 0) {
      this.proved[mark] = true;
    } else if (!this.proved[mark] || !this.doubtful[mark]) {
      if (DOUBTFUL_NUMBER.test(text)) this.doubtful[mark] ??= { line, column };
      else this.proved[mark] = true;
    }
  }

  /** The first doubtful number the rest of the file contradicts. */
  contradiction(): { line: number; column: string } | undefined {
    return (this.proved[","] ? this.doubtful["."] : undefined) ?? (this.proved["."] ? this.doubtful[","] : undefined);
  }
}

/** A number as read from a file, before any separator is restored. */
export interface NumericCell {
  value: number;
  /** A non-zero whole number from a numeric spreadsheet cell: its decimal separator may have been stripped. */
  suspect: boolean;
}

/** The most decimals a stripped separator is assumed to have hidden. ORES writes up to 12. */
export const MAX_DECIMAL_SHIFT = 15;

/**
 * Largest plausible energy, in kWh, of one meter over one quarter-hour: 400 MW.
 * Only used to discard readings of a suspect that no installation can produce.
 */
export const MAX_QUARTER_HOUR_KWH = 1e5;

/** `Σ factor × value(cell) = 0`. */
export interface LinearEquation {
  terms: { cell: string; factor: number }[];
}

export interface DecimalResolution {
  /** Every cell whose value is known: the trusted ones, and the suspects resolved. */
  values: Map<string, number>;
  /** Suspects that nothing could settle. */
  unresolved: Set<string>;
  /** Suspects whose separator was restored (resolved with a shift of at least one decimal). */
  restored: Set<string>;
}

/** Equations solve with this slack, in kWh: ORES rounds its computed values to 12 decimals. */
const SOLVE_ABS_TOLERANCE = 1e-9;
const SOLVE_REL_TOLERANCE = 1e-9;

function balances(sum: number, magnitude: number): boolean {
  return Math.abs(sum) <= SOLVE_ABS_TOLERANCE + SOLVE_REL_TOLERANCE * magnitude;
}

/** The readings of a suspect, smallest shift first: value, value / 10, …, kept when plausible. */
function readingsOf(cell: NumericCell): { shift: number; value: number }[] {
  const readings: { shift: number; value: number }[] = [];
  for (let shift = 0; shift <= MAX_DECIMAL_SHIFT; shift++) {
    const value = cell.value / 10 ** shift;
    if (Math.abs(value) <= MAX_QUARTER_HOUR_KWH) readings.push({ shift, value });
  }
  return readings;
}

/**
 * Restore the stripped separators that a group of equations proves.
 *
 * Constraint propagation, repeated until nothing changes:
 * - an equation with ONE unresolved suspect fixes it when exactly one of its
 *   readings balances the equation;
 * - an equation with TWO fixes both when exactly one pair of readings does.
 *
 * Unique is the whole point. "1333333333333 − 0.03 = 1559999999999" has one
 * answer (both shifted by 12). "x − 0 = x" has as many as there are shifts, so
 * those two cells stay unresolved, and the caller decides whether it needs them.
 *
 * `knownDecimals` is the second, weaker source, used only on what the equations
 * leave open: the number of decimals the caller has established for a cell.
 * What it settles then feeds the equations again.
 *
 * @param cells - Every cell the equations name. A cell absent from the map is
 *                unknown and makes the equations that name it unusable.
 * @param knownDecimals - Decimals a cell is known to have been written with, per cell.
 */
export function resolveDecimalShifts(
  cells: ReadonlyMap<string, NumericCell>,
  equations: readonly LinearEquation[],
  knownDecimals: ReadonlyMap<string, number> = new Map(),
): DecimalResolution {
  const values = new Map<string, number>();
  const unresolved = new Set<string>();
  const restored = new Set<string>();
  const readings = new Map<string, { shift: number; value: number }[]>();

  for (const [name, cell] of cells) {
    if (!cell.suspect) {
      values.set(name, cell.value);
    } else {
      unresolved.add(name);
      readings.set(name, readingsOf(cell));
    }
  }

  const resolve = (name: string, reading: { shift: number; value: number }): void => {
    values.set(name, reading.value);
    unresolved.delete(name);
    if (reading.shift > 0) restored.add(name);
  };

  let progress = unresolved.size > 0;
  while (progress) {
    progress = false;
    for (const equation of equations) {
      if (equation.terms.some((term) => !cells.has(term.cell))) continue;
      const open = equation.terms.filter((term) => unresolved.has(term.cell));
      if (open.length === 0 || open.length > 2) continue;

      let knownSum = 0;
      let magnitude = 0;
      for (const term of equation.terms) {
        if (unresolved.has(term.cell)) continue;
        const contribution = term.factor * values.get(term.cell)!;
        knownSum += contribution;
        magnitude = Math.max(magnitude, Math.abs(contribution));
      }

      if (open.length === 1) {
        const [term] = open;
        const fits = readings.get(term.cell)!.filter((reading) => {
          const contribution = term.factor * reading.value;
          return balances(knownSum + contribution, Math.max(magnitude, Math.abs(contribution)));
        });
        if (fits.length === 1) {
          resolve(term.cell, fits[0]);
          progress = true;
        }
        continue;
      }

      const [first, second] = open;
      const pairs: [{ shift: number; value: number }, { shift: number; value: number }][] = [];
      for (const a of readings.get(first.cell)!) {
        for (const b of readings.get(second.cell)!) {
          const ca = first.factor * a.value;
          const cb = second.factor * b.value;
          if (balances(knownSum + ca + cb, Math.max(magnitude, Math.abs(ca), Math.abs(cb)))) pairs.push([a, b]);
        }
      }
      if (pairs.length === 1) {
        resolve(first.cell, pairs[0][0]);
        resolve(second.cell, pairs[0][1]);
        progress = true;
      }
    }

    if (!progress) {
      for (const name of [...unresolved]) {
        // A value below 1 keeps its separator ("0.043" stays text), so a reading
        // below 1 means the cell is not what the caller takes it for.
        const reading = readings.get(name)!.find(({ shift, value }) => shift === knownDecimals.get(name) && Math.abs(value) >= 1);
        if (reading) {
          resolve(name, reading);
          progress = true;
        }
      }
    }
  }

  return { values, unresolved, restored };
}
