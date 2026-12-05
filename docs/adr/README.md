# Architecture Decision Records

This directory contains Architecture Decision Records (ADRs) for the Curia project.

ADRs document the reasoning behind key technical decisions — who made them, why, and what trade-offs were accepted. They prevent relitigating settled decisions and give future contributors context that isn't visible in the code.

## Format

Each ADR follows the [Nygard format](https://adr.github.io/):

- **Context** — what problem or question prompted the decision
- **Decision** — what was chosen and why
- **Consequences** — what becomes easier or harder as a result

## Status values

- **Proposed** — under consideration; not yet in force
- **Accepted** — in force; the current approach
- **Deprecated** — no longer relevant but kept for historical record
- **Superseded by ADR-NNN** — replaced by a later decision

## Index

| ADR | Title | Status |
|-----|-------|--------|
| [001](001-postgres-over-sqlite.md) | Postgres over SQLite | Accepted |
| [002](002-message-bus-over-direct-calls.md) | Message bus over direct calls | Accepted |
| [003](003-yaml-agent-config-with-typescript-escape-hatch.md) | YAML agent config with TypeScript escape hatch | Accepted |
| [004](004-pgvector-over-dedicated-vector-db.md) | pgvector over dedicated vector DB | Accepted |
| [005](005-node-pg-migrate-over-knex.md) | node-pg-migrate over Knex for migrations | Accepted |
| [006](006-custom-framework-over-existing-agents.md) | Build custom framework over adopting existing agent frameworks | Accepted |
| [007](007-anthropic-primary-llm-provider-agnostic-interface.md) | Anthropic as primary LLM with provider-agnostic interface | Accepted |
| [008](008-openai-embeddings-for-knowledge-graph.md) | OpenAI text-embedding-3-small for knowledge graph embeddings | Superseded by ADR-051 |
| [009](009-nylas-for-email.md) | Nylas as email integration layer | Accepted |
| [010](010-signal-over-telegram.md) | Signal as high-trust messaging channel, rejecting Telegram | Accepted |
| [011](011-score-based-autonomy-engine.md) | Score-based autonomy engine over capability-based permissions | Accepted |
| [012](012-llm-as-judge-evaluation.md) | LLM-as-judge for outbound safety and smoke test evaluation | Accepted |
| [013](013-signal-cli-daemon-mode.md) | signal-cli daemon socket mode for Signal integration | Accepted |
| [014](014-capability-tier-model-routing.md) | Capability-tier model routing over per-agent model declarations | Accepted |
| [015](015-llm-as-judge-intent-drift.md) | LLM-as-judge for intent drift detection | Accepted |
| [016](016-mcp-sdk-dependency.md) | Official MCP SDK over hand-rolled transport; registry-transparent skill integration | Accepted |
| [017](017-ceo-authorized-action-pattern.md) | CEO-authorized action pattern: task-origin check + `humanApproved` flag over per-action gateway methods | Accepted |
| [018](018-curia-initiated-approval-requests.md) | Curia-initiated approval requests via unified `autonomy_action_log` state machine | Accepted |
| [019](019-delegation-aware-outbound-context.md) | Delegation-aware outbound context via a dedicated registry (replaces v1 context-memo) | Accepted |
| [020](020-secrets-vault.md) | Application-layer AES-256-GCM secrets vault in PostgreSQL — structural typing, per-invocation pre-warm cache, env-var fallback for incremental migration | Accepted |
| [021](021-vault-only-secret-resolution.md) | Vault-only secret resolution — remove the env fallback; only the four vault-bootstrap values stay in `.env`, everything else seeds via `seed-vault` | Accepted |
| [022](022-skill-agent-registry.md) | DB-gated skill/agent registry — install/enable lifecycle with startup reconciliation and restart-based enforcement | Accepted |
| [023](023-bullpen-consult-and-resume.md) | Async bullpen consult-and-resume convention — tap/park/resume over existing bullpen primitives, no new event types | Accepted |
| [024](024-plan-rows-direct.md) | Plan primitive writes child rows directly (rows-direct) — not coordinator-proposed trees | Accepted |
| [025](025-conversation-id-reversible-text-key.md) | `conversation_id` is a reversible TEXT key, not a UUID v5 — reject the #16 migration, reconcile specs to reality | Accepted |
| [027](027-structured-secret-subfield-addressing.md) | Structured secrets with schema-tagged sub-field addressing — `secret_ref#field` projections gated to a registered schema, shipping `credit_card` first | Accepted |
| [028](028-shared-unbound-agent-memory.md) | Shared, unbound agent memory — remove the inert `memory.scopes` field; govern access by capability gating + sensitivity tiers + provenance, not per-agent scopes | Accepted |
| [029](029-passive-email-observation-and-counterfactual-competence.md) | Passive email observation — reuse existing stores, no new memory types; counterfactual (shadow) drafts are judged and recorded but no longer feed the Phase 3 score (#2191) | Accepted |
| [030](030-per-task-warm-browser-session.md) | Opt-in, per-task warm browser session (`keep_warm`) — reject a global canonical session (collision); profile-level warmth stays always-on | Accepted |
| [031](031-tools-vs-skills-vocabulary.md) | Tools vs skills vocabulary — atom rename to **tool**; free **skill** for collections (Phase 1 of #1436) | Accepted |
| [032](032-polymorphic-pins-and-mcp-as-skill.md) | Polymorphic capability pins (skill \| tool \| future MCP) + MCP servers project skills into `SkillRegistry` — prerequisites for #1494 | Accepted |
| [033](033-slack-channel-socket-mode.md) | Slack via Socket Mode — workspace-owned app, DMs + @mentions + in-thread continuation, sender-identity trust, `inbound.reaction` | Accepted |
| [034](034-channel-contributed-principal-carveout-registry.md) | Channel-contributed principal carve-out registry — Gate C opt-in without scattering fail-closed logic | Accepted |
| [035](035-channel-owned-outbound-recipient-projection.md) | Channel-owned outbound recipient projection — request variants + `extractRecipients` so the gateway needs no per-channel projection edit | Accepted |
| [036](036-telnyx-sms-channel.md) | Telnyx SMS on a dedicated office DID — medium trust, new-DID-only, carrier STOP (no app ledger), voice Phase 2 SIP note | Accepted |
| [037](037-voice-channel-livekit-duplex.md) | Duplex voice via self-hosted LiveKit cascade (console WebRTC); STT/TTS provider seams; Phase 2 Signal/PSTN deferred | Accepted |
| [038](038-voice-brain-shared-hardening.md) | Voice brain parity via shared-hardening prompt modules — reject full coordinator consolidation; text may use `stream()` (#1563) | Accepted |
| [039](039-decisions-in-the-ledger-not-the-knowledge-graph.md) | Operational decisions live in the relational ledger, not the KG — dedup exclusions move to `contact_dedup_exclusions` (#1625) | Accepted |
| [040](040-contact-anchored-kg-node-identity.md) | Contact-anchored KG node identity — a contact's node is keyed on the contact, not its label; unanchored nodes stay label-keyed (#1694) | Accepted |
| [041](041-aws-bedrock-llm-provider.md) | AWS Bedrock as a third `LLMProvider` via the Converse API; opt-in, tiers mapped in `local.yaml` (#1766, from #1349) | Proposed |
| [042](042-email-sender-attribution-from-the-audit-log.md) | Recover email sender attribution from the audit log rather than accepting the pre-090 recall gap (#1887) | Accepted |
| [043](043-bullpen-pending-window.md) | Bullpen pending-thread injection looks back seven days, in minutes end to end (#1899) | Accepted |
| [044](044-delegate-wait-clamp-ceiling.md) | Delegate wait clamp stays at 895s; runs past it are late-delivery-only (#1857) | Accepted |
| [045](045-delegated-specialist-trust.md) | Delegated specialist trust is decided upstream; requester identity is not a permission input (#1859) | Accepted |
| [046](046-agent-behavior-fix-placement.md) | Agent behavior fixes go on the highest rung that works (code → trigger injection → tool description → playbook → always-on prompt); CI budgets the always-on prompt and local tool definitions (#1961) | Accepted |
| [047](047-send-skills-address-recipients-by-reference.md) | Send skills address recipients by contact reference or the `principal` alias, with no raw-address path (cold outreach creates a contact first); agent-entered addresses are `agent_stated`, verified after a duplicate check; a `#label` hint selects a secondary address; a near-miss principal check is rejected; an `email-reply` verifies its recipient only when mail authentication passed, the address is not Curia's, and no likely duplicate exists (#2033, #2041, #2047, #2071) | Accepted |
| [048](048-reasoning-policy.md) | Reasoning policy — reasoning passes back within a tool loop on every provider; one provider-neutral `reasoning.effort` per tier (unset = provider default) covers OpenRouter and Anthropic adaptive thinking; non-agent call sites state `none`; stale Anthropic thinking is dropped after a prefix change; agent calls send no temperature; `llm.call` records reasoning tokens, effort and upstream endpoint (#2044; amended 2026-10-20 and 2026-10-21) | Accepted |
| [049](049-band-driven-autonomy.md) | The autonomy band decides when Curia asks first; contact tier only flags an outsider steering Curia, judged per send with the drafting turn's evidence; integrity rules stay deterministic; `autonomy.gating` rolls back (#2159) | Accepted |
| [050](050-external-verifications-as-first-class-state.md) | External verifications are first-class state — a `verifications` record per site, per-turn injection over always-on prompt, tracked sign-in codes replaced by `[sign-in code]` in every tool input except `web-browser`, in-memory single-process tracker (#2017) | Accepted |
| [051](051-knowledge-graph-embeddings-from-a-configurable-endpoint.md) | Knowledge graph embeddings come from any OpenAI-compatible endpoint, with a per-model profile (width, prefixes, thresholds), vectors stamped with their model, a boot gate and `pnpm reembed:kg` (#2023) | Accepted |
| [052](052-knowledge-graph-node-merge.md) | Knowledge-graph node merge — previewed, plan-token-gated, single-transaction console merge; the survivor's type is the result type; the absorbed node is archived as a tombstone; contacts fold by survivor type; contact merges re-point calendars, grants and task/message references (#2233) | Accepted |
| [053](053-turn-lanes-and-mid-turn-injection.md) | Turn lanes and mid-turn injection — one coordinator turn at a time per human conversation; only a live follow-up from that turn's resolved contact may join it; synthetic wakes wait (#2018; amended 2026-10-26) | Accepted |
| [054](054-authority-aware-pii-disclosure.md) | Authority-aware PII disclosure — the band judge rules on each personal detail, code computes who authorized it, no cut-and-send, outreach links and asks instead of refusals (#2312) | Accepted |
| [055](055-phone-app-as-an-installable-pwa.md) | Phone app as an installable PWA — HTTPS-only with a stated fallback; QR-paired per-device sessions with 90-day sliding expiry; one server-owned web thread; web push as a principal-only `web` channel that agents choose, with code enforcing availability and dead-subscription fallback (#2341) | Accepted |
| [056](056-pinned-context.md) | Agents declare the documents and settings they work from (`pinned_context`) — `/shared/` documents and single config keys injected fresh every turn; declaring a `/shared/` path is the permission to write it; `/shared/` is durable by prefix (#2338) | Accepted |
| [057](057-two-http-chat-surfaces.md) | Retire bearer `/api/messages` and `/api/messages/stream`; console chat on `/api/chat` is the only message ingress. The HTTP adapter, `API_TOKEN`, and catalog entry stay (#999) | Accepted |
| [058](058-knowledge-graph-view-on-xyflow.md) | Knowledge Graph view drawn with xyflow, laid out by d3-force in a Web Worker; less detail when zoomed out, memoised nodes; same neighbourhood-at-a-time flow | Accepted |
| [059](059-accounting-graph-on-the-mac-mini-snapshot-in-curia.md) | The accounting rules graph lives on the books Mac mini; Curia stores a read-only pushed snapshot and the Knowledge Graph page gets a second, selectable Accounting graph | Accepted |
| [060](060-the-books-specialist-is-read-only.md) | The books specialist reads the books and changes nothing: a read-only agent and skill bundle, one shared QuickBooks connection, opt-in like diagnostics | Accepted |

## Adding new ADRs

1. Copy `template.md` to `NNN-short-title.md` (zero-pad to three digits)
2. Fill in Context, Decision, and Consequences
3. Add a row to the index above
4. If the ADR supersedes an earlier one, update the earlier ADR's status
| [061](061-books-run-in-curia-with-a-stateless-python-service.md) | The books run moves from the Mac mini into Curia: a stateless Python service holds the rules, Curia holds the state, QuickBooks access and the model call | Accepted |
| [062](062-the-budget-specialist-is-read-only.md) | The budget specialist reads the owner's personal budget and changes nothing: a read-only agent and skill bundle over one shared summary, opt-in like books and diagnostics | Accepted |
| [063](063-bank-feeds-for-the-budget-come-from-plaid-inside-curia.md) | Bank feeds for the personal budget come from Plaid, called by Curia itself: tokens only in the vault, owner-only routes, file import kept as the fallback | Accepted |
| [064](064-budget-spreadsheets-are-edited-in-univer-and-converted-in-a-sandbox.md) | Budget spreadsheets are edited in Univer's open-source grid; a community converter runs in a sandboxed frame with no network, and only cleaned cells are stored | Accepted |
| [065](065-the-budget-specialist-reads-the-spreadsheet-attached-to-a-chat.md) | The budget specialist may read, never change, the one spreadsheet the owner attached to the web chat it was asked from; the chat page may frame Curia's own pages | Accepted |
| [066](066-the-budget-specialist-reads-the-whole-attached-spreadsheet.md) | The budget specialist reads every cell of the attached spreadsheet, hidden tabs, rows and columns included and marked, with dates and percentages as shown | Accepted |
| [067](067-the-assistant-proposes-budget-changes-and-the-owner-applies-them.md) | The budget specialist may only propose category changes; the owner applies them from a card in chat, and no agent can | Accepted |
| [068](068-a-reply-that-claims-work-no-tool-did-is-not-sent.md) | In a chat with a budget sheet attached, a reply claiming delegated or completed work when nothing ran is held back, the delegation is required, and failing that the owner is told nothing was done | Accepted |
| [069](069-projected-net-worth-is-worked-out-by-curia-and-shown-with-proposals.md) | Net worth projected from today's balances and the budget, one calculation in code, shown on the proposal card and given to the budget specialist as totals only | Accepted |
| [070](070-passwords-keys-and-tokens-are-removed-before-anything-is-stored-or-shown.md) | Passwords, keys and tokens are replaced before an event is recorded or delivered, and again wherever text is stored or shown; the vault is the one place they are kept | Accepted |
| [071](071-the-console-chat-follows-the-owner-between-devices-and-is-kept.md) | The console opens the web chat last written in on any device, shows all of it, and keeps it and the AI call archive indefinitely | Accepted |
| [072](072-settings-history-shows-every-agent-action-from-the-audit-log.md) | Settings → History shows every agent action with its inputs and outputs from the audit log; tools run outside a turn get a record of their own | Accepted |
| [073](073-budget-categories-the-owner-approves-become-rules-in-a-yaml-document.md) | Approved budget categories become rules in one YAML document, applied first; a rule-made category follows the rules, the owner's own choice never changes | Accepted |
| [074](074-the-assistant-proposes-categorisation-rules-and-the-owner-applies-them.md) | The budget specialist may read the rules and propose changes through one capability; only the owner's console applies them | Accepted |
| [075](075-the-budget-specialist-answers-by-the-owners-labels.md) | The budget specialist filters by the owner's account and category labels; Curia filters and totals, and a one-account label discloses that balance | Accepted |
| [076](076-company-expense-reports-are-curias-own-records.md) | Company expense reports are derived from marked budget categories and tracked in Curia; bank rows that repay them are held from the books agent | Accepted |
| [077](077-expense-reports-reach-quickbooks-only-when-the-owner-sends-them.md) | Expense reports reach QuickBooks as bills and bill payments, only from the owner's preview and press, searched for before sending and compared after | Accepted |
| [078](078-the-assistant-proposes-budget-comments-and-the-owner-applies-them.md) | Budget grid comments on categories, months and amounts; the assistant may only propose them, and only the owner's console applies them | Accepted |
| [079](079-budget-claims-in-the-owners-web-chat-are-checked-too.md) | Every owner web chat turn is checked for budget claims no delegation backs, with ADR-068's remedy | Accepted |
| [080](080-transfers-are-labels-on-transactions-the-owner-confirms.md) | A transfer is a label the owner puts on a transaction naming the other account; savings are counted from transfers into the accounts each savings category names | Accepted |
| [081](081-proposed-comments-may-name-a-proposed-category.md) | A proposed comment may name a category waiting in the same chat's budget proposal; it is added only once that category exists | Accepted |
| [082](082-the-owner-may-move-proposed-amounts-to-another-category.md) | The owner may put a proposed row's amounts on another open category before applying; waiting comments follow | Accepted |
| [083](083-the-owner-may-move-a-proposed-comment-to-another-category.md) | The owner may put a waiting comment on any open category before applying it | Accepted |
| [084](084-projected-net-worth-includes-what-is-left-of-this-month.md) | Projected net worth starts with this month: today plus budgeted income not yet received, less budget not yet spent, with later months running on from it | Accepted |
| [085](085-projects-are-ongoing-businesses-with-a-versioned-vision.md) | Projects are ongoing businesses in their own owner-only tables, nested, each with a versioned vision that is drafted, adopted and kept as history | Accepted |
| [086](086-tasks-in-a-business-plan-are-worked-by-hand.md) | Tasks in a business plan are marked manual-only: no heartbeat, plan, continuation or other wake starts them, and the database refuses one | Accepted |
| [087](087-goals-rocks-and-their-tasks-are-the-businesss-own-records.md) | Goals and rocks are the business's own records, never deleted, in fiscal-year quarters; their tasks and to-dos are manual-only tasks tied by a link | Accepted |
| [088](088-issues-are-worked-through-in-three-steps-and-never-deleted.md) | A business's issues are ranked, worked in three steps, solved or dropped but never deleted, handed up by moving them; to-dos made from one are manual-only | Accepted |
| [089](089-the-weekly-scorecard-keeps-missing-weeks-missing-and-rolls-up-explicitly.md) | The weekly scorecard keeps a week with no number missing (never zero), keeps the target each number was entered against, and adds up businesses below only by explicit, non-overlapping roll-ups | Accepted |
| [090](090-the-weekly-meeting-is-a-record-of-what-the-plan-showed.md) | The weekly meeting walks the plan in a fixed order with notes and a rating, and closing it records a snapshot that never changes | Accepted |
| [091](091-planning-meetings-carry-rocks-on-and-record-a-health-check.md) | Quarterly and yearly planning use the meeting table: rocks are carried on as new rows linked to the old, six parts are rated 1 to 5, and closing records what was reviewed and set | Accepted |
| [092](092-scorecard-numbers-can-be-pulled-from-data-sources.md) | A scorecard measurable can be pulled from a data source (QuickBooks first): the owner's typed number always wins, missing is never zero, open weeks stay out of roll-ups, one run per source, failures change nothing | Accepted |
| [093](093-a-split-transaction-carries-its-categories-in-parts.md) | A split transaction has no category of its own: its parts carry categories and amounts that the database holds to the total, and every total by category reads the `budget_allocations` view | Accepted |
| [094](094-a-company-expense-line-is-a-transaction-or-one-part-of-a-split.md) | A company expense line is a whole transaction or one part of a split one, named by the part's category so it survives edits; leaving off stays per transaction | Accepted |
| [095](095-the-assistant-proposes-transaction-splits-and-the-owner-applies-them.md) | The budget specialist reads splits and proposes them by transaction id, category name and dollars; only the owner applies a proposal, all or none, from a card in the web chat | Accepted |
| [096](096-the-project-manager-proposes-and-the-owner-applies.md) | The Project Manager reads plans and proposes additions; every proposal is tried out when made and the owner's console applies all of it or none | Accepted |
| [097](097-a-business-plan-attached-in-chat-is-proposed-never-applied.md) | A business plan and pro forma attached in chat are kept, read as data by the Project Manager, and proposed: the vision only as a draft, every figure with its source, and where the files disagree the owner chooses before anything can be applied | Accepted |
| [098](098-a-personal-project-keeps-a-scorecard-issues-and-to-dos.md) | A personal project is a node of kind personal that keeps only a scorecard, issues and to-dos: the stores refuse a vision, goals, rocks and meetings on it, it stands on its own, and changing kind never hides records | Accepted |
| [099](099-a-pro-forma-is-built-from-assumptions-and-checked-against-uploads.md) | A business's pro forma is three statements worked out in code from versioned assumptions, balancing to the cent; an uploaded pro forma's totals are targets the model is checked against in code; the workbook is generated, never parsed | Accepted |
| [100](100-plaid-link-exits-are-recorded-in-the-audit-log.md) | When Plaid Link closes without connecting a bank, the console reports Plaid's reason and the audit log records it as action `link_bank` | Accepted |
