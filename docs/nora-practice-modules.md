# Practice modules

Status: built on branch `refactor/nora-practice-modules` (phase U1 of the
universal litigation core). Code only: no migration, no change in behaviour.

## Why

NORA One is one litigation workbench for every practice area
([nora-product-scope.md](nora-product-scope.md)). The case core is the same
for every case: documents, orders and requirements, the shared and private
record, flags, parties, the communications track, the report. Some things
only one area needs. Child welfare has visitation, permanency goals, barriers
and offers of help; housing will have rent ledgers and habitability notices.

Before this change those child-welfare pieces hung off the `chips` case type
(`extraTrackGroups` in `cases.caseTypes.ts`). That tied them to one case
type rather than to the area, and gave a second area nowhere obvious to go.

## What a practice module is

`backend/src/modules/cases/cases.practiceModules.ts` holds a registry of
`PracticeModule` values:

| Field | Meaning |
| --- | --- |
| `id` | Static kebab-case identifier, such as `child-welfare`. |
| `practiceAreas` | Areas whose cases get the module. Every case type belongs to one area (`PRACTICE_AREA_OF`). |
| `trackGroups` | Track groups added to the generic ones. |
| `vocabulary` | Order kinds and duty categories offered first, unless the case's jurisdiction pack says otherwise ([nora-case-vocabulary.md](nora-case-vocabulary.md)). |
| `docs` | The design docs for what the module adds. |

`practiceModulesFor(caseType)` returns the modules for a case;
`trackGroupsFor` and `trackRouteAllowed` read the modules instead of the case
type. Today there is one module, **child welfare**, which holds exactly what
CHIPS cases had before. Every other area gets the core alone.

## What stays where

- Data model: unchanged. Track statements stay ordinary `nora_case_entries`
  rows with their own kinds, and the database does not know about modules.
- The track derivation (`cases.tracks.ts`, `cases.tracking.ts`) and its UI
  (`CaseTracks.tsx`) stay where they are. The server already sends the
  allowed `track_groups`, and the page shows only those.
- Jurisdiction packs stay per state and case type. A pack can still use the
  `track` check kind; it only fires for cases that have the module's tracks.

## Adding an area

1. Add a module to `PRACTICE_MODULES` with its areas.
2. New track groups go in `TRACK_GROUPS` and `TRACK_ROUTE_GROUP`
   (`cases.caseTypes.ts`), with the module listing them;
   `cases.practiceModules.test.ts` fails if a group has no module.
3. New entry kinds still need a migration, an isolation proof and a design
   doc, like any other case data.
4. Offer the area's vocabulary from the module or from its packs.

Housing is planned as the first new module (phase U5).
