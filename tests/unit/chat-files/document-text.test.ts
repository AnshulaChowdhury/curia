// An attached document's text as an agent will read it: cleaned the same way whatever read it, secrets removed, refused
// rather than cut when too long, and a PDF's pages marked so a figure can be traced to its page.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { MAX_TEXT_CHARACTERS, cleanText, markdownText, pageMarker, pdfText } from '../../../src/chat-files/document-text.js';
import { ChatFileError } from '../../../src/chat-files/file-format.js';

/** A two-page PDF with real text on each page, its cross-reference offsets computed. */
function twoPagePdf(): Buffer {
  const line = (text: string) => `BT /F1 10 Tf 40 700 Td (${text}) Tj ET`;
  const page1 = line('Moonray business plan. Vision: coffee for every street. Core values: care, craft, candour. Year one revenue target is two point four million dollars, with three new sites.');
  const page2 = line('Rocks for the first quarter: sign the second lease, hire a head roaster, launch the subscription service. Issues: rent is rising and green coffee prices are volatile.');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    `<< /Length ${page1.length} >>\nstream\n${page1}\nendstream`,
    `<< /Length ${page2.length} >>\nstream\n${page2}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => { offsets.push(body.length); body += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

const fixture = (name: string) => fs.readFile(path.join(import.meta.dirname, '../../../skills/file-parse/__fixtures__', name));
const logger = { warn: vi.fn() };

describe('cleanText', () => {
  it('keeps line breaks, turns other control characters into spaces, and trims', () => {
    expect(cleanText('  # Vision\r\nWe\u0007 sell\tcoffee  \n\n\n\n\nThe end  ')).toBe('# Vision\nWe  sell\tcoffee\n\n\nThe end');
  });
  it('removes anything shaped like a key or token', () => {
    // Built at run time, so no key-shaped literal sits in the repository for secret scanners to flag.
    const key = ['sk', 'live', '51H8xQ2LkdjfQWERTYuiopASDFghjk1234567890'].join('_');
    const text = cleanText(`Stripe key: ${key} for payments`);
    expect(text).not.toContain(key);
    expect(text).toContain('for payments');
  });
  it('refuses empty text, and text too long to read in one go rather than cutting it', () => {
    expect(() => cleanText(' \n\t ')).toThrow(ChatFileError);
    expect(() => cleanText('a'.repeat(MAX_TEXT_CHARACTERS + 1))).toThrow(expect.objectContaining({ kind: 'too_large' }));
    expect(cleanText('é'.repeat(MAX_TEXT_CHARACTERS))).toHaveLength(MAX_TEXT_CHARACTERS);
  });
  it('reads Markdown as UTF-8', () => {
    expect(markdownText(Buffer.from('# Café plan\n- Rock: open a second site'))).toBe('# Café plan\n- Rock: open a second site');
  });
});

describe('pdfText', () => {
  it('refuses a scanned PDF with no text layer', async () => {
    await expect(pdfText(await fixture('no-text-layer.pdf'), logger)).rejects.toThrow(/looks scanned/);
  });
  it('refuses a file that is not a readable PDF', async () => {
    await expect(pdfText(Buffer.from('%PDF-1.7 broken'), logger)).rejects.toThrow(ChatFileError);
  });
  it('marks each page of a PDF with its number', async () => {
    const read = await pdfText(twoPagePdf(), logger);
    expect(read.pages).toBe(2);
    expect(read.text.startsWith(`${pageMarker(1)}\n`)).toBe(true);
    expect(read.text).toContain(`${pageMarker(2)}\n`);
    expect(read.text).toContain('Year one revenue');
  });
});
