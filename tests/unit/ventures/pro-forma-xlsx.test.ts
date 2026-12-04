// The pro forma workbook (ADR-099): a real .xlsx package Curia's own checks accept, with every sheet, the figures in the
// currency's units, and nothing from the business's name able to break the XML.
import { describe, it, expect } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import { cleanAssumptions } from '../../../src/ventures/pro-forma/assumptions.js';
import { buildStatements } from '../../../src/ventures/pro-forma/engine.js';
import { calibrate, cleanTargets } from '../../../src/ventures/pro-forma/calibration.js';
import { proFormaWorkbook } from '../../../src/ventures/pro-forma/xlsx.js';
import { checkFile, zipEntries } from '../../../src/chat-files/file-format.js';

/** The text of one entry, read back from the local header the writer made. */
function entry(bytes: Buffer, name: string): string {
  let at = 0;
  while (at < bytes.length && bytes.readUInt32LE(at) === 0x04034b50) {
    const size = bytes.readUInt32LE(at + 18);
    const nameLength = bytes.readUInt16LE(at + 26);
    const here = bytes.subarray(at + 30, at + 30 + nameLength).toString('utf8');
    const data = bytes.subarray(at + 30 + nameLength, at + 30 + nameLength + size);
    if (here === name) return inflateRawSync(data).toString('utf8');
    at += 30 + nameLength + size;
  }
  throw new Error(`no ${name}`);
}

describe('proFormaWorkbook', () => {
  const a = cleanAssumptions({ startMonth: '2027-01', years: 3, revenue: [{ name: 'Coffee & <cake>', unitsPerMonth: 1000, unitPrice: 5 }] });
  const s = buildStatements(a);
  const c = calibrate(s, cleanTargets([{ metric: 'revenue', year: 1, value: 60000, source: 'P&L!C5' }], 3));
  const bytes = proFormaWorkbook('Moonray "Coffee" & Co', a, s, c);

  it('is a workbook Curia\'s own file checks accept, with a sheet for each statement, the assumptions and the calibration', () => {
    expect(checkFile('pro forma.xlsx', bytes)).toEqual({ name: 'pro forma.xlsx', format: 'xlsx' });
    expect(zipEntries(bytes).map(e => e.name)).toEqual(expect.arrayContaining(['[Content_Types].xml', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet5.xml']));
    expect(entry(bytes, 'xl/workbook.xml')).toMatch(/name="Profit and loss".*name="Cash flow".*name="Balance sheet".*name="Assumptions".*name="Calibration"/);
  });

  it('writes figures in the currency\'s units, years first, and escapes text', () => {
    const pl = entry(bytes, 'xl/worksheets/sheet1.xml');
    expect(pl).toContain('<t xml:space="preserve">Year 1</t>');
    expect(pl).toContain('<v>60000</v>'); // year 1 revenue: 1,000 × 5 × 12
    expect(pl).toContain('<t xml:space="preserve">2027-01</t>');
    expect(entry(bytes, 'xl/worksheets/sheet4.xml')).toContain('Moonray &quot;Coffee&quot; &amp; Co');
    expect(entry(bytes, 'xl/worksheets/sheet4.xml')).toContain('Coffee &amp; &lt;cake&gt;');
  });

  it('leaves out the calibration sheet when there is nothing to compare', () => {
    expect(entry(proFormaWorkbook('Shop', a, s, null), 'xl/workbook.xml')).not.toContain('Calibration');
  });
});
