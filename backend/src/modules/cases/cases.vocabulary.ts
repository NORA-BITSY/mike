// What a case offers when someone records an order or a requirement
// (docs/nora-case-vocabulary.md, phase U1 of the universal litigation core).
//
// The database accepts every core value (lib/caseVocabulary.ts). A case
// offers a subset in picker order: its jurisdiction pack's `vocabulary`
// block when the pack has one, otherwise its practice module's lists,
// otherwise its practice area's defaults.
// Offering is not enforcing: a value outside the offer is still accepted,
// so a case is never stuck because a pack left something out.

import type { Db } from "../../lib/supabase";
import { ok, type ServiceResult } from "../../lib/serviceResult";
import { packForJurisdiction } from "../../lib/jurisdictionPacks";
import type { OrderKind, RequirementCategory } from "../../lib/caseVocabulary";
import { caseTypeOf, practiceAreaOf, type CaseType, type PracticeArea } from "./cases.caseTypes";
import { practiceModulesFor } from "./cases.practiceModules";
import { SUGGESTED_PARTY_ROLES, type PartyRole } from "./cases.parties";
import { requireMembership } from "./cases.shared";

const GENERIC_ORDER_KINDS: readonly OrderKind[] = [
  "scheduling",
  "temporary",
  "judgment",
  "injunction",
  "protective",
  "discovery",
  "dismissal",
  "enforcement",
  "modification",
  "other",
];

const GENERIC_CATEGORIES: readonly RequirementCategory[] = [
  "payment",
  "filing",
  "disclosure",
  "appearance",
  "conduct",
  "property",
  "service",
  "communication",
  "court_action",
  "other",
];

export type CaseVocabulary = {
  practice_area: PracticeArea;
  /** Where the offer came from: the pack's id@version, or "practice_area". */
  source: string;
  order_kinds: readonly OrderKind[];
  requirement_categories: readonly RequirementCategory[];
  party_roles: readonly PartyRole[];
};

type Offer = { order_kinds: readonly OrderKind[]; requirement_categories: readonly RequirementCategory[] };

/**
 * Defaults for practice areas whose module brings no vocabulary of its own
 * (child welfare's lives in cases.practiceModules.ts). Areas not listed
 * here get the generic lists.
 */
export const DEFAULT_VOCABULARY: Readonly<Partial<Record<PracticeArea, Offer>>> = {
  family: {
    order_kinds: ["temporary", "judgment", "modification", "visitation", "protective", "enforcement", "scheduling", "other"],
    requirement_categories: ["payment", "visitation", "disclosure", "appearance", "conduct", "filing", "assessment", "communication", "other"],
  },
  appellate: {
    order_kinds: ["scheduling", "appellate_decision", "dismissal", "other"],
    requirement_categories: ["filing", "payment", "appearance", "court_action", "other"],
  },
  criminal: {
    order_kinds: ["scheduling", "discovery", "protective", "dismissal", "judgment", "modification", "other"],
    requirement_categories: ["appearance", "conduct", "testing", "assessment", "payment", "disclosure", "filing", "other"],
  },
};

const GENERIC_OFFER: Offer = { order_kinds: GENERIC_ORDER_KINDS, requirement_categories: GENERIC_CATEGORIES };

/** A practice area's offer without a pack: its module's, else its default, else generic. */
export function areaVocabulary(caseType: CaseType): Offer {
  const fromModule = practiceModulesFor(caseType).find((module) => module.vocabulary)?.vocabulary;
  return fromModule ?? DEFAULT_VOCABULARY[practiceAreaOf(caseType)] ?? GENERIC_OFFER;
}

/** The offer for a case of this type in this jurisdiction. Pure. */
export function vocabularyFor(jurisdiction: string, caseTypeValue: unknown): CaseVocabulary {
  const caseType = caseTypeOf(caseTypeValue);
  const area = practiceAreaOf(caseType);
  const defaults = areaVocabulary(caseType);
  const pack = packForJurisdiction(jurisdiction, caseType)?.pack;
  const fromPack = pack?.vocabulary;
  return {
    practice_area: area,
    source: fromPack ? `${pack.id}@${pack.version}` : "practice_area",
    order_kinds: (fromPack?.orderKinds as OrderKind[] | undefined) ?? defaults.order_kinds,
    requirement_categories:
      (fromPack?.requirementCategories as RequirementCategory[] | undefined) ?? defaults.requirement_categories,
    party_roles: SUGGESTED_PARTY_ROLES[area],
  };
}

export async function getCaseVocabulary(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<ServiceResult<CaseVocabulary>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  return ok(vocabularyFor(seat.data.jurisdiction, seat.data.case_type));
}
