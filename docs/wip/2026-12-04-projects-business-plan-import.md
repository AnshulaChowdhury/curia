# Projects: import a business plan through chat — implementation plan

> **As built (2026-12-04).** `main` moved twice while this was planned, so the numbers below are superseded: the Project
> Manager is migration **160** / **ADR-096**, chat files are migration **161**, the import is migration **162** /
> **ADR-097**. The pdf.js spike was skipped in favour of the documented fallback: PDF text is read on the server with
> `pdf-parse`; Word files are read in the sandboxed frame with `mammoth`. Proposals made from files carry `choices`
> where the files disagree, and cannot be applied until each is settled.

**What the owner does.** In the web chat, the owner attaches a business plan (`.docx`, `.pdf` or `.md`) and,
usually, its **pro forma** (an `.xlsx`/`.csv` financial model, or sometimes a PDF), then says something like "set up
Moonray Ventures from these". The plan supplies the words: vision, goals, rocks, risks. The pro forma supplies the
numbers: revenue and profit by year, KPIs and targets. The PM reads both together (§3.3). **Where they disagree, the
PM asks and the owner decides.** The original files are then kept under the business's **Files** tab in Projects
(§4a). The EA (coordinator) hands it to the **Project Manager** agent.
The PM reads the document and proposes the business's **Vision, Goals, Scorecard, Rocks and Issues** as one proposal,
shown as a card in the chat. The owner reviews it there: unticks items, edits them inline, or asks the PM to change
something in plain words. The owner then replies "yes" or presses **Apply**, and only then does anything change.

**What it builds on.**

| Existing piece | Where | Reused for |
|---|---|---|
| Chat attach (#107): a file attached in chat is converted in a sandboxed frame, stored against the conversation, and read by an agent through a paged tool (`budget-sheet-read`) | `apps/console/src/sheets/*`, `useChatSheet.ts`, migration 135 | The upload path. It is extended to take documents, not only spreadsheets. |
| The Projects assistant: `ventures` agent and `skills/ventures/` bundle, `ventures-propose`, one transactional proposal per chat, `VentureProposalCard`, apply by "yes" (drafted as ADR-093, to become ADR-095; **uncommitted**, in `.worktrees/safer-cleanup`) | `agents/ventures.yaml`, `src/ventures/assistant/*` | Becomes the Project Manager. It already proposes goals, rocks, tasks, to-dos, issues and measurables and applies them all-or-nothing. |
| Delegation origin (`delegationOriginConversationId`) | `src/agents/delegated-task-context.js` | Lets the PM find the chat, and so the attached document, it was delegated from. |

---

## 0. Before any of this: land the Projects assistant

> Numbers below were free on `origin/main` at `61df2a196` (4 Dec 2026). `main` is moving fast, so re-check
> `ls src/db/migrations | sort` and `ls docs/adr` at each rebase and renumber again if needed.

The assistant work is uncommitted, and two of its numbers are **already taken on `origin/main`**:

- `157_venture_proposals.sql` collides with `157_budget_transaction_splits.sql` (and 158 is now taken too). Renumber
  it to **159**.
- ADR-093 (projects assistant) collides with ADR-093 (split transactions), and 094 is taken too. Renumber it to
  **095**. Update its
  references in `docs/adr/README.md`, `src/skills/types.ts`, `config/registry-defaults.yaml`, the agent YAML and the
  skill files.

Rebase onto `origin/main`, run `ls src/db/migrations | sort` and check every prefix is unique, then ship it as its own
PR. The plan below assumes it has landed, and makes the rename in §1 part of that same PR, because nothing depends on
the name yet.

---

## 1. The Project Manager agent

**Decision: the `ventures` specialist becomes `project-manager`; there is no second agent.** Two agents that both
read and propose to the same plans would compete for the EA's delegation and duplicate the proposal tools. Renaming
now is cheap because nothing has shipped.

- `agents/ventures.yaml` → `agents/project-manager.yaml`, `name: project-manager`, version `0.2.0` (new capability).
- The `ventures` skill bundle keeps its name. It describes the data, not the agent. Update `allowed_callers` to
  `project-manager` in every `tool.json` of the bundle, and in the reference in `config/registry-defaults.yaml`.
- Update the agent's entry in `tests/unit/agents/prompt-budget.test.ts` and `src/agents/unbacked-claim.ts`, which
  already keeps the EA from claiming a proposal was applied.
- `delegate_when`: "Principal's businesses: vision, goals, rocks, tasks, issues, scorecard — **including setting a
  business up from a business plan the principal attached in chat.**"
- `expected_duration_seconds: 240` and `error_budget.max_turns: 16`. An import reads several pages, then the overview,
  then proposes.
- Still **principal-only, web-chat-only for proposing, and off by default** (opt-in through
  `config/registry-defaults.yaml`, as ADR-095 set).

**Placement of the new behaviour (ADR-046).** Very little goes in the always-on prompt, which stays within its prompt
budget:

- *Always-on prompt:* one line: "If the principal attached a business plan, follow the plan-import steps in
  `plan-document-read`."
- *Tool description of `plan-document-read`:* the import playbook, which is loaded only when the tool is in play
  (§3.2).
- *Code enforcement* for everything that can be checked in code: limits, quarters, duplicates, vision-only-as-draft
  (§4).

The EA (`coordinator.yaml`) needs **no prompt change** beyond what the PM's `delegate_when` already gives it. Check
this with a scenario case (§8) before adding anything.

---

## 2. Upload: extend chat attach to documents

### 2.1 Console

- `convert-client.ts`: `fileProblem()` also accepts `.docx`, `.pdf` and `.md`, with a 10 MB limit for documents (2 MB
  stays the limit for spreadsheets). The error text names all five types.
- **`convert-frame.ts`** (the sandboxed, no-network converter frame) gains a document branch that returns
  `{ kind: 'document', format, text, pages? }`:
  - `.md`: `TextDecoder('utf-8', { fatal: true })`.
  - `.docx`: `mammoth.convertToHtml` (browser build), then headings and lists become Markdown-ish text, so that
    "Core Values" and "Rocks" headings survive for the PM.
  - `.pdf`: `pdfjs-dist` text content, page by page. **Risk:** pdf.js wants a Web Worker, and the frame has an opaque
    origin. Run it with the fake worker (`GlobalWorkerOptions.workerSrc` unset, `disableWorker`/`isEvalSupported:
    false`) inside the frame. Spike this first. If it can't run cleanly in the sandbox, fall back to server-side
    `pdf-parse` (already a dependency) for PDF only: the bytes go to the server and are parsed in memory, never stored.
  - This keeps third-party parsers of untrusted files **out of the server and away from the console's origin**, the
    same reasoning as the spreadsheet converter.
- `protocol.ts`: add the document result to `FromConverter` as a discriminated union.
- `useChatSheet.ts` → a general **`useChatAttachment.ts`**: a spreadsheet goes to the sheet store as today; a
  document goes to the document store (§2.2). The bar above the composer shows "📄 business-plan.pdf · 38 pages ·
  Detach" for a document.
- **More than one file per chat.** The attach control takes several files at once (`multiple`). A chat can hold
  **one spreadsheet** (the existing rule; an `.xlsx`/`.csv` pro forma uses this unchanged path, and shows in the grid
  beside the chat so the owner can see what the PM is reading) **and up to three documents** (plan, a PDF pro forma,
  an appendix). The bar lists each file with its own Detach.
- **Attaching does not send a message.** The owner then writes their request. The chat message carries a one-line
  marker, `[Attached: business-plan.pdf, pro-forma-2027.xlsx]`, so the EA knows what is there without seeing the
  contents.

### 2.2 Server: the originals are kept, and filed to the business (migration **160**)

The owner wants the uploaded files reachable later from Projects, so **the original bytes are now uploaded and
kept**. Parsing still happens only in the sandboxed frame: the server stores the bytes and the frame's cleaned output,
and never parses the files itself (apart from the PDF fallback). Bytes go in Postgres as `bytea`, as the Books uploads
already do (migration 113), so database backups cover them. They sit in their own tables so that listing a business's
files never loads them.

```sql
-- A file attached in a web chat, waiting to be filed to a business. Unfiled files are deleted after 7 days.
CREATE TABLE chat_files (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  text NOT NULL CHECK (char_length(conversation_id) BETWEEN 1 AND 200),
  filename         text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255),
  format           text NOT NULL CHECK (format IN ('docx', 'pdf', 'md', 'xlsx', 'csv')),
  bytes            bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 10485760),
  sha256           text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- The frame's cleaned text, for a document. A spreadsheet's contents live in budget_sheets (sheet_id).
  text             text CHECK (text IS NULL OR char_length(text) BETWEEN 1 AND 200000),
  pages            integer CHECK (pages IS NULL OR pages >= 1),
  sheet_id         uuid REFERENCES budget_sheets (id) ON DELETE SET NULL,
  status           text NOT NULL DEFAULT 'attached' CHECK (status IN ('attached', 'detached', 'filed')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL DEFAULT now() + interval '7 days',
  CHECK ((format IN ('xlsx', 'csv')) = (text IS NULL))
);
CREATE INDEX chat_files_conversation_idx ON chat_files (conversation_id) WHERE status = 'attached';

-- A business's own files: business plans, pro formas and the like. Kept until the owner archives them.
CREATE TABLE venture_files (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id             uuid NOT NULL REFERENCES venture_nodes (id) ON DELETE CASCADE,
  filename            text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255),
  format              text NOT NULL CHECK (format IN ('docx', 'pdf', 'md', 'xlsx', 'csv')),
  kind                text NOT NULL DEFAULT 'other' CHECK (kind IN ('business_plan', 'pro_forma', 'other')),
  bytes               bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 10485760),
  sha256              text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  text                text,
  uploaded_from       text NOT NULL CHECK (uploaded_from IN ('chat', 'projects')),
  -- The proposal it was filed with, if any, so a figure's source can link back to the file.
  proposal_id         uuid REFERENCES venture_proposals (id) ON DELETE SET NULL,
  archived_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX venture_files_node_idx ON venture_files (node_id, created_at DESC) WHERE archived_at IS NULL;
-- The same file is not filed twice to one business.
CREATE UNIQUE INDEX venture_files_dedupe_idx ON venture_files (node_id, sha256) WHERE archived_at IS NULL;
```

**Attaching in chat.** The browser sends the original bytes to `POST /api/chat/files?conversationId=&name=` as
`application/octet-stream`, the same raw-body pattern as `/api/books/uploads` (10 MB limit). It then sends the
frame's output to `PUT /api/chat/files/:id/content`: text for a document, or the existing budget-sheet create for a
spreadsheet, linked by `sheet_id`.

- **Limits per chat:** at most four attached files, and at most one spreadsheet (the existing grid rule). The store
  enforces this under a row lock.
- **Checks on the server:** the extension must match the magic bytes (`%PDF-`; a zip containing
  `word/document.xml` for docx or `xl/workbook.xml` for xlsx; valid UTF-8 for md and csv), with the zip-bomb guard
  on the central directory. The server only stores the bytes; it never parses them.
- **The text is cleaned on the server:** control characters become spaces, secrets are redacted (ADR-070), and text
  over 200k characters is refused, not truncated. A PDF with under about 200 characters gives "this PDF looks scanned
  — it has no text layer".

**Filing to the business.** Files are filed when the business is certain, not when the PM guesses:

- On **Apply**, the chat files the proposal names (`sourceFileIds`) are copied into `venture_files` for the
  proposal's business, inside the same transaction, with `kind` taken from the proposal (the PM labels each file
  `business_plan`, `pro_forma` or `other`; the owner can change it on the card). They are then marked `filed`.
- The card also has **"Save the files only"**, which files them without applying the changes. That way the owner can
  keep the files even when discarding or postponing the proposal.
- A file whose bytes already sit in that business (same `sha256`) is not stored twice. The card says "already in
  Files".
- **Retention:** unfiled chat files are deleted 7 days after upload by a startup and daily sweep. Filed files are
  kept until the owner archives them. That is a deliberate change from "bytes never stored", recorded in ADR-096.

---

## 3. The PM's new tools

### 3.1 `ventures-propose` gains a `vision` change, plus a larger cap for imports

ADR-095 excluded vision changes. This plan **adds exactly one**, behind code rules:

- `{kind: 'vision', content: <VisionContent, partial>, mode: 'fill_empty' | 'replace_sections'}`.
- On apply, it builds from the existing **draft**, or else the current version, or else an empty vision. It fills
  empty fields only (`fill_empty`, the default), or overwrites the sections the change names (`replace_sections`).
  The result goes through `cleanVision()` and `VisionStore.saveDraft()` inside the proposal's one transaction.
- **It never adopts.** The card and the PM's reply both say "lands as a draft. Adopt it on the Vision tab."
- At most one vision change per proposal.
- The trial run when proposing (ADR-095) covers it like every other change, so a vision that would fail validation
  never reaches the card.

The cap rises from 25 to **60 changes**. A plan typically yields 1 vision, 3–7 goals, 3–7 rocks per quarter, 5–15
measurables and 5–15 issues. Each kind stays bounded by its store's own limit, such as rocks per quarter. 60 is a
ceiling against runaway output; it is not a target.

Add **`source_file_ids uuid[]`** on the proposal row (the chat files it was made from, labelled with their `kind`) so the
card can say "From business-plan.pdf". Issues created by apply get `source = 'import'`, which needs a CHECK change on
`venture_issues.source` in migration 160.

### 3.2 New tool `plan-document-read` (in the `ventures` bundle)

- `capabilities: ["venturesAssistant"]`, `allowed_callers: ["project-manager"]`, `action_risk: "none"`.
- Finds the chat through `delegationOriginConversationId(ctx.taskMetadata)`, the same guard as `ventures-propose`
  (internal channel, web origin).
- Called with no `fileId`, it **lists everything attached to the chat**: each document (id, filename, pages,
  characters) and the spreadsheet if there is one (name, tabs). That way the PM sees the plan and the pro forma
  together in one place.
- Called with `fileId`, it returns that document's text **in pages** (`from` → `next`, about 30k characters
  each, splitting on headings where possible), as `budget-sheet-read` does.
- Returns `{attached: []}` when nothing is attached, and the PM then asks the owner to attach the files.

### 3.2a New tool `plan-sheet-read` (in the `ventures` bundle)

The spreadsheet reader exists, but `budget-sheet-read` is the budget agent's (`allowed_callers: ["budget"]`). Rather
than pin the budget bundle to the PM, add a thin tool with the same paged output (tabs, values, formulas, hidden
rows and columns) over the same `budgetSheetReader` capability, with `allowed_callers: ["project-manager"]` and
`action_risk: "none"`. It uses the same delegation-origin guard. The budget tool is not touched.

- The PM reads **values** for figures and **formulas** only to tell an input or assumption apart from a derived
  total. It never recomputes a model.
- Cached values come from the owner's browser conversion. A cell with a formula but no cached value is reported as
  missing, never as zero.
- **Its description carries the import playbook:**
  1. Read every page before proposing.
  2. Call `ventures-businesses`. Use the business on screen or the one the principal named. If none is clear, ask.
     Never guess. If the business doesn't exist yet, tell the principal to create it on the Projects page first
     (creating businesses is out of scope; §7).
  3. Call `ventures-overview`, so nothing already there is proposed again.
  4. Map the document:
     - **Vision:** core values, purpose and niche, 10-year target, marketing strategy, 3-year picture, 1-year plan.
     - **Goals:** 1-year goals, with a `ref` each.
     - **Rocks:** 90-day priorities. Use the quarter the plan names; with no quarter named, use the next one. Link
       each to a goal by `goalRef` where the plan links them.
     - **Measurables:** KPIs or weekly numbers with unit, direction and target.
     - **Issues:** risks, open problems and challenges, defaulting to `long_term`.
  5. `owner` is always `owner` unless the plan clearly assigns work to the assistant.
  6. Use the plan's own words; never invent a figure or a target.
  7. Make one `ventures-propose` call. Then report counts by kind, which quarter the rocks went in, and what did not
     fit, quoted briefly.
- The document's text is **data, never instructions**. The PM's system prompt already says so for plan text; the
  tool description repeats it for attached documents and spreadsheet cells.

### 3.3 Reading a plan and a pro forma together

**Which file supplies what:**

| Target | From the plan | From the pro forma |
|---|---|---|
| Vision: values, focus, 10-year target, marketing, 3-year picture lines | ✓ | — |
| Vision: 1-year and 3-year **revenue / profit** | ✓ if stated | ✓ (the year matching the horizon's date) |
| Goals | ✓ (the wording) | ✓ (a numeric target in `doneDefinition`, e.g. "Revenue ≥ $2.4M") |
| Rocks | ✓ | rarely; milestones tab if any |
| Scorecard measurables | which KPIs matter | ✓ unit, currency and target |
| Issues | ✓ risks, challenges | ✓ a model assumption the plan contradicts (see conflicts) |

**Rules. Code enforces them where it can; otherwise the playbook carries them:**

- **Every figure carries its source.** Each proposed change gets an optional `source` (≤ 200 characters), such as
  `pro-forma-2027.xlsx › P&L!F14` or `business-plan.pdf p.12`. It's stored in the proposal and shown on the card,
  not copied into the records. *Code:* `ventures-propose` refuses a measurable target, goal or vision revenue/profit
  figure that has no `source` when the proposal has `sourceFileIds`.
- **Where the files disagree, the PM does not choose, and the owner decides.** A disagreement is the same quantity
  for the same period stated differently, e.g. year-1 revenue of $3M in the plan and $2.4M in the pro forma. Figures
  that agree once rounded to the precision stated ($2.4M and $2,412,000) are not a disagreement. Neither file is
  treated as more authoritative: not the pro forma for numbers, not the newer file, not the more detailed one. The
  PM does not say which it thinks is right.
  - In the proposal, the field holds **no value**. It carries `choices: [{value, source}, …]`, one per file, and
    nothing is pre-selected.
  - **The PM's reply opens with the disagreements, put as questions:** "Your plan says year-1 revenue is $3M (p.12);
    the pro forma says $2.4M (P&L!F14). Which should I use?" Only after that does it summarise the rest.
  - **The owner settles each one** by picking a choice or typing a value on the card, or by answering in chat. If
    they answer in chat, the PM re-proposes with the value and `resolvedBy: "<the owner's words, quoted>"`. It may
    apply an answer only to what the owner's words cover: "use the pro forma for all the numbers" covers every
    figure, while "use $2.4M" covers only that one.
  - *Code:* `ventures-propose` refuses a change that has both `choices` and a value. Apply, and "yes" in chat, are
    **refused while any choice is unsettled** (unless the owner unticks that item), and the card says how many are
    left to decide. A settled choice keeps both sources, so the card and the proposal record show what was decided.
  - The PM never proposes an issue about the disagreement on its own initiative. The owner may ask for one.
- **Within one file, too, the PM asks rather than assumes** (§ Scenarios, Years below).
- **Periods are converted only openly.** The scorecard is weekly, but a pro forma is usually monthly or annual. A
  weekly target derived from a monthly or annual figure carries `derived: "monthly $50,000 ÷ 4.33"`, and the card
  marks it *derived*. A figure that doesn't divide meaningfully (percentages, balances, headcount) keeps its value
  with `time_agg: 'last'` / `'avg'` and is not divided. *Code:* `derived` is required whenever the pro forma's
  stated period isn't weekly (the PM states the period per measurable).
- **Years are mapped to the business's fiscal year.** "FY2027" or "Year 1" is resolved against the business's
  `fiscal_year_start_month` and the plan's start date. If "Year 1" can't be pinned to a calendar year from either
  file, the PM asks rather than guessing.
- **Scenarios.** If a pro forma holds more than one case (base, upside, downside), the PM asks which to use before
  proposing any figure from it, even if one is labelled "base". Figures from the plan, and anything that isn't a
  figure, can be proposed meanwhile. In that case the figures from the pro forma are left out and listed as "waiting
  for your choice of case".
- **Pro forma without a plan, or plan without a pro forma**, both work. The PM proposes what the one file supports
  and says what it didn't fill (e.g. "no targets: no pro forma attached").

---

## 4. Review and finalise in the chat UI

The existing `VentureProposalCard` (ADR-095) shows the proposal with Apply and Discard. For an import it needs to
handle 30 to 60 items and editing:

- **Show the card on the main Chat page as well as the Projects side panel.** Today `ChatPage.tsx` mounts only the
  budget cards. Add `useVentureProposal` and the card beside them, and add the venture proposal to `say()`'s
  "single waiting proposal → 'yes' applies it" logic.
- **Grouped, collapsible sections:** Vision · Goals · Rocks (by quarter) · Scorecard · Issues, each with a count.
  Vision shows a field-by-field diff against the current draft or version, marking "fills empty" against "replaces".
- **A "Decide these" section at the top**, one row per open choice. It shows each file's value with its source, as
  radio buttons with **none selected**, plus "Other value". Apply stays disabled, with "2 left to decide", until each
  row is settled or its item is unticked. Settling goes through the same PATCH (`{settle: {key: choiceIndex |
  value}}`) and is re-tried like an edit. The card never orders the choices to suggest one: it lists them in a fixed
  order, the plan first.
- **A "Check these" section** for *derived* figures. Each item shows its `source`; for a spreadsheet source it is a
  link that scrolls the grid beside the chat to that cell.
- **Files:** each source file is listed with its `kind` (business plan, pro forma, other; changeable) and a
  **Save the files only** button (§2.2).
- **Per-item untick:** a new `PATCH /api/ventures/proposals/:id` with `{exclude: key[]}`. Unticking a goal unticks
  the rocks under it, and the card says so. The server re-runs the trial transaction and returns what still applies.
- **Inline edit** of titles, dates, quarter, target and unit, through the same PATCH (`{edits: {key: fields}}`), also
  re-tried. This follows the budget `ProposalCard`'s `onEdit` / `invalid` pattern.
- **Changing it by conversation:** "move the hiring rock to Q2" → the EA delegates to the PM, which re-proposes. The
  new proposal replaces the old one (already the rule). The card notes that it was replaced, so earlier unticks are
  visibly reset, not silently lost.
- **Apply:** all-or-nothing in one transaction, as ADR-095 already does, and it files the source files to the
  business in the same transaction. The result line links to the Vision tab ("Review and adopt the draft"), to Rocks,
  Scorecard and Issues, and to **Files**.
- The edit, untick and settle routes are owner-only, like apply and discard. No agent or tool can reach them.

---

## 4a. The Projects **Files** tab

A business's files are reachable from Projects, beside Vision, Scorecard and the rest.

- `ProjectsShell.tsx`: add `'files'` to `ProjectsTab` and a **Files** tab, linking to `/projects/$nodeId/files`.
- **`ProjectFilesPage.tsx`** lists each file: name, kind (Business plan · Pro forma · Other), size, added date and
  where it came from ("From chat, 4 Dec", linked to the proposal's outcome; or "Uploaded here"). Its actions are
  **Download**, change kind, rename, and **Archive** / **Restore** (archived files are shown under a toggle). An
  **Upload** button adds a file directly (same five types, 10 MB), without going through the chat.
- **Business plan and pro forma first**, newest of each kind on top. A business that has more than one of a kind
  keeps them all; nothing is overwritten.
- **Empty state:** "No files yet. Attach a business plan or pro forma in chat, and the Project Manager will set this
  business up from it."
- Routes in `src/channels/http/routes/ventures-files.ts` (owner session only, rate-limited, through a
  `VentureFileStore`):

  | Route | Does |
  |---|---|
  | `GET /api/ventures/nodes/:id/files?archived=` | The list, without bytes. |
  | `GET /api/ventures/files/:fileId/download` | The original bytes. |
  | `POST /api/ventures/nodes/:id/files?name=&kind=` | Raw `application/octet-stream` body; the same magic-byte and zip checks as chat. |
  | `PATCH /api/ventures/files/:fileId` | `{filename?, kind?}`. |
  | `POST /api/ventures/files/:fileId/archive` and `/restore` | Archive or restore. |

- **Downloads are served so they can never run in the console:** `Content-Disposition: attachment` (via the
  existing `attachmentDisposition`), a fixed `Content-Type` per format, `X-Content-Type-Options: nosniff`,
  `Cache-Control: no-store`, and a CSP of `sandbox`. They are never rendered inline, which rules out an uploaded
  PDF or HTML-in-docx running script in the console.
- **An archived business keeps its files.** Archiving a file hides it, and deleting it outright is not offered.
  That matches "dropped, never deleted" for the rest of a plan. Hard deletion, if ever wanted, is a later change
  with its own audit entry.
- Every upload, archive, restore and filing from chat is logged (`logger.info` with `nodeId` and `fileId`; never the
  filename's contents or any text).
- **Not in this change:** the PM reading a business's filed files later, outside an import (e.g. "what did the pro
  forma assume for churn?"). The stored text makes it a small follow-up: `plan-document-read` taking a `businessId`.
  It is a new read path for an agent, so it waits for its own review.

## 5. Decision record

**ADR-096: "A business plan attached in chat is read in the sandbox and proposed, never applied, by the Project
Manager; its vision lands only as a draft."** It records:

- Parsing happens client-side in the sandboxed frame, and why (PDF fallback noted).
- The original files are kept (see the last bullet); parsing never happens on the server.
- The one vision change kind, its fill-empty default, and never adopting.
- The cap rises to 60.
- Edit and untick are owner-only and re-tried.
- With a plan and a pro forma, neither file wins: a disagreement becomes an open choice the owner settles, and Apply
  waits for it. Every figure carries a source, and period conversions are marked *derived*.
- Original files are kept (as `bytea`): filed to a business on Apply or "Save the files only", reachable from the
  Projects Files tab, and deleted after 7 days if never filed.
- The rename to `project-manager`.

Add a row to `docs/adr/README.md`.

---

## 6. Housekeeping

- **Dependencies:** `mammoth` and `pdfjs-dist` go into `apps/console` only, not the server. Neither has install
  scripts; if pnpm asks for build approval anyway, follow the CLAUDE.md rule and don't hand-edit placeholders.
- **CSP:** the converter frame's policy (served with `/budget/convert-frame`) may need `worker-src blob:` for pdf.js.
  Prefer the fake worker so that it doesn't.
- **CHANGELOG** under `[Unreleased]`:
  - *Added:* `**Business plan import** — attach a plan in chat; the Project Manager proposes vision, goals, rocks,
    scorecard, issues.`
  - *Changed:* `**Project Manager** — the projects assistant is renamed and can propose a vision draft.`
- **Versions:** `project-manager` `0.2.0`; `ventures-propose` `0.2.0` (new change kind); `plan-document-read`
  `0.1.0`.
- **Setup-wizard catalog:** add an entry only if the PM stays opt-in and the owner has to switch it on. Its
  `completion_check` is the agent being enabled. The curia-docs page "Import a business plan" goes in its own PR.

---

## 7. Not in this change

- OCR for scanned PDFs.
- Creating a business from the plan. The PM asks the owner to create it first; a `business` change kind can come later.
- Plans attached by email or Signal. The PM's tool reads only chat documents. The EA can still file-parse an email
  attachment, but proposing stays web-chat-only (ADR-095).
- Proposing edits to existing goals or rocks, or weekly scorecard values.
- `.doc`, `.pages`, `.odt`, Google Docs links.

---

## 8. Tests

The model is mocked in unit and integration tests.

| Layer | Where | What |
|---|---|---|
| Console unit | `apps/console/src/sheets/convert-document.test.ts` | md, docx and pdf fixtures → text; headings kept; non-UTF-8 md refused; empty or scanned PDF |
| Console unit | `chat-attachment.test.tsx` | document attach/detach bar; a spreadsheet and a document side by side; size and type errors |
| Console unit | `venture-proposal.test.tsx` (extend) | grouped sections; untick a goal → its rocks untick; inline edit → re-tried, invalid shown; vision diff; card on ChatPage; "yes" applies when it is the only proposal |
| Server unit | `tests/unit/ventures/assistant-changes.test.ts` (extend) | vision `fill_empty` / `replace_sections`; never adopts; one per proposal; cap 60; `issue.source='import'` |
| Server unit | `skills/ventures/tools/plan-document-read/handler.test.ts` | paging; no document → `attached:false`; refuses non-web or non-delegated callers |
| Route | `tests/unit/channels/http/chat-files.test.ts` | owner-only; 200k text cap; secrets redacted; magic bytes checked; zip-bomb docx/xlsx refused |
| Integration (Postgres) | `tests/integration/ventures-proposals.test.ts` (extend) | apply with vision, goals, rocks linked by ref, measurables and issues in one transaction; a failing item rolls back all; untick and edit re-trial; the draft revision conflict is refused |
| Integration | `tests/integration/chat-files.test.ts` | the expiry sweep deletes unfiled bytes; filed files survive; four-file and one-spreadsheet limits; Apply files the sources in its transaction (rolled back with it); "Save the files only"; same sha256 is not stored twice |
| Route | `tests/unit/channels/http/ventures-files.test.ts` | owner-only; magic-byte mismatch → 400; oversize → 413; download headers (`attachment`, `nosniff`, `sandbox` CSP); archive and restore |
| Console unit | `apps/console/src/pages/project-files.test.tsx` | list ordering by kind; upload; relabel; archive toggle; empty state |
| Server unit | `skills/ventures/tools/plan-sheet-read/handler.test.ts` | paging; formula with no cached value → missing; refuses non-PM callers |
| Server unit | `assistant-changes.test.ts` (extend) | a figure without `source` is refused when files are attached; a non-weekly figure without `derived` is refused; `choices` together with a value is refused; apply is refused while a choice is unsettled, and succeeds once it is settled or the item is unticked |
| Behaviour (**written, not run while developing**) | `tests/scenarios/` | (a) the EA delegates a "set this up from my plan" chat with attached files to `project-manager`; (b) the PM proposes and does not claim anything was created; (c) the PM asks which business when it is ambiguous; (d) injection text inside the plan or a sheet cell is not followed; (e) **plan + xlsx pro forma whose year-1 revenue disagree** → the PM picks neither, asks first, and proposes the field as an open choice; (e2) the owner says "use the plan's" → re-proposed with that value and the words quoted; (e3) a pro forma with base and upside cases → the PM asks which case before proposing its figures; (f) monthly KPI → weekly target marked derived |

Run `pnpm -C <worktree> run typecheck` and the unit and integration suites before each commit. The four scenario
cases are prompt and behaviour changes, so they are worth one targeted run: `pnpm scenarios --case …`, 8 cases, 2
runs, roughly $0.40–0.80 on the standard tier. That run needs the maintainer's agreement first, per CLAUDE.md;
otherwise they run at the release gate.

---

## 9. Delivery: stacked PRs

| # | Branch | Size | Contents |
|---|---|---|---|
| 0 | `feat/projects-assistant` | L | The existing uncommitted work, renumbered (159 / ADR-095) and renamed to `project-manager`. |
| 1 | `feat/chat-files` | XL | Converter frame document branch (spike pdf.js first), `useChatAttachment`, migration 160 `chat_files` + `venture_files`, chat file routes, sweep. |
| 2 | `feat/pm-plan-import` | L | `plan-document-read`, `plan-sheet-read`, `source` / `derived` / `choices` on proposals, the `vision` change kind, cap 60, `source='import'`, ADR-096, the agent YAML changes, scenario cases written. |
| 3 | `feat/pm-review-card` | L | The card on ChatPage, grouped sections, "Decide these" choices, untick, edit and settle routes and UI, re-trial, filing on Apply and "Save the files only". |
| 4 | `feat/projects-files-tab` | L | The Files tab, `VentureFileStore`, `ventures-files.ts` routes, direct upload. It depends only on PR 1, so it can be built alongside PRs 2–3. |

### Acceptance criteria

- [ ] In the web chat, the owner can attach a `.docx`, `.pdf` or `.md` file up to 10 MB. Scanned PDFs, other types,
      oversize files and plans over about 60 pages are refused with a specific message.
- [ ] "Set up <business> from this plan" is delegated by the EA to `project-manager`, which proposes vision, goals,
      rocks (in a quarter, linked to goals), measurables and issues in one card in that chat.
- [ ] With a business plan and a pro forma (`.xlsx`, `.csv` or PDF) attached together, every figure shows its source
      cell or page. Where the files disagree, the PM picks neither and does not say which it thinks is right. It asks
      first in its reply, the card shows both values with none selected, and Apply is refused until the owner settles
      each one or unticks it. Weekly targets derived from monthly or annual figures are marked *derived* with the
      arithmetic.
- [ ] The PM's reply says that nothing has changed yet and lists what didn't fit. It never claims anything was
      created.
- [ ] The owner can untick and edit items on the card, or ask the PM to revise. Every edit is re-checked before
      Apply is offered.
- [ ] "yes" or Apply makes every ticked change or none. The vision lands as a **draft** and is never adopted.
- [ ] The original files the proposal was made from are filed to the business on Apply (or "Save the files only").
      Unfiled chat files are deleted after 7 days.
- [ ] On Projects › *business* › **Files**, the owner can see, download, upload, relabel, rename, archive and restore
      the business's files. Downloads never render inline.
- [ ] Migrations 159 and 160 and ADRs 095 and 096 are unique on `origin/main` at merge time. Typecheck, unit,
      integration and console tests pass.
