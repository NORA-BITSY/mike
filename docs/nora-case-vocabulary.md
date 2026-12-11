# Case vocabulary: order kinds and requirement categories

Status: built on branch `feat/nora-pack-vocabulary` (phase U1 of the
universal litigation core). Migration `20261211_13_nora_case_vocabulary.sql`.

## Problem

Order kinds and requirement categories were child-welfare lists: an order
was temporary custody, dispositional, permanency and so on, and a duty was a
condition for return, a service or a visit. A housing, consumer or civil case
had nowhere to record a judgment, an injunction or a payment.

## What changed

- **One core list each, in `backend/src/lib/caseVocabulary.ts`.** The old
  values stay, in their old order, and new general values follow:
  - order kinds: scheduling, temporary, judgment, injunction, protective,
    discovery, dismissal, enforcement, modification, appellate_decision;
  - requirement categories: payment, filing, disclosure, appearance,
    conduct, property.
  The database checks accept exactly these lists. Nothing is renamed or
  removed, so every stored row stays valid.
- **A case offers a subset, in picker order.** `GET /cases/:id/vocabulary`
  returns `order_kinds`, `requirement_categories` and `party_roles` for the
  case, with `source` saying where the offer came from:
  1. the case's jurisdiction pack, when it has a `vocabulary` block;
  2. otherwise the lists of the case's practice module, when it brings any
     (child welfare does, see [nora-practice-modules.md](nora-practice-modules.md));
  3. otherwise the defaults of the case's practice area
     (`DEFAULT_VOCABULARY` in `modules/cases/cases.vocabulary.ts`), or the
     generic lists.
  Child-welfare cases keep exactly the values they had.
- **Offering is not enforcing.** The server accepts every core value for
  every case. A pack that leaves a value out hides it from the picker, but an
  existing order or duty of that kind still shows and can still be edited,
  and the picker keeps its current value.

## Pack `vocabulary` block

```json
"vocabulary": {
  "orderKinds": ["scheduling", "judgment", "other"],
  "requirementCategories": ["payment", "property", "other"]
}
```

Both lists are optional. The pack validator (`validatePack`, check
`vocabulary`) rejects an unknown id, a repeat, an empty list, and a list
without `other`, so nothing recorded is ever left without a place. The draft
pack `us-wi-eviction@0.1.0` carries one as the example.

## Adding a value

Add it at the end of the list in `lib/caseVocabulary.ts`, in a new migration
that drops and re-adds `nora_case_orders_kind_check` or
`nora_case_requirements_category_check` (keep the `-- list:` marker), give it
a label in `frontend/src/app/components/cases/CaseRequirements.tsx` and the
`CaseOrderKind` / `CaseRequirementCategory` types in `mikeApi.ts`, and offer
it from a practice-area default or a pack.

## Verification

- `noraCaseVocabulary.migration.test.ts`: the migration and `schema.sql`
  agree, the lists match the backend, old values keep their order, defaults
  only use core ids, packs override defaults, validation catches bad blocks.
- `src/__tests__/sql/nora-case-vocabulary.isolation.sql`: a housing case
  records a judgment and a payment duty, every old and new value is
  accepted, unknown values are refused, and the other side and outsiders see
  what they saw before.
