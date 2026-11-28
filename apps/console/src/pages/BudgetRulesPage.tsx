// The categorisation rules as one YAML document: the choices Curia remembered, which the owner can read, change and
// delete. Saving applies them to every transaction whose category the owner has not chosen themselves.

import { useEffect, useState } from 'react';
import { RulesChat, opensByDefault } from './chat/BudgetChat.js';
import { BudgetShell, BudgetGate } from './BudgetShell.js';
import { budgetClient, type BudgetLoad } from './budget-data.js';

export type RulesClient = Pick<typeof budgetClient, 'loadRules' | 'saveRules'>;

const EXAMPLE = `rules:
  - match: { payee: "invented grocer", direction: out }
    category: Groceries
  - match: { contains: "pharmacy" }
    category: Health`;

export function RulesEditor({ client = budgetClient, version = 0, onDirty }: {
  client?: RulesClient;
  /** Changes when the rules were changed elsewhere: they are then read again. */
  version?: number;
  /** Told whether there are edits not yet saved. */
  onDirty?: (dirty: boolean) => void;
}) {
  const [load, setLoad] = useState<BudgetLoad<{ yaml: string }> | null>(null);
  const [text, setText] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void client.loadRules().then(result => {
      if (!current) return;
      setLoad(result);
      if (result.state === 'ok') { setText(result.data.yaml); setSaved(result.data.yaml); }
    });
    return () => { current = false; };
  }, [client, version]);
  const dirty = text !== saved;
  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);

  async function save() {
    setBusy(true); setError(null); setMessage(null);
    try {
      const { changed } = await client.saveRules(text);
      setSaved(text);
      setMessage(`Saved. ${changed} transaction${changed === 1 ? '' : 's'} re-categorised.`);
    } catch (err) {
      console.error('budget rules save failed', err);
      setError(err instanceof Error ? err.message : 'Could not save the rules.');
    }
    setBusy(false);
  }

  return (
    <>
      <BudgetGate load={load} />
      {load?.state === 'ok' && (
        <section className="dash-card" aria-labelledby="bud-rules-h">
          <h2 id="bud-rules-h" className="dash-card-title">Categorisation rules</h2>
          <p className="bud-hint">
            Each rule puts a merchant’s transactions in a category. “payee” matches one merchant; “contains” matches any
            merchant with those words. A rule for one merchant comes first.
          </p>
          <p className="bud-hint">
            Saving re-categorises past transactions that a rule categorised. Deleting a rule leaves its transactions
            uncategorised. Categories you chose yourself never change. Curia rewrites this text when it remembers a
            choice, so comments are not kept.
          </p>
          <textarea className="bud-input bud-rules" aria-label="Rules, as YAML" spellCheck={false} value={text} placeholder={EXAMPLE}
            onChange={e => { setText(e.target.value); setMessage(null); }} />
          {error && <p className="bud-error" role="alert">{error}</p>}
          {message && <p className="bud-ok" role="status">{message}</p>}
          <div className="bud-row">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || text === saved} onClick={() => void save()}>{busy ? 'Saving…' : 'Save rules'}</button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy || text === saved} onClick={() => { setText(saved); setError(null); }}>Undo changes</button>
          </div>
        </section>
      )}
    </>
  );
}

export default function BudgetRulesPage() {
  const [version, setVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [open, setOpen] = useState(opensByDefault);
  // The chat starts when first opened, and stays once started.
  const [started, setStarted] = useState(open);
  const show = () => { setStarted(true); setOpen(true); };
  return (
    <BudgetShell active="/budget/rules" wide>
      <div className={`bud-rules-split${open ? '' : ' is-closed'}`}>
        <div className="bud-rules-main">
          {!open && <button type="button" className="btn btn-primary btn-sm bud-chat-open" onClick={show}>Ask the budget assistant</button>}
          <RulesEditor version={version} onDirty={setDirty} />
        </div>
        {started && (
          <aside className="chat-page bud-chat" aria-label="Budget assistant" hidden={!open}>
            <RulesChat blocked={dirty ? 'Save or undo your edits to the rules first.' : null} onApplied={() => setVersion(v => v + 1)} onClose={() => setOpen(false)} />
          </aside>
        )}
      </div>
    </BudgetShell>
  );
}
