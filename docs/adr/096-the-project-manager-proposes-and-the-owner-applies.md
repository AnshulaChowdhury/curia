# ADR-096: The Project Manager proposes changes to a plan; the owner's console applies them

Date: 2026-12-02
Status: Accepted (follows ADR-078 for the budget; ADR-086 for manual-only tasks)

## Context

The owner wants an assistant that can read a business's vision, goals, rocks, tasks, issues and scorecard, and help fill
them in. Goals, rocks and issues are text the owner will read back for years, and the assistant reads them again on later
turns, so anything it could save on its own (from a bank description, a spreadsheet cell or an email) would persist and be
read as if the owner had written it.

## Decision

- A new specialist, `project-manager` (the Project Manager), ships switched off. Its capability `venturesAssistant` exposes reads (businesses, one
  business's plan, its scorecard) and one write: `propose`. It holds no store that can change a plan.
- A proposal adds goals, rocks, tasks, to-dos, issues and manual measurables to **one business**. It cannot edit, finish,
  drop or delete anything, change a vision, or touch a data source. A goal or rock can be given a `ref` so a later change in
  the same proposal goes under it.
- One proposal waits per chat for 24 hours; a new one replaces it. The chat comes from the delegation record that only
  `delegate` writes, and only a request from the owner's web chat can propose.
- A proposal is **tried out when it is made**: every change is run through the owner's own stores inside a transaction that
  is then rolled back. A card is therefore shown only for what can be applied, and every limit and check on those pages holds.
- The owner applies it from the card or by replying "yes". **Every change is made or none**: the stores run on one
  connection, their transactions turned into savepoints, committed once at the end. Anything that no longer fits (a goal
  put away, a business archived, a limit reached) refuses the whole proposal and leaves it waiting to be discarded.
- Tasks made this way are manual-only (ADR-086). One given to Curia waits until the owner asks in chat.
- Apply and discard are owner-only routes. No agent or tool can reach them.

## Consequences

- The assistant cannot fix a typo or mark a rock off track: the owner does that on the page. Edits can be added later as
  further kinds of change, each checked the same way.
- A change can name a goal or rock of the same business by id; one of another business is refused.
- Measurables pulled from a data source are not proposed yet: the assistant cannot see or set up data sources.
- What the assistant reads goes to the model provider, as with the books and budget agents.
