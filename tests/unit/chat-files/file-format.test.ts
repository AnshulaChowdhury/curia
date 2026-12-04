// What a file attached in the chat is, decided from its bytes as well as its name: a Word or Excel file must be a real
// zip with its main part and must not unpack into something enormous; a PDF must say it is one; text must be UTF-8.
import { describe, it, expect } from 'vitest';
import { ChatFileError, MAX_FILE_BYTES, checkFile, cleanName, formatOf, zipEntries } from '../../../src/chat-files/file-format.js';

interface Entry { name: string; data?: Buffer; compressed?: number; unpacked?: number; flags?: number }

/** A zip with stored (uncompressed) entries, its central directory sizes overridable to describe a bomb. */
function zip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = e.data ?? Buffer.from('x');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(e.flags ?? 0, 6);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(e.flags ?? 0, 8);
    central.writeUInt32LE(e.compressed ?? data.length, 20);
    central.writeUInt32LE(e.unpacked ?? data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const refused = (name: string, bytes: Buffer): string => {
  try {
    checkFile(name, bytes);
  } catch (err) {
    expect(err).toBeInstanceOf(ChatFileError);
    return (err as Error).message;
  }
  throw new Error('expected the file to be refused');
};

describe('formatOf and cleanName', () => {
  it('knows the five kinds by extension, in any case', () => {
    expect(['plan.DOCX', 'a.pdf', 'b.md', 'c.markdown', 'd.xlsx', 'e.csv'].map(formatOf)).toEqual(['docx', 'pdf', 'md', 'md', 'xlsx', 'csv']);
    expect(['old.doc', 'old.xls', 'noext', 'x.html'].map(formatOf)).toEqual([null, null, null, null]);
  });
  it('drops folders and control characters, and keeps the extension when shortening', () => {
    expect(cleanName('C:\\Users\\me\\Business\tplan.docx')).toBe('Business plan.docx');
    expect(cleanName('../../etc/passwd.md')).toBe('passwd.md');
    const long = cleanName(`${'a'.repeat(400)}.pdf`);
    expect([...long].length).toBe(255);
    expect(long.endsWith('.pdf')).toBe(true);
    expect(() => cleanName('  ')).toThrow(ChatFileError);
  });
});

describe('checkFile', () => {
  it('takes a Word document, an Excel workbook, a PDF and text', () => {
    expect(checkFile('Plan.docx', zip([{ name: '[Content_Types].xml' }, { name: 'word/document.xml' }]))).toEqual({ name: 'Plan.docx', format: 'docx' });
    expect(checkFile('Model.xlsx', zip([{ name: 'xl/workbook.xml' }, { name: 'xl/worksheets/sheet1.xml' }])).format).toBe('xlsx');
    expect(checkFile('plan.pdf', Buffer.from('%PDF-1.7\n...')).format).toBe('pdf');
    expect(checkFile('plan.md', Buffer.from('# Vision\nCafé — 2027')).format).toBe('md');
    expect(checkFile('kpis.csv', Buffer.from('week,revenue\n1,100\n')).format).toBe('csv');
  });

  it('refuses other kinds, empty files and files over 10 MB', () => {
    expect(refused('plan.doc', Buffer.from('x'))).toMatch(/Old \.doc/);
    expect(refused('plan.pdf', Buffer.alloc(0))).toMatch(/empty/);
    expect(() => checkFile('plan.pdf', Buffer.alloc(MAX_FILE_BYTES + 1))).toThrow(expect.objectContaining({ kind: 'too_large' }));
  });

  it('refuses a file that is not what its name says', () => {
    expect(refused('plan.pdf', Buffer.from('<html>'))).toMatch(/not a PDF/);
    expect(refused('plan.docx', Buffer.from('%PDF-1.7 not a zip at all, long enough to be read'))).toMatch(/not a Word document/);
    expect(refused('plan.docx', zip([{ name: 'xl/workbook.xml' }]))).toMatch(/not a Word document/);
    expect(refused('model.xlsx', zip([{ name: 'word/document.xml' }]))).toMatch(/not an Excel workbook/);
    expect(refused('plan.docx', Buffer.from('PK\u0003\u0004'))).toMatch(/not a Word document/);
  });

  it('refuses a zip that would unpack into something enormous, without unpacking it', () => {
    const bomb = zip([{ name: 'word/document.xml', compressed: 1000, unpacked: 200 * 1024 * 1024 }]);
    expect(refused('plan.docx', bomb)).toMatch(/unpacks to far more/);
    const many = zip([{ name: 'word/document.xml' }, ...Array.from({ length: 30 }, (_, i) => ({ name: `p${i}`, compressed: 2 * 1024 * 1024, unpacked: 2 * 1024 * 1024 }))]);
    expect(refused('plan.docx', many)).toMatch(/unpacks to far more/);
  });

  it('refuses a password-protected zip and a damaged one', () => {
    expect(refused('plan.docx', zip([{ name: 'word/document.xml', flags: 1 }]))).toMatch(/password/);
    const cut = zip([{ name: 'word/document.xml' }]).subarray(0, 40);
    expect(refused('plan.docx', cut)).toMatch(/damaged/);
  });

  it('refuses text that is not UTF-8, or holds a NUL', () => {
    expect(refused('plan.md', Buffer.from([0x23, 0x20, 0xff, 0xfe]))).toMatch(/UTF-8/);
    expect(refused('kpis.csv', Buffer.from('a,b\u0000'))).toMatch(/not plain text/);
  });
});

describe('zipEntries', () => {
  it('lists names and sizes from the central directory', () => {
    expect(zipEntries(zip([{ name: 'a.xml', data: Buffer.from('hello') }]))).toEqual([{ name: 'a.xml', compressed: 5, unpacked: 5 }]);
  });
});
