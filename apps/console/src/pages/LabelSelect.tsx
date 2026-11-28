// The one picker for putting a label on something: an account or a budget category carries one label at most.

import type { BudgetLabel } from './budget-utils.js';

export function LabelSelect({ labels, value, name, className, disabled, onChange }: {
  labels: BudgetLabel[]; value: string | null; className: string; disabled?: boolean;
  /** What the picker is called by assistive technology. */
  name: string;
  onChange: (labelId: string | null) => void;
}) {
  return (
    <select className={className} aria-label={name} value={value ?? ''} disabled={disabled} onChange={e => onChange(e.target.value || null)}>
      <option value="">No label</option>
      {labels.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
    </select>
  );
}
