# Case workspace tabs

A case opens as a workspace of tabs, one route each, grouped by where a case
is in its life. The layout is the same for every kind of case and every
practice area; a case type adds tabs of its own as an extension. The design
and the decisions behind it are in the workbench layout proposal
(Pat, 2026-12-11: recommended answers taken on all five decisions).

## Tabs and routes

All under `/cases/[caseId]`, defined once in
`frontend/src/app/lib/caseTabs.ts`.

| Stage | Tab | Route | Built from |
| --- | --- | --- | --- |
| | Overview | `/` | summary, deadlines, to-dos with a date, request gaps, open problems, latest timeline events |
| Gather | Add documents | `/add` | upload, Dropbox import, load a court docket (`CaseDocuments mode="add"`, `CaseDocketLoad`) |
| Gather | Documents | `/documents` | every document and where it came from (`CaseDocuments mode="list"`) |
| Gather | Records requests | `/requests` | `CaseRequestGaps` |
| Understand | Timeline | `/timeline` | `GET /cases/:id/timeline`, plus the messages track every case keeps |
| Understand | Court orders | `/orders` | `CaseRequirements view="orders"` |
| Understand | To-dos and deadlines | `/todos` | `CaseRequirements view="todos"` |
| Understand | Visits and family time | `/visits` | child-welfare extension: `CaseTracks` visitation |
| Understand | Plan, barriers and help | `/plan` | child-welfare extension: permanency, barriers, assistance |
| Check | What's missing | `/missing` | `CaseManifest` |
| Check | Proof | `/proof` | the report's supported / not yet proven, and a wording check (`POST /safety-check`) |
| Check | Search | `/search` | `CaseSearch` |
| Act | Write | `/write` | opens the case assistant; points you can cite, copied with their pages; wording check |
| Act | Report and export | `/export` | `CaseScores`, link to the printable report, sign-offs and downloads |
| | People and settings | `/people` | sides, members, invitations, case details |

The printable report stays at `/cases/[caseId]/report`, outside the tab frame.

## Case-type extensions

A tab with `onlyFor` shows only on those case types. Today only the
child-welfare type (`chips`, and cases from before case types) has
extension tabs. Opening an extension tab's route on another kind of case says
it is not part of that case. Add a practice area's tabs the same way; do not
fork the layout.

## Frame

`(workspace)/layout.tsx` wraps every tab in `CaseWorkspace`, which loads the
case once, plus a summary (board, manifest, request gaps) used for counts and
Overview. A tab shows a number only when something needs action: open
problems, requests with gaps, open to-dos.

- Laptop: case rail on the left (Overview, the four stages, People), the tab,
  and the case assistant's 20rem column on the right when its flag is on.
- Phone (below `md`): a row of the current stage's tabs at the top and a
  bottom bar with Overview and the four stages; the case assistant is a
  bottom sheet.

## Case assistant

`CASE_VIEWS` ids map to tab routes in
`frontend/src/app/lib/caseAssistant/views.ts`; `case.timeline`,
`case.todos`, `case.proof` and `case.write` are new. `case.tracks` goes to
Visits on a case that has it, otherwise to Timeline (messages).

## App rail and home

The app opens on My cases (`frontend/src/app/lib/appHome.ts`, used after
sign-in, onboarding, a workspace switch and at `/`). The rail is My cases,
Ask NORA, My files, then More tools (Projects, Tabular Review, Workflows,
Playbooks, IDE), folded unless one of them is the page.

## Not done yet

- Write is a starting point: full drafting needs NORA's managed models to
  have a key.
- A document page (viewer, type, what the court did with it) and a search box
  in the header are in the proposal but not built.
- Load a court docket still shows on every case; hiding it when the rule pack
  has no docket rules needs the pack to say so.
