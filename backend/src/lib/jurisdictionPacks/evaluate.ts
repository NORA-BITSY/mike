// Evaluates a case against a jurisdiction pack.
//
// 1. The pack's manifest decision table (GoRules ZEN, collect hit policy) is
//    run once for the case and once per item in each scoped collection
//    (ordered services, tests, hearings, placement changes, ...). Each hit
//    names a document type that the case must, or should, contain.
// 2. Clocks are computed from the pack's clock definitions and the case's
//    dated facts.
// 3. Every document, clock, open request and applied pack entry becomes a
//    "check"; the pack's flag decision table turns checks into flags.
//
// Pure apart from the decision engine: no database, no network, no clock
// (the caller passes `asOf`).

import { ZenEngine, type ZenDecision } from "@gorules/zen-engine";
import { addOffset, daysBetween } from "./dates";
import type {
  ApplicableDocument,
  CaseInput,
  CaseItem,
  ClockDefinition,
  ClockStatus,
  DocumentLevel,
  DocumentType,
  EvaluationResult,
  FactValue,
  Flag,
  FlagSeverity,
  LoadedPack,
  Role,
  RequirementCheck,
  ConflictCheck,
  FlagTargetKind,
  TrackCheck,
  Verification,
  VerificationStatus,
} from "./types";

let engine: ZenEngine | null = null;
const decisionCache = new WeakMap<object, ZenDecision>();

function decisionFor(content: object): ZenDecision {
  let decision = decisionCache.get(content);
  if (!decision) {
    engine ??= new ZenEngine();
    decision = engine.createDecision(content);
    decisionCache.set(content, decision);
  }
  return decision;
}

async function collect<T>(content: object, context: Record<string, unknown>): Promise<T[]> {
  const response = await decisionFor(content).evaluate(context);
  const result: unknown = response.result;
  if (Array.isArray(result)) return result as T[];
  // A collect table with a single hit can still answer with an object.
  return result && typeof result === "object" && Object.keys(result).length > 0 ? [result as T] : [];
}

interface ManifestHit {
  ruleId: string;
  documentId: string;
  level: DocumentLevel;
}

interface FlagHit {
  ruleId: string;
  type: string;
  severity: FlagSeverity;
  clearedBy: string;
  /** Track rules name what they found; the check supplies the subject. */
  title?: string | null;
  /** Track rules that raise more than one flag of a type on one check tell them apart. */
  aspect?: string | null;
}

type Check =
  | { kind: "document"; doc: ApplicableDocument; type: DocumentType; daysUnconfirmed: number | null }
  | { kind: "clock"; clock: ClockStatus; def: ClockDefinition }
  | { kind: "request"; id: string; title: string; owner: Role; sentOn: string; daysOpen: number; responded: boolean }
  | { kind: "authority"; entryKind: "document" | "clock"; id: string; title: string; owner: Role; verification: VerificationStatus; unchecked: string[] }
  | { kind: "requirement"; requirement: RequirementCheck; daysRemaining: number | null }
  | { kind: "conflict"; conflict: ConflictCheck }
  | { kind: "track"; track: TrackCheck };

const VERIFICATION_RANK: Record<VerificationStatus, number> = { verified: 0, partial: 1, unverified: 2 };

function worst(statuses: VerificationStatus[]): VerificationStatus {
  return statuses.reduce<VerificationStatus>(
    (acc, s) => (VERIFICATION_RANK[s] > VERIFICATION_RANK[acc] ? s : acc),
    "verified",
  );
}

function readPath(source: { facts: Record<string, FactValue>; item?: CaseItem }, path: string): unknown {
  if (path.startsWith("item.")) return source.item?.[path.slice(5)];
  return source.facts[path];
}

function conditionHolds(source: { facts: Record<string, FactValue>; item?: CaseItem }, condition: string): boolean {
  const negated = condition.startsWith("!");
  const value = readPath(source, negated ? condition.slice(1) : condition) === true;
  return negated ? !value : value;
}

function asIsoDate(value: unknown): string | null {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
}

async function applicableDocuments(loaded: LoadedPack, input: CaseInput): Promise<ApplicableDocument[]> {
  const { pack } = loaded;
  const byId = new Map(pack.documents.map((d) => [d.id, d]));
  const found = new Map<string, ApplicableDocument>();

  const runScope = async (scope: string, item?: CaseItem) => {
    const hits = await collect<ManifestHit>(loaded.manifestDecision, { scope, facts: input.facts, item: item ?? null });
    for (const hit of hits) {
      const type = byId.get(hit.documentId);
      if (!type) throw new Error("Manifest names a document type the pack does not define");
      const instanceKey = item?.key ?? null;
      const key = `${hit.documentId}:${instanceKey ?? ""}`;
      if (found.has(key)) continue;
      const matches = input.documents.filter(
        (d) => d.documentTypeId === hit.documentId && (instanceKey === null || d.instanceKey === instanceKey),
      );
      found.set(key, {
        documentTypeId: hit.documentId,
        instanceKey,
        level: hit.level,
        title: type.title,
        stage: type.stage,
        expectedForms: type.forms.map((f) => (input.isIndianChild && f.icwaVariant ? f.icwaVariant : f.number)),
        present: matches.length > 0,
        confirmed: matches.some((d) => d.confirmed),
        ruleId: `${pack.id}@${pack.version}/manifest/${hit.ruleId}`,
      });
    }
  };

  for (const [scope, collection] of Object.entries(pack.scopes)) {
    if (collection === null) {
      await runScope(scope);
      continue;
    }
    for (const item of input.collections?.[collection] ?? []) await runScope(scope, item);
  }
  return [...found.values()];
}

function computeClock(def: ClockDefinition, input: CaseInput, item?: CaseItem): ClockStatus | null {
  const source = { facts: input.facts, item };
  if (!def.appliesWhen.every((c) => conditionHolds(source, c))) return null;

  let dueOn: string | null = null;
  if (def.recurring) {
    const anchor = asIsoDate(readPath(source, def.recurring.anchor));
    if (!anchor) return null;
    const done = readPath(source, def.recurring.completedListFact);
    const completed = (Array.isArray(done) ? done : []).map(asIsoDate).filter((d): d is string => d !== null).sort();
    dueOn = addOffset(completed.at(-1) ?? anchor, { months: def.recurring.everyMonths });
  } else {
    const dates = def.due.candidates
      .filter((c) => !c.onlyWhen || conditionHolds(source, c.onlyWhen))
      .map((c) => {
        const anchor = asIsoDate(readPath(source, c.anchor));
        return anchor ? addOffset(anchor, c.add) : null;
      })
      .filter((d): d is string => d !== null)
      .sort();
    if (dates.length === 0) return null;
    dueOn = def.due.combine === "latest" ? dates[dates.length - 1] : dates[0];
  }

  const instanceKey = item?.key ?? null;
  let satisfied = false;
  if (def.satisfiedBy?.fact) satisfied ||= input.facts[def.satisfiedBy.fact] === true;
  if (def.satisfiedBy?.documentId) {
    const id = def.satisfiedBy.documentId;
    satisfied ||= input.documents.some((d) => d.documentTypeId === id && (instanceKey === null || d.instanceKey === instanceKey));
  }
  return {
    clockId: def.id,
    instanceKey,
    title: def.title,
    dueOn,
    daysRemaining: daysBetween(input.asOf, dueOn),
    satisfied,
  };
}

function clocksFor(loaded: LoadedPack, input: CaseInput): ClockStatus[] {
  const out: ClockStatus[] = [];
  for (const def of loaded.pack.clocks) {
    if (def.scope) {
      const collection = loaded.pack.scopes[def.scope];
      for (const item of (collection ? input.collections?.[collection] : undefined) ?? []) {
        const status = computeClock(def, input, item);
        if (status) out.push(status);
      }
    } else {
      const status = computeClock(def, input);
      if (status) out.push(status);
    }
  }
  return out;
}

function uncheckedItems(type: DocumentType): { status: VerificationStatus; unchecked: string[] } {
  const entries: Array<[string, Verification]> = [
    ["requirement", type.requirement],
    ...type.forms.map((f): [string, Verification] => [`form ${f.number}`, f.verification]),
    ...type.authorities.map((a): [string, Verification] => [a.cite, a.verification]),
  ];
  return {
    status: worst(entries.map(([, v]) => v.status)),
    unchecked: entries.filter(([, v]) => v.status !== "verified").map(([label, v]) => `${label}: ${v.status}`),
  };
}

function buildChecks(loaded: LoadedPack, input: CaseInput, documents: ApplicableDocument[], clocks: ClockStatus[]): Check[] {
  const { pack } = loaded;
  const typeById = new Map(pack.documents.map((d) => [d.id, d]));
  const clockById = new Map(pack.clocks.map((c) => [c.id, c]));
  const checks: Check[] = [];

  for (const doc of documents) {
    const matches = input.documents.filter(
      (d) => d.documentTypeId === doc.documentTypeId && (doc.instanceKey === null || d.instanceKey === doc.instanceKey),
    );
    const unconfirmed = matches.filter((d) => !d.confirmed).map((d) => asIsoDate(d.uploadedOn)).filter((d): d is string => d !== null);
    const oldest = unconfirmed.sort()[0];
    checks.push({
      kind: "document",
      doc,
      type: typeById.get(doc.documentTypeId)!,
      daysUnconfirmed: !doc.confirmed && oldest ? daysBetween(oldest, input.asOf) : null,
    });
  }
  for (const clock of clocks) checks.push({ kind: "clock", clock, def: clockById.get(clock.clockId)! });
  for (const request of input.requests ?? []) {
    checks.push({
      kind: "request",
      id: request.id,
      title: request.title,
      owner: request.owner ?? "any",
      sentOn: request.sentOn,
      daysOpen: daysBetween(request.sentOn, input.asOf),
      responded: Boolean(request.respondedOn),
    });
  }

  for (const requirement of input.requirements ?? []) {
    checks.push({
      kind: "requirement",
      requirement,
      daysRemaining: requirement.dueOn ? daysBetween(input.asOf, requirement.dueOn) : null,
    });
  }
  for (const conflict of input.conflicts ?? []) checks.push({ kind: "conflict", conflict });
  for (const track of input.tracks ?? []) checks.push({ kind: "track", track });

  // One authority check per pack entry the case actually relies on.
  const seenDocs = new Set<string>();
  for (const doc of documents) {
    if (seenDocs.has(doc.documentTypeId)) continue;
    seenDocs.add(doc.documentTypeId);
    const type = typeById.get(doc.documentTypeId)!;
    const { status, unchecked } = uncheckedItems(type);
    checks.push({ kind: "authority", entryKind: "document", id: type.id, title: type.title, owner: "any", verification: status, unchecked });
  }
  const seenClocks = new Set<string>();
  for (const clock of clocks) {
    if (seenClocks.has(clock.clockId)) continue;
    seenClocks.add(clock.clockId);
    const def = clockById.get(clock.clockId)!;
    checks.push({
      kind: "authority",
      entryKind: "clock",
      id: def.id,
      title: def.title,
      owner: "any",
      verification: def.authority.verification.status,
      unchecked: def.authority.verification.status === "verified" ? [] : [`${def.authority.cite}: ${def.authority.verification.status}`],
    });
  }
  return checks;
}

function checkContext(check: Check): Record<string, unknown> {
  switch (check.kind) {
    case "document":
      return { level: check.doc.level, present: check.doc.present, confirmed: check.doc.confirmed, daysUnconfirmed: check.daysUnconfirmed };
    case "clock":
      return { satisfied: check.clock.satisfied, daysRemaining: check.clock.daysRemaining };
    case "request":
      return { responded: check.responded, daysOpen: check.daysOpen };
    case "authority":
      return { verification: check.verification };
    case "requirement":
      return {
        missingTermCount: check.requirement.missingTerms.length,
        clauseChanged: check.requirement.clauseChanged,
        hasDue: check.daysRemaining !== null,
        daysRemaining: check.daysRemaining ?? 0,
        done: check.requirement.done,
        gapCount: check.requirement.gaps.length,
        disputedCount: check.requirement.disputedStages.length,
      };
    case "conflict":
      return { subject: check.conflict.subject };
    case "track":
      return { ...check.track.values, subject: check.track.subject };
  }
}

const CONFLICT_TARGETS: ReadonlySet<string> = new Set<FlagTargetKind>([
  "fact",
  "document",
  "visit",
  "visitation_change",
  "permanency_goal",
  "barrier",
  "assistance",
  "communication",
]);

const REQUIREMENT_TITLES: Record<string, string> = {
  unclear: "Unclear",
  clock: "",
  unfinished: "Out of order",
  contradictory: "Disputed",
};

function describe(check: Check, type: string, ruleTitle?: string | null, aspect?: string | null): Omit<Flag, "type" | "severity" | "ruleId" | "clearedBy" | "state" | "key"> {
  switch (check.kind) {
    case "document": {
      const forms = check.doc.expectedForms.length ? ` (${check.doc.expectedForms.join(", ")})` : "";
      return {
        target: { kind: "document", id: check.doc.documentTypeId, instanceKey: check.doc.instanceKey },
        owner: check.type.responsibleRole,
        title: type === "missing" ? `Missing: ${check.doc.title}${forms}` : `Not confirmed: ${check.doc.title}`,
        evidence: { level: check.doc.level, stage: check.doc.stage, manifestRule: check.doc.ruleId, condition: check.type.condition, daysUnconfirmed: check.daysUnconfirmed },
      };
    }
    case "clock":
      return {
        target: { kind: "clock", id: check.clock.clockId, instanceKey: check.clock.instanceKey },
        owner: check.def.responsibleRole,
        title: check.clock.daysRemaining < 0 ? `Overdue: ${check.clock.title}` : `Due soon: ${check.clock.title}`,
        evidence: { dueOn: check.clock.dueOn, daysRemaining: check.clock.daysRemaining, authority: check.def.authority.cite },
      };
    case "request":
      return {
        target: { kind: "request", id: check.id, instanceKey: null },
        owner: check.owner,
        title: `No response: ${check.title}`,
        evidence: { sentOn: check.sentOn, daysOpen: check.daysOpen },
      };
    case "authority":
      return {
        target: { kind: "authority", id: `${check.entryKind}:${check.id}`, instanceKey: null },
        owner: check.owner,
        title: `Pack entry not verified: ${check.title}`,
        evidence: { verification: check.verification, unchecked: check.unchecked },
      };
    case "requirement": {
      const r = check.requirement;
      const prefix =
        type === "clock"
          ? check.daysRemaining !== null && check.daysRemaining < 0
            ? "Overdue"
            : "Due soon"
          : (REQUIREMENT_TITLES[type] ?? type);
      return {
        target: { kind: "requirement", id: r.id, instanceKey: null },
        // Unclear terms are the order's to fix; a gap or a dispute is
        // everyone's; a deadline belongs to whoever must act.
        owner: type === "unclear" ? "court" : type === "clock" ? r.owner : "any",
        title: `${prefix}: ${r.title}`,
        evidence: {
          missingTerms: r.missingTerms,
          clauseChanged: r.clauseChanged,
          dueOn: r.dueOn,
          daysRemaining: check.daysRemaining,
          gaps: r.gaps,
          disputedStages: r.disputedStages,
        },
      };
    }
    case "conflict":
      return {
        target: {
          kind: (CONFLICT_TARGETS.has(check.conflict.subject) ? check.conflict.subject : "document") as FlagTargetKind,
          id: check.conflict.id,
          instanceKey: null,
        },
        owner: "any",
        title: `Sides disagree: ${check.conflict.title}`,
        evidence: { values: check.conflict.values, entryIds: check.conflict.entryIds },
      };
    case "track":
      return {
        target: { kind: check.track.subject, id: check.track.id, instanceKey: aspect ?? null },
        owner: check.track.owner,
        title: ruleTitle ? `${ruleTitle}: ${check.track.title}` : check.track.title,
        evidence: { ...check.track.values, ...(check.track.evidence ?? {}) },
      };
  }
}

export async function evaluateCase(loaded: LoadedPack, input: CaseInput): Promise<EvaluationResult> {
  const { pack } = loaded;
  const documents = await applicableDocuments(loaded, input);
  const clocks = clocksFor(loaded, input);
  const checks = buildChecks(loaded, input, documents, clocks);
  const resolutions = new Map(
    (input.resolutions ?? []).filter((r) => r.reason.trim().length > 0).map((r) => [r.flagKey, r]),
  );

  const flags: Flag[] = [];
  for (const check of checks) {
    const hits = await collect<FlagHit>(loaded.flagsDecision, { kind: check.kind, settings: pack.settings, ...checkContext(check) });
    for (const hit of hits) {
      const described = describe(check, hit.type, hit.title, hit.aspect);
      const key = [hit.type, described.target.kind, described.target.id, described.target.instanceKey].filter(Boolean).join(":");
      const resolution = resolutions.get(key);
      flags.push({
        key,
        type: hit.type,
        severity: hit.severity,
        ruleId: `${pack.id}@${pack.version}/flags/${hit.ruleId}`,
        clearedBy: hit.clearedBy,
        ...described,
        state: resolution ? resolution.state : "open",
        ...(resolution ? { resolutionReason: resolution.reason } : {}),
      });
    }
  }

  return { pack: { id: pack.id, version: pack.version, status: pack.status }, asOf: input.asOf, documents, clocks, flags };
}
