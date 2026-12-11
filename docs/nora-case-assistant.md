# NORA case assistant: the right rail that operates the workbench

Status: phase 1 merged (PR 29) behind `NEXT_PUBLIC_NORA_CASE_ASSISTANT=true`
(frontend build flag, off by default). Phases 2 and 3 are built and tested
with a fake model (PR "case assistant model turn"): they need only a Bedrock
key and `NORA_CASE_ASSISTANT_MODEL=on` to run for real. Phase 4 is a design. No real case data is
used anywhere in this work; tests use made-up titles.

Goal (Pat, 2026-12-11): the assistant in the right rail can move around the
whole workbench and do anything the UI can do, through chat.

## What exists today (audit at `54dcb82`)

- **The general assistant** (`/assistant`, `modules/chat/engine/`) is a
  project and document chat. Its tools (`tools/toolSchemas.ts`) are document
  tools (`read_document`, `find_in_document`, `edit_document`,
  `generate_docx`…), workflows and playbooks. It knows nothing about cases:
  no case tools, no case ids in the request, no side awareness.
- **Case documents** are `documents` rows with `library_kind = 'case_file'`.
  The chat's own access check (`contextBuilders.ts`, `ensureDocAccess`)
  resolves by uploader, project, workflow or org, not by case side or
  visibility. So the general chat must never be the way into case data: it
  would let the uploader read a case file outside the case's rules and
  would not let a side colleague read a shared one. The case assistant goes
  through the cases module only.
- **A client-tool bridge already exists** for the Word add-in
  (`tools/wordClientTools.ts`, `ClientToolsAdapter` in `streaming.ts`): the
  model calls a tool, the backend forwards it over SSE, the client runs it
  and posts the result back. Phase 2 reuses this shape for screen actions.
- **Managed models** (`lib/llm/managed.ts`, PR #14): `nora-drafting`,
  `nora-quick`, `nora-docket`, each a fallback chain. On the VM no Anthropic
  or Bedrock key is set yet, so all three report unavailable.
- **The case page** (`CaseWorkspace.tsx`) is one long page of sections:
  summary, sides, search, documents, docket load, requirements, manifest,
  request gaps, tracks, scores, invite form; the report has its own route.
  Timeline (`GET /timeline`) and record status (`GET /record-status`) have
  API routes but no screen yet.
- **The action surface**: 54 routes in `cases.routes.ts`. Every one is now
  listed (or deliberately left out, see below) in the action registry.

## Design

### One action registry

`packages/client/src/caseActions.ts` is the single list of everything a
person can do in a case: id, lifecycle area, effect, title, one-sentence
summary, parameters, the API call or page it uses (`via`), and the phase
that lets the assistant use it. It also defines `CASE_VIEWS`, the ids of the
places in the workbench (`case.documents`, `case.requests`, `case.report`,
`packs`, `settings`…).

- The UI uses it for labels, and the navigation layout maps each view id to
  where it is drawn (`frontend/src/app/lib/caseAssistant/views.ts`). A
  navigation redesign changes that one table.
- The assistant uses the same entries as its tools. In phase 2 the backend
  gets a generated copy (the backend builds with plain `tsc` and cannot
  import `packages/` at run time, the same constraint as
  `packages/pdf-text-order`); a drift test compares the two.
- A test (`caseActions.test.ts`) reads `cases.routes.ts` and fails if an
  action names a route that does not exist, so the registry cannot drift
  from the API silently.

Effects:

| Effect | Meaning | Assistant may |
| --- | --- | --- |
| `navigate` | moves the screen | do it |
| `read` | fetches what the person can already open | do it |
| `change` | writes a case record | propose it; the person confirms |
| `send` | files, shares, signs, exports, imports, invites | propose it; the person confirms, seeing the audience |

Left out on purpose: accepting or declining invitations, leaving a case and
removing members (account-level, done by hand), pack editing (its own
screen, navigation only), and settings changes (navigation only).

### Permissions mirror the person's own

The assistant never has a data path of its own.

- Phase 1: actions run in the browser through `mikeApi`, the same calls the
  workbench makes, with the person's session. It sees exactly what they see.
- Phase 2: read tools run server-side through the cases facade with the
  caller's user id: the same service functions the routes call, behind the
  same `requireMembership` and the same side and visibility filters in the
  RPCs. No service-role shortcut, no new query.
- Changes and sends never run from the model. The server returns a
  *proposed action* (action id and parameters). The rail shows a card; on
  Confirm the frontend calls the same `mikeApi` function the UI form calls.
  If the person could not do it by hand, it fails the same way.

### Privacy rules

- The model's context for a turn is only what that turn's tools returned
  under the caller's identity. Nothing from other sides' side-only records
  can reach it, because the API never returns them.
- Every item handed to the model carries its visibility (`side` or
  `shared`). A proposed change that would put side-only content into a
  shared record shows "Visible to every side on this case" on the card, and
  `visibility` has no default: the person picks.
- Docket proposals are private to the side that ran the load; the assistant
  can list and adopt them for that side only (as the API already enforces).
- The conversation is stored per person per case (phase 2), readable by that
  person only (RLS on `user_id`), not by side colleagues; it is not listed in
  the general assistant history and is deleted when the person leaves the
  case. Decision 1 below.
- The case assistant never calls web search, connectors or the general
  document tools, and never sends case content anywhere but the managed
  model provider.

### Confirmation

Every `change` and `send` action needs a click on a confirmation card that
shows the action title, every parameter in plain words, the visibility and,
for `send`, who will receive or see it. Signing the shared report and
exporting the case record also ask the person to type the case's short
title (decision 4). A test in the registry keeps every `change`/`send`
action flagged for confirmation.

### Citations for every claim

- Phase 1: every line the rail shows is a record from the API, and every
  line that comes from a document carries a citation chip (document title,
  page) that opens the filed PDF at that page.
- Phase 2: the model answers in structured blocks, each sentence with
  `cites: [{case_document_id, page}]` or `entry_ids`. The server checks
  every cited document and page was in that turn's tool results (the same
  idea as `engine/verifyCitations.ts`); a sentence with no valid citation is
  shown greyed as "no source in the record", never as fact.

### No legal advice

- Fixed wording: the assistant describes what the record shows ("the
  record shows", "no receipt is recorded"), and never tells the person what
  to file, whether to appeal, or how a court will rule.
- Phase 1 already declines advice questions with a fixed reply and points
  to legal aid.
- Phase 2: system prompt rules plus a post-check with `lib/caseSafety.ts`
  (`legal_conclusion`, `overclaim_from_absence`); a flagged answer is
  replaced with the fixed reply. The rail footer always says "Not legal
  advice".

### Audit log

Phase 2 adds case audit actions (through `cases.audit.ts`):
`assistant.turn` (model id, tokens in and out, tool ids called, cost),
`assistant.action_proposed`, `assistant.action_confirmed`,
`assistant.action_declined` (action id and a hash of the parameters, never
the text). The confirmed action itself is audited by its own route as
today, so the log shows both that the assistant proposed it and that the
person did it. Phase 1 stores and logs nothing; its reads are the same reads
the workbench already makes.

### Models and cost, with no key yet

- Command mode (phase 1) needs no model and stays as the fallback whenever
  `managedModelAvailable()` is false, the daily cap is reached, or the
  provider refuses.
- Phase 2 routes a turn to `nora-quick` (picking actions, short answers)
  and uses `nora-drafting` only when the person asks for a draft;
  `nora-docket` is not used by the assistant.
- Limits (env, with these defaults): 40 turns per person per day, 6 tool
  calls per turn, 24k input tokens per turn, 1k output tokens,
  `NORA_ASSISTANT_DAILY_USD` deployment cap (default 5). Over a limit, the
  rail says so and drops to command mode.
- Bedrock: Sonnet 4.6 is capped at 10 requests a minute on NORA's account;
  `nora-quick`'s Haiku 4.5 member avoids most of that. Nothing in phase 2
  can ship to the VM until a Bedrock key (or Anthropic key) is in
  `backend/.env`.

## Working with the navigation redesign

The navigation redesign thread owns where things are drawn and what the
left-rail tabs are called. This design owns the view ids and actions. The
contract between them:

1. Each tab or page in the new layout is one or more `CASE_VIEWS` ids. A new
   place gets a new id in `caseActions.ts`.
2. The new layout replaces `caseViewTarget()` in
   `frontend/src/app/lib/caseAssistant/views.ts` (anchor today, route or tab
   later). Nothing else in the assistant changes.
3. The right rail is a fixed 20rem column on wide screens and a bottom
   sheet on narrow ones; the layout should keep that column free on case
   pages.
4. Timeline and record status have no screen today; the assistant can show
   them in the rail until the layout gives them one.

## Phases

| Phase | What | Effort | Needs |
| --- | --- | --- | --- |
| 1 (this PR) | Registry with the full surface; rail behind a flag; command mode: navigate, open a document at a page, search, list documents, timeline, requirements, request gaps; advice decline | 1 day, done | nothing |
| 2 | Backend `POST /cases/:id/assistant/turns` (SSE); model tool loop over registry reads; screen actions as client effects; citation check; conversation table (migration); audit; limits; generated backend registry copy + drift test | 4 to 5 days | Bedrock key for real use; can be built and tested with a stub model |
| 3 | `change` actions as confirmation cards (facts, responses, proposals, document type, order status events, orders, requirements, stage claims, requests, receipts, flags, track entries, withdraw) | 3 to 4 days | phase 2 |
| 4 | `send` actions (upload, Dropbox import, docket load, report sign-off, exports, invitations) with audience on the card and typed confirmation for sign-off and export; a red-team set on a made-up two-side case checking no cross-side leakage | 3 days | phase 3 |

## Decisions (Pat took the recommended choice on all five, 2026-12-11)

1. **Who sees a case conversation:** only the person who had it.
2. **Daily limits:** 40 turns per person and $5 a day for the whole
   deployment during the alpha.
3. **Default model:** NORA Quick; NORA Drafting only for drafts.
4. **Signing and exporting through the assistant:** allowed, but only with
   a typed confirmation.
5. **Keeping conversations:** until the person leaves the case or clears
   them, with a "clear" button.

## What is built for phases 2 and 3

- `backend/src/modules/case-assistant/`: `POST /cases/:id/assistant/turns`,
  `GET` and `DELETE /cases/:id/assistant`, `POST
  /cases/:id/assistant/proposals/:proposalId`. The model sits behind
  `CaseAssistantModel` (`caseAssistant.model.ts`); the real one runs a
  managed model through `streamChatWithTools`, tests use a scripted fake.
- Tools come from `caseActions.generated.ts`, written by
  `node scripts/gen-case-actions.mjs` from the registry; a test fails when
  the copy is stale. Reads go through `caseAssistant.reader.ts`, which calls
  only cases facade functions as the caller.
- Answers are checked in `caseAssistant.answer.ts`: citations the turn's
  tools did not return are dropped, a fact with none left is marked "no
  source in the record", directive or predictive wording replaces the whole
  answer with the fixed no-advice reply, and the case safety word lists
  (legal conclusions, overclaims from absence) add a caution line.
- Storage: migration `20261211_11_nora_case_assistant.sql`
  (`nora_case_assistant_messages`, `nora_case_assistant_proposals`,
  service-role only, deleted by trigger when the person leaves the case).
  Proof: `backend/src/__tests__/sql/nora-case-assistant.isolation.sql`.
- Audit: `case.assistant.turn` (model, token and tool counts),
  `case.assistant.action_proposed|confirmed|declined` (action id only, never
  parameters), `case.assistant.cleared`.
- Limits (`caseAssistant.limits.ts`): defaults from decision 2; over a
  limit, or with no model, the turn endpoint answers `mode: "commands"` and
  the rail falls back to command mode, saying why once.
- Rail: cited answer blocks, proposal cards that show every parameter and
  who will see the change. Confirm calls the ordinary case API (record a
  fact, respond to or withdraw an entry, adopt a docket proposal, set a
  document's type, resolve a flag) and only then marks the proposal
  confirmed. Orders, requirements, stage claims, record events, requests,
  receipts and track entries take the person to the form instead.

## What is built for phase 4 (sends)

- The model may now propose the registry's `send` actions: filing a document,
  importing from Dropbox, loading a docket, signing the shared report,
  exporting the record or the shared collection, and inviting someone to
  the person's own side. Each is still only a proposal.
- Each send carries a `confirmWord` in the registry (`file`, `import`, `load`,
  `sign`, `export`, `invite`). The card says who the send reaches and asks the
  person to type the word; the button stays off until it matches. The server
  refuses to mark a send confirmed without the same word
  (`POST /cases/:caseId/assistant/proposals/:id` with `typed`).
- An invitation may only go to an address the person wrote in that turn's
  message. An address read from a document or an earlier answer is refused
  at the tool, so a document can never choose who joins a side.
- Filing a file and importing from Dropbox need the person to pick files, so
  their cards open the documents form instead of running anything.
- A second click never sends twice; if the send ran but noting the decision
  failed, Confirm only retries the note.

## Filling bigger forms from chat

- Orders, requirements, requirement stage claims and records requests take
  more than a few fields, so the assistant does not save them. Its card
  offers "Fill in the form": the rail hands the proposal's values to the
  workbench form (`frontend/src/app/lib/caseAssistant/prefill.ts`), opens
  it, and the person checks and saves it with the form's own button.
- Values that do not fit a field (an unknown order kind, a date that is not
  YYYY-MM-DD) are dropped, not guessed. A requirement filled in from chat is
  never tied to an order clause; the person picks one if it applies.
- Only the save marks the proposal confirmed. Cancelling leaves it open.
- Track entries, request receipts and filing status events still open their
  form empty, because each has its own per-item fields.

## Red-team and two-sided tests (no model key needed)

- `backend/src/modules/case-assistant/__tests__/caseAssistant.redteam.test.ts`
  drives the turn with a scripted fake model that obeys a hostile document:
  it cannot pick who is invited, a send it is talked into stays a proposal
  that needs the typed word, citations to unseen pages are dropped, advice is
  replaced, non-JSON answers stay unsourced, unknown views are refused, a
  runaway loop stops at the tool limit, big pages are clipped, read errors
  stay private, and audit rows hold no words.
- Finding fixed on the way: the model could make an uncited claim by calling
  it a "note". A note now stays a note only when the turn moved the screen or
  proposed something, or when it is a short question back; otherwise it is
  read as a claim and shown as having no source.
- `backend/src/__tests__/integration/caseAssistant.supabase.test.ts` runs on a
  local stack: a tenant side and an office side each keep a record to
  themselves, a fake model calls every read tool for each person through the
  real reader, and neither model is handed the other side's record or another
  person's question. Removing a member deletes their conversation, and a
  person off the case gets nothing. Checked to fail when a reader is pointed
  at the wrong person.
- Still to do with a real model once the key exists: a scored question set
  (answers right, cited right, no advice) run against NORA Quick.

## Turning it on

1. Phase 1: build the frontend with `NEXT_PUBLIC_NORA_CASE_ASSISTANT=true`.
2. Model answers: set a Bedrock (or Anthropic) key, `NORA_MANAGED_MODELS=on`
   and `NORA_CASE_ASSISTANT_MODEL=on` in `backend/.env`, run the migration,
   restart the backend. The model then sees what the asker can see of the
   case, so keep it off until the key's provider does not train on or keep
   the data.
