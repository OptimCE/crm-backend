# ORES fixtures

One day of a made-up energy sharing, in the two files ORES sends every month. The
EANs are those of sharing operation 2 of `tests/sql/init.sql`; every figure is
synthetic. The day is 30 March 2025, which has 23 hours (92 quarter-hours). One
household charges a car at night and one customer is a bakery, so consumptions
of 1 kWh and more per quarter-hour occur, shared or not.

| File | What it is |
| --- | --- |
| `ores-consommation-20250330.csv` | As ORES sends it: `;`, decimal point, UTF-8 |
| `ores-consommation-20250330-excel.xlsx` | The same, opened and saved by a Belgian Excel: 240 values of 1 or more lost their decimal point |
| `ores-production-20250330.csv` | Decimal comma, windows-1252 |
| `ores-production-20250330-excel.xlsx` | Damaged by Excel beyond repair: must be refused |
| `ores-20250330.expected.json` | What an import must store, computed by the generator |

Written by `resa-test-fixtures/generate_ores_files.py --day 30 --seed 16` (kept next to this
repository, like the RESA generator). Its Excel step was compared with Excel
itself, cell by cell.
