// Reading the label inputs the budget tools share. A malformed value is refused, never ignored: ignoring it would answer
// for the whole budget as though it were for the label.

export type LabelInput = { ok: true; labels?: string[] } | { ok: false; error: string };

export function readLabels(value: unknown): LabelInput {
  if (value === undefined) return { ok: true };
  if (!Array.isArray(value) || !value.every((v): v is string => typeof v === 'string')) return { ok: false, error: 'labels must be a list of label names' };
  return { ok: true, labels: value };
}
