// The messages between the sheet page and the sandboxed converter frame. The frame sends 'ready' with one end of a
// MessageChannel; everything else travels over that channel.

export const CONVERTER_PATH = '/budget/convert-frame';

export type ToConverter = { kind: 'convert'; name: string; bytes: ArrayBuffer };
export type FromConverter =
  | { kind: 'ready' }
  | { kind: 'done'; workbook: unknown }
  /** A Word document's text, headings and lists kept as plain-text markers. */
  | { kind: 'document'; text: string }
  | { kind: 'failed'; message: string };
