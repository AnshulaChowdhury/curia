import { useState, type FormEvent } from 'react';
import type { BankPhone } from './budget-banks.js';

/** The choice of sending Plaid no number, which is what happens when none is saved. */
export const NO_NUMBER = 'none';

const describe = (p: BankPhone) => `${p.name}, number ending ${p.lastFour}`;

/** Whose saved number Plaid is to be sent. Nothing is chosen to begin with, so it is never someone else's by default. */
export function PhoneChoice({ phones, choice, disabled, onChoose, onRemove }: {
  phones: BankPhone[]; choice: string | null; disabled: boolean; onChoose: (id: string) => void; onRemove: (id: string) => void;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  return (
    <fieldset className="bud-phones" disabled={disabled}>
      <legend>Whose number should Plaid use?</legend>
      <ul>
        {phones.map(p => (
          <li key={p.id}>
            <label><input type="radio" name="bank-phone" checked={choice === p.id} onChange={() => onChoose(p.id)} /> {describe(p)}</label>
            {confirming === p.id ? (
              <span role="group" aria-label={`Delete the number for ${p.name}?`}>
                <button type="button" className="btn btn-danger btn-sm" onClick={() => { setConfirming(null); onRemove(p.id); }}>Yes, delete</button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(null)}>Keep</button>
              </span>
            ) : (
              <button type="button" className="btn btn-secondary btn-sm" aria-label={`Delete the number for ${p.name}`} onClick={() => setConfirming(p.id)}>Delete</button>
            )}
          </li>
        ))}
        <li><label><input type="radio" name="bank-phone" checked={choice === NO_NUMBER} onChange={() => onChoose(NO_NUMBER)} /> Send no number</label></li>
      </ul>
    </fieldset>
  );
}

/** Saves a number under a name; the same name again replaces its number. `onSave` resolves false when it was refused. */
export function PhoneForm({ disabled, onSave }: { disabled: boolean; onSave: (name: string, number: string) => Promise<boolean> }) {
  const [name, setName] = useState('');
  const [number, setNumber] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await onSave(name, number)) { setName(''); setNumber(''); }
  }
  return (
    <form className="bud-phone-form" onSubmit={e => void submit(e)}>
      <p className="bud-hint">Save each person's mobile number so Plaid opens with the right one. Numbers are stored encrypted. Using a saved name again replaces its number.</p>
      <div className="bud-row">
        <label>Name <input className="bud-input" type="text" value={name} maxLength={40} required autoComplete="off" onChange={e => setName(e.target.value)} /></label>
        <label>Mobile number <input className="bud-input" type="tel" value={number} maxLength={24} required autoComplete="off" onChange={e => setNumber(e.target.value)} /></label>
        <button type="submit" className="btn btn-secondary btn-sm" disabled={disabled}>Save number</button>
      </div>
    </form>
  );
}
