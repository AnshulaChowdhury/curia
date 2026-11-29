import type { Ref } from './expense-data.js';

/**
 * A choice from a QuickBooks list. The stored choice stays visible when the list lacks it (QuickBooks unreachable, or
 * the entry removed there). `empty` names what choosing nothing means.
 */
export function QboSelect({ name, options, value, empty, disabled = false, onChange }: {
  name: string; options: Ref[]; value: Ref | null; empty: string; disabled?: boolean; onChange: (id: string | null) => void;
}) {
  const missing = value && !options.some(o => o.id === value.id) ? value : null;
  return (
    <select className="bud-input" aria-label={name} value={value?.id ?? ''} disabled={disabled}
      onChange={e => onChange(e.target.value || null)}>
      <option value="">{empty}</option>
      {missing && <option value={missing.id}>{options.length ? `${missing.name} (not in QuickBooks)` : missing.name}</option>}
      {options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
    </select>
  );
}
