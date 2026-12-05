// xlsx.ts — a business's pro forma as an Excel workbook (ADR-099): profit and loss, cash flow and balance sheet, each
// with the years and then every month, and the assumptions and calibration beside them. Written here, never read: the
// server makes this file and parses none (ADR-097). A plain Office Open XML package in a deflated zip, numbers as
// numbers in the currency's units, text as inline strings, so any spreadsheet program opens it.

import { crc32, deflateRawSync } from 'node:zlib';
import type { PeriodLines, Statements } from './engine.js';
import type { Calibration } from './calibration.js';
import { METRIC_LABEL } from './calibration.js';
import { assumptionsForForm, type ProFormaAssumptions } from './assumptions.js';

type Cell = string | number | null;
interface Sheet { name: string; rows: Cell[][]; money: boolean }

const STATEMENTS: Array<{ name: string; lines: Array<[keyof PeriodLines, string]> }> = [
  { name: 'Profit and loss', lines: [
    ['revenue', 'Revenue'], ['cogs', 'Direct costs'], ['grossProfit', 'Gross profit'], ['payroll', 'Payroll'], ['expenses', 'Expenses'],
    ['ebitda', 'EBITDA'], ['depreciation', 'Depreciation'], ['ebit', 'Operating profit'], ['interest', 'Interest'], ['pretax', 'Profit before tax'],
    ['tax', 'Tax'], ['netIncome', 'Net income'],
  ] },
  { name: 'Cash flow', lines: [
    ['netIncome', 'Net income'], ['depreciation', 'Add back depreciation'], ['changeReceivables', 'Change in receivables'], ['changeInventory', 'Change in inventory'],
    ['changePayables', 'Change in payables'], ['operating', 'Cash from operations'], ['capex', 'Equipment and property bought'], ['investing', 'Cash from investing'],
    ['equityIn', 'Owner investment'], ['loansIn', 'Loans drawn'], ['loansRepaid', 'Loans repaid'], ['financing', 'Cash from financing'],
    ['netCash', 'Net change in cash'], ['cashStart', 'Cash at start'], ['cashEnd', 'Cash at end'],
  ] },
  { name: 'Balance sheet', lines: [
    ['cash', 'Cash'], ['receivables', 'Receivables'], ['inventory', 'Inventory'], ['fixedAssets', 'Equipment and property'], ['totalAssets', 'Total assets'],
    ['payables', 'Payables'], ['debt', 'Debt'], ['totalLiabilities', 'Total liabilities'], ['equity', 'Equity'], ['totalLiabilitiesAndEquity', 'Total liabilities and equity'],
  ] },
];

const units = (cents: number): number => cents / 100;

function statementSheets(s: Statements): Sheet[] {
  const periods = [...s.years, ...s.months];
  return STATEMENTS.map(({ name, lines }) => ({
    name, money: true,
    rows: [
      [`${name} (${s.currency})`, ...periods.map(p => p.period)],
      ...lines.map(([key, label]): Cell[] => [label, ...periods.map(p => units(p[key] as number))]),
    ],
  }));
}

/** The assumptions as label and value rows, in the units the owner wrote them. */
function assumptionRows(a: ProFormaAssumptions): Cell[][] {
  const f = assumptionsForForm(a) as Record<string, unknown>;
  const rows: Cell[][] = [['Assumption', 'Value']];
  const add = (prefix: string, v: unknown): void => {
    if (v === null || v === undefined) return;
    if (Array.isArray(v)) { v.forEach((item, i) => add(`${prefix} ${i + 1}`, item)); return; }
    if (typeof v === 'object') { for (const [k, x] of Object.entries(v as Record<string, unknown>)) add(prefix ? `${prefix} · ${k}` : k, x); return; }
    rows.push([prefix, typeof v === 'number' ? v : String(v)]);
  };
  add('', f);
  return rows;
}

function calibrationRows(c: Calibration): Cell[][] {
  return [
    ['Measure', 'Year', 'Spreadsheet', 'Model', 'Difference %', 'Matches', 'Source'],
    ...c.results.map((r): Cell[] => [METRIC_LABEL[r.metric], r.year, units(r.valueCents), units(r.modelCents), r.diffPct, r.matches ? 'yes' : 'no', r.source]),
  ];
}

const escape = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // XML 1.0 cannot carry most control characters at all.
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ');

function column(n: number): string {
  let s = '';
  for (let i = n + 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

function sheetXml(sheet: Sheet): string {
  const rows = sheet.rows.map((cells, r) => {
    const xs = cells.map((v, c) => {
      const ref = `${column(c)}${r + 1}`;
      if (v === null) return '';
      if (typeof v === 'number') return `<c r="${ref}"${sheet.money && r > 0 && c > 0 ? ' s="1"' : ''}><v>${Number.isFinite(v) ? v : 0}</v></c>`;
      return `<c r="${ref}" t="inlineStr"${r === 0 ? ' s="2"' : ''}><is><t xml:space="preserve">${escape(v)}</t></is></c>`;
    }).join('');
    return `<row r="${r + 1}">${xs}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="34" customWidth="1"/></cols><sheetData>${rows}</sheetData></worksheet>`;
}

/** A sheet name Excel accepts: no []:*?/\ and at most 31 characters. */
const sheetName = (n: string): string => n.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31);

interface Entry { name: string; data: Buffer }

/** A zip of the entries, each deflated, with the CRC and sizes Excel checks. */
export function zip(entries: Entry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const packed = deflateRawSync(e.data);
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(e.data.length, 22); local.writeUInt16LE(name.length, 26);
    parts.push(local, name, packed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(e.data.length, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

/** The pro forma as an .xlsx file. */
export function proFormaWorkbook(business: string, assumptions: ProFormaAssumptions, statements: Statements, calibration: Calibration | null): Buffer {
  const sheets: Sheet[] = [
    ...statementSheets(statements),
    { name: 'Assumptions', rows: [[`${business}: pro forma assumptions`], ...assumptionRows(assumptions)], money: false },
    ...(calibration && calibration.results.length ? [{ name: 'Calibration', rows: calibrationRows(calibration), money: false }] : []),
  ];
  const x = (s: string) => Buffer.from(s, 'utf8');
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const entries: Entry[] = [
    { name: '[Content_Types].xml', data: x(`${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`) },
    { name: '_rels/.rels', data: x(`${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`) },
    { name: 'xl/workbook.xml', data: x(`${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${escape(sheetName(s.name))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`) },
    { name: 'xl/_rels/workbook.xml.rels', data: x(`${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`) },
    // Style 1: thousands with two decimals, negatives in brackets. Style 2: bold, for headings.
    { name: 'xl/styles.xml', data: x(`${head}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00;(#,##0.00)"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`) },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: x(sheetXml(s)) })),
  ];
  return zip(entries);
}
