# ADR-085: Projects are ongoing businesses, each with a versioned vision

Date: 2026-12-01
Status: Accepted

## Context

The owner runs several businesses under their own trade names, some inside others, and wants to run each one on a single
operating system: a vision, goals, 90-day priorities, a weekly scorecard and the tasks under them. None of it ends: a
business has no finish date. Curia has nothing like this. Its "projects" are parent tasks with subtasks (spec 19), a
`project` node type in the knowledge graph, and `/projects/` document folders, none with a vision or any idea of a
business.

Alternatives:

- **Model a business as a parent task.** Tasks have an owner and a due date, finish, and cancel their children when they
  close. A business would be closed by its own last task, and Curia-owned tasks are picked up and worked on their own.
- **Use knowledge graph nodes and working documents.** The graph is Curia's own memory, written by agents; a document has
  no schema and an agent can overwrite it. The owner's operating plan needs fixed fields, versions and owner-only edits.
- **Own tables, owner-only.** More to build, and each part says what it is.

## Decision

- **Own tables under the name `venture_*`** (code in `src/ventures/`, API at `/api/ventures`), because "project" already
  means three other things here. The page is called **Projects**, at `/projects`, in the main navigation.
- **`venture_nodes`** holds the businesses. They nest (a company holds groups and businesses) up to four levels, at most
  200 in all. A business has no start or end: it is **archived**, never finished or deleted, and only when nothing live
  is under it. Two live siblings cannot share a name. Every move takes one advisory lock, so two requests cannot make a
  loop or a tree too deep.
- **`venture_vision_versions`** holds each business's vision as numbered versions: at most one draft being written, one
  current (adopted) version, and the rest as history. The vision is fixed fields (core values, purpose and niche, the
  10-year target, marketing strategy, the 3-year picture, the 1-year plan), plain text, cleaned and size-limited by one
  function (`cleanVision`), with anything shaped like a secret removed (ADR-070). Adopting makes the draft current and
  keeps the version before it; an adopted version never changes, in the store and again in a database trigger.
- **Saves carry a revision**, so a second editor (the console in another tab, later an applied proposal) is told the draft
  moved on instead of overwriting it.
- **Owner-only, session auth.** No agent or tool can read or change any of it in this step. Goals, rocks, tasks, issues,
  the scorecard and an assistant that proposes changes come as later steps; each is its own decision.

## Consequences

- A business is a first-class record the later steps can hang goals, 90-day priorities, tasks and numbers on, without
  closing or cancelling anything when a quarter ends.
- The vision's shape is fixed in code and in the console form; adding a field means changing both. Stored content from an
  older shape is cleaned the next time it is saved.
- The repository is public, so no business name or figure is seeded or written in docs and tests: businesses are created in
  the console.
- Moving a business between parents is allowed but its vision history stays with it; nothing rolls up across the tree yet.
