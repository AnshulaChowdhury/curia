// What the assistant proposes to change in the categorisation rules, drawn from what the server stored, not from what
// the assistant said. Nothing changes until the owner presses Apply or replies "yes".

import type { RuleChange, RuleProposal } from './rule-proposal-client.js';

const WHAT: Record<RuleChange['action'], string> = { add: 'New', change: 'Change', remove: 'Remove' };

export function ruleText({ match }: RuleChange): string {
  const who = match.payee !== undefined ? `Merchant “${match.payee}”` : `Merchants containing “${match.contains}”`;
  return `${who}${match.direction ? `, money ${match.direction}` : ''}`;
}

export function RuleProposalCard({ proposal, outcome, error, busy, blocked = null, onApply, onDiscard, onDismiss }: {
  proposal: RuleProposal | null; outcome: string | null; error: string | null; busy: boolean;
  /** Why applying has to wait, such as unsaved edits on screen. */
  blocked?: string | null;
  onApply: () => void; onDiscard: () => void; onDismiss: () => void;
}) {
  if (!proposal) {
    if (!outcome && !error) return null;
    return (
      <div className="chat-proposal" role="status">
        {outcome && <span>{outcome} <a href="/budget/rules">Open Rules</a></span>}
        {error && <span className="bud-error">{error}</span>}
        <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss}>Close</button>
      </div>
    );
  }
  return (
    <section className="chat-proposal is-waiting" aria-labelledby="rule-proposal-h">
      <h2 id="rule-proposal-h" className="dash-card-title">Proposed rule changes: {proposal.changes.length}</h2>
      <p className="bud-hint">Nothing has changed yet. Reply “yes” or press Apply.</p>
      <ul className="bud-rule-changes">
        {proposal.changes.map(c => (
          <li key={`${ruleText(c)} ${c.action}`}>
            <strong>{WHAT[c.action]}</strong> {ruleText(c)}
            {c.category === null ? <> no longer goes to {c.was}</> : <> → <strong>{c.category}</strong>{c.was ? ` (was ${c.was})` : ''}</>}
            <span className="bud-hint"> · {c.affects} transaction{c.affects === 1 ? '' : 's'}</span>
          </li>
        ))}
      </ul>
      {blocked && <p className="bud-error" role="alert">{blocked}</p>}
      {error && <p className="bud-error" role="alert">{error}</p>}
      <div className="bud-row">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || blocked !== null} onClick={onApply}>{busy ? 'Working…' : 'Apply'}</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onDiscard}>Discard</button>
      </div>
    </section>
  );
}
