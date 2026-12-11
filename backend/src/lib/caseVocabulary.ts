// Core case vocabulary (docs/nora-case-vocabulary.md): every value the
// database accepts for an order's kind and a requirement's category. The
// first values of each list came with the first (child-welfare) build and
// keep their meaning; the rest serve every other practice area.
//
// Which values a case OFFERS is narrower: the case's practice area picks a
// default subset (modules/cases/cases.vocabulary.ts) and a jurisdiction pack
// may replace it with its own `vocabulary` block. Lives in lib so pack
// validation can check a pack's ids without importing a module.
//
// migrations/20261211_13_nora_case_vocabulary.sql checks the same lists;
// noraCaseVocabulary.migration.test.ts keeps them in step.

export const ORDER_KINDS = [
  "temporary_custody",
  "dispositional",
  "permanency",
  "revision",
  "change_of_placement",
  "visitation",
  "other",
  "scheduling",
  "temporary",
  "judgment",
  "injunction",
  "protective",
  "discovery",
  "dismissal",
  "enforcement",
  "modification",
  "appellate_decision",
] as const;
export type OrderKind = (typeof ORDER_KINDS)[number];

export const REQUIREMENT_CATEGORIES = [
  "condition_for_return",
  "service",
  "visitation",
  "testing",
  "assessment",
  "communication",
  "court_action",
  "other",
  "payment",
  "filing",
  "disclosure",
  "appearance",
  "conduct",
  "property",
] as const;
export type RequirementCategory = (typeof REQUIREMENT_CATEGORIES)[number];
