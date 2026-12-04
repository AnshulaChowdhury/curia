# ADR-098: A personal project keeps a scorecard, issues, to-dos and files, and stands on its own

Date: 2026-12-04
Status: Accepted (extends ADR-085; uses ADR-087, ADR-088, ADR-089, ADR-090, ADR-096)

## Context

Projects were built for businesses: a vision, yearly goals, quarterly rocks, a weekly meeting, a scorecard, issues and
to-dos (ADR-085 to ADR-091). The owner also wants to track personal projects (fitness, a house move, a side interest)
with the parts that make sense for one person: numbers watched weekly, problems to work through, things to do, and the
files that go with them. A
vision, rocks and a leadership meeting are noise there.

Considered: a separate kind of record with its own tables (it would duplicate the scorecard, issues and to-dos, which
already work per node); hiding tabs in the console only (the server, the Project Manager and old links would still
accept a vision or rocks).

## Decision

- `venture_nodes.kind` gains **`personal`**. A personal project is a node like any other, so its scorecard, issues and
  to-dos use the existing stores unchanged.
- **The stores refuse what it does not keep.** Writing a vision, a goal, a rock or a meeting on a personal project is
  refused in the shared node transaction (`inLiveNode`) and the vision store, with a message that says what it keeps.
  The Project Manager's proposals go through the same stores, so it cannot add them either.
- **It stands on its own:** a personal project has no parent (also a database check) and holds no other project.
- **Changing kind hides nothing.** A business becomes personal only while it has no vision, goals, rocks, meetings or
  projects under it; a personal project can always become a business.
- **The console** shows a personal project's Scorecard, Issues, To-dos and Files tabs only, opens it on its scorecard, and
  explains on any other tab's address that a personal project does not keep it.

## Consequences

- One code path serves businesses and personal projects; a personal project gains any scorecard, issue or to-do feature
  for free.
- Turning a business with a plan into a personal project means making a new one: refusing is safer than hiding records.
- A personal project keeps files too (its Files tab), the same store and checks as a business's.
