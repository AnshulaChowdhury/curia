# ADR-097: A business plan attached in chat is read, proposed by the Project Manager, and applied only by the owner

Date: 2026-12-04
Status: Accepted (extends ADR-096; plan: docs/wip/2026-12-04-projects-business-plan-import.md)

## Context

The owner wants to set a business up from its business plan and pro forma: attach them in the web chat and have the
Project Manager (ADR-096) fill in the vision, goals, rocks, scorecard and issues. Three things make this harder than the
proposals ADR-096 already allows:

- The files come from outside. They are parsed somewhere, and their contents are read by a model that can propose
  changes.
- A plan and its pro forma often disagree (the plan says $3M in year 1, the model $2.4M). Any rule that picks one —
  numbers from the pro forma, the newer file — is a guess the owner did not make.
- The owner wants the files kept with the business, so they can be found again.

Considered and rejected: a separate import pipeline with its own model call and review screen (it would duplicate the
proposal card and its all-or-nothing apply); letting the pro forma win on figures (an assumption the owner explicitly
refused); parsing every format on the server (the bytes are untrusted; Word files can be read in the console's sandboxed
converter frame, as spreadsheets already are).

## Decision

- **Files.** A file attached in the web chat (`.docx`, `.pdf`, `.md`, `.xlsx`, `.csv`, 10 MB, four per chat, one
  spreadsheet) is kept, bytes and all, in `chat_files`, checked by its bytes as well as its name (a Word or Excel file's
  zip directory is read, never inflated, and refused if it would unpack past 50 MB or 100×). A Word file's text is read
  in the sandboxed converter frame; a PDF's on the server with pdf-parse (already used by `file-parse`; pdf.js could not
  be shown to run in the frame's sandbox); a spreadsheet's cells go to the budget sheet store as before. Text is cleaned
  and has secrets removed before it is stored; too long is refused, never cut. A file never filed to a business is
  deleted after 7 days.
- **Reading.** The Project Manager reads only the files attached to the chat the request came from (taken from the
  delegation record, never from the model), through `plan-document-read` and `plan-sheet-read`. File text passes the
  inbound injection scanner, and is labelled as data.
- **Proposing.** `ventures-propose` gains one kind of change, `vision`, which lands only as a **draft** (filling empty
  fields, or replacing named sections) and is never adopted. A proposal may hold 60 changes. A figure carries its
  `source`; a weekly figure worked out from a monthly or yearly one carries `derived`.
- **Disagreements.** Where the files disagree, the change carries `choices` (one per file, with its source) and **no
  value**. Code refuses a change with both, and refuses to apply a proposal while any choice is unsettled, unless the
  owner unticks it. The agent's instructions say to ask first and never to say which value it thinks is right.
- **Filing.** Applying the proposal files its source files to the business (`venture_files`) in the same transaction.
  Issues it creates are marked `source = 'import'`.

## Consequences

- A plan and pro forma become a reviewable card in one chat turn, and nothing reaches the plan without the owner's yes.
- The owner, not a rule, settles every disagreement; a proposal with open questions cannot be applied by accident.
- File bytes now live in Postgres (`bytea`), so backups grow with them; unfiled files expire after 7 days to bound it.
- Scanned PDFs are refused (no OCR), as are `.doc` and `.xls`.
- Proposing edits to existing goals or rocks, and reading a business's filed files outside an import, are left for later.
