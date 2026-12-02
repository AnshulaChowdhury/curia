// The vision as a form: core values, purpose and niche, the 10-year target, marketing strategy, the 3-year picture and
// the 1-year plan. Controlled and presentational: the page owns loading, saving and adopting. Text is rendered and
// edited as plain text only.
import { useId, type ReactNode } from 'react';
import type { CoreValue, Horizon, VisionContent } from './venture-data.js';
import { blankValue } from './venture-utils.js';

// The same limits the server enforces (src/ventures/vision-content.ts); the server stays the judge.
const MAX_CORE_VALUES = 8;
const MAX_UNIQUES = 5;
const MAX_PICTURE_LINES = 15;
const SHORT = 200;
const LONG = 2000;

interface FieldProps { label: string; value: string; onChange: (v: string) => void; disabled: boolean; max: number; rows?: number; hint?: string }

function Text({ label, value, onChange, disabled, max, rows, hint }: FieldProps) {
  const id = useId();
  const common = { id, value, disabled, maxLength: max, 'aria-describedby': hint ? `${id}-hint` : undefined, onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
  return (
    <div className="bud-field ven-field">
      <label htmlFor={id}>{label}</label>
      {rows ? <textarea className="bud-input ven-area" rows={rows} {...common} /> : <input className="bud-input" type="text" {...common} />}
      {hint && <span id={`${id}-hint`} className="bud-hint">{hint}</span>}
    </div>
  );
}

function Card({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="dash-card" aria-labelledby={id}>
      <h2 id={id} className="dash-card-title">{title}</h2>
      {hint && <p className="bud-hint">{hint}</p>}
      {children}
    </section>
  );
}

function DateField({ label, value, onChange, disabled }: { label: string; value: string; onChange: (v: string) => void; disabled: boolean }) {
  const id = useId();
  return (
    <div className="bud-field ven-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className="bud-input" type="date" value={value} disabled={disabled} onChange={e => onChange(e.target.value)} />
    </div>
  );
}

function Look({ title, hint, value, onChange, disabled, picture }: {
  title: string; hint: string; value: Horizon; onChange: (h: Horizon) => void; disabled: boolean;
  picture?: { lines: string[]; onChange: (lines: string[]) => void };
}) {
  const set = (key: keyof Horizon) => (v: string) => onChange({ ...value, [key]: v });
  return (
    <Card title={title} hint={hint}>
      <div className="ven-row">
        <DateField label="By" value={value.byDate} onChange={set('byDate')} disabled={disabled} />
        <Text label="Revenue" value={value.revenue} onChange={set('revenue')} disabled={disabled} max={SHORT} />
        <Text label="Profit" value={value.profit} onChange={set('profit')} disabled={disabled} max={SHORT} />
      </div>
      <Text label="Measurables" value={value.measurables} onChange={set('measurables')} disabled={disabled} max={LONG} rows={3} hint="The numbers you will be watching by then." />
      {picture && <Lines label="What it looks like" noun="line" lines={picture.lines} onChange={picture.onChange} disabled={disabled} max={MAX_PICTURE_LINES} />}
    </Card>
  );
}

/** A short list of single-line entries with add and remove. */
function Lines({ label, noun, lines, onChange, disabled, max }: { label: string; noun: string; lines: string[]; onChange: (l: string[]) => void; disabled: boolean; max: number }) {
  return (
    <fieldset className="ven-list">
      <legend>{label}</legend>
      {lines.map((line, i) => (
        <div key={i} className="ven-line">
          <input
            className="bud-input" type="text" value={line} disabled={disabled} maxLength={SHORT} aria-label={`${label}, ${noun} ${i + 1}`}
            onChange={e => onChange(lines.map((l, j) => (j === i ? e.target.value : l)))}
          />
          <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} aria-label={`Remove ${noun} ${i + 1} from ${label}`} onClick={() => onChange(lines.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button type="button" className="btn btn-secondary btn-sm ven-add" disabled={disabled || lines.length >= max} onClick={() => onChange([...lines, ''])}>Add a {noun}</button>
    </fieldset>
  );
}

function Values({ values, onChange, disabled }: { values: CoreValue[]; onChange: (v: CoreValue[]) => void; disabled: boolean }) {
  const change = (i: number, part: Partial<CoreValue>) => onChange(values.map((v, j) => (j === i ? { ...v, ...part } : v)));
  return (
    <div className="ven-values">
      {values.map((v, i) => (
        <div key={v.id || `new-${i}`} className="ven-value">
          <Text label={`Core value ${i + 1}`} value={v.name} onChange={name => change(i, { name })} disabled={disabled} max={80} />
          <Text label={`What ${v.name || `core value ${i + 1}`} means here`} value={v.description} onChange={description => change(i, { description })} disabled={disabled} max={400} rows={2} />
          <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => onChange(values.filter((_, j) => j !== i))}>Remove core value {i + 1}</button>
        </div>
      ))}
      <button type="button" className="btn btn-secondary btn-sm ven-add" disabled={disabled || values.length >= MAX_CORE_VALUES} onClick={() => onChange([...values, blankValue()])}>Add a core value</button>
    </div>
  );
}

export function VisionForm({ value, onChange, disabled }: { value: VisionContent; onChange: (v: VisionContent) => void; disabled: boolean }) {
  return (
    <>
      <Card title="Core values" hint="A few beliefs that decide who fits, and how the business behaves, whatever the cost.">
        <Values values={value.coreValues} onChange={coreValues => onChange({ ...value, coreValues })} disabled={disabled} />
      </Card>
      <Card title="Purpose and niche" hint="Why the business exists, and the one thing it does best.">
        <Text label="Purpose" value={value.coreFocus.purpose} onChange={purpose => onChange({ ...value, coreFocus: { ...value.coreFocus, purpose } })} disabled={disabled} max={LONG} rows={2} />
        <Text label="Niche" value={value.coreFocus.niche} onChange={niche => onChange({ ...value, coreFocus: { ...value.coreFocus, niche } })} disabled={disabled} max={LONG} rows={2} />
      </Card>
      <Card title="10-year target" hint="The big, long-range goal everything points at (your BHAG).">
        <Text label="Target" value={value.tenYearTarget.target} onChange={target => onChange({ ...value, tenYearTarget: { ...value.tenYearTarget, target } })} disabled={disabled} max={LONG} rows={3} />
        <DateField label="By" value={value.tenYearTarget.byDate} onChange={byDate => onChange({ ...value, tenYearTarget: { ...value.tenYearTarget, byDate } })} disabled={disabled} />
      </Card>
      <Card title="Marketing strategy" hint="Who you serve, and why they choose you.">
        <Text label="Target market" value={value.marketing.targetMarket} onChange={targetMarket => onChange({ ...value, marketing: { ...value.marketing, targetMarket } })} disabled={disabled} max={LONG} rows={3} />
        <Lines label="What sets you apart" noun="difference" lines={value.marketing.uniques} onChange={uniques => onChange({ ...value, marketing: { ...value.marketing, uniques } })} disabled={disabled} max={MAX_UNIQUES} />
        <Text label="Proven process" value={value.marketing.provenProcess} onChange={provenProcess => onChange({ ...value, marketing: { ...value.marketing, provenProcess } })} disabled={disabled} max={LONG} rows={3} />
        <Text label="Guarantee" value={value.marketing.guarantee} onChange={guarantee => onChange({ ...value, marketing: { ...value.marketing, guarantee } })} disabled={disabled} max={SHORT} />
      </Card>
      <Look
        title="3-year picture" hint="What is true about the business three years out." value={value.threeYear} disabled={disabled}
        onChange={h => onChange({ ...value, threeYear: { ...value.threeYear, ...h } })}
        picture={{ lines: value.threeYear.picture, onChange: picture => onChange({ ...value, threeYear: { ...value.threeYear, picture } }) }}
      />
      <Look title="1-year plan" hint="The numbers for the year ahead. The goals and rocks that get there come next." value={value.oneYear} disabled={disabled} onChange={oneYear => onChange({ ...value, oneYear })} />
    </>
  );
}
