import { caseActionById, type CaseViewId } from "@mike/client";
import {
    adoptCaseProposal,
    classifyCaseDocument,
    recordCaseFact,
    resolveCaseFlag,
    respondToCaseEntry,
    withdrawCaseEntry,
    type CaseVisibility,
} from "@/app/lib/mikeApi";

/**
 * What the rail does when the person confirms a change the assistant
 * proposed: the same call the workbench form makes, as the person. The
 * assistant never makes it itself (docs/nora-case-assistant.md).
 *
 * Actions whose forms take more than a few fields (orders, requirements,
 * requests and receipts, track entries) are not filled in from chat: the
 * card takes the person to the form instead.
 */
type Executor = (caseId: string, params: Record<string, unknown>) => Promise<unknown>;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const visibility = (value: unknown): CaseVisibility => (value === "shared" ? "shared" : "side");

const EXECUTORS: Record<string, Executor> = {
    record_fact: (caseId, p) =>
        recordCaseFact(caseId, {
            visibility: visibility(p.visibility),
            fact: text(p.fact),
            value: text(p.value),
            ...(p.detail ? { detail: text(p.detail) } : {}),
        }),
    respond_to_entry: (caseId, p) =>
        respondToCaseEntry(caseId, text(p.entry_id), {
            response: p.response as "confirm" | "dispute" | "comment",
            ...(p.text ? { text: text(p.text) } : {}),
        }),
    adopt_proposal: (caseId, p) => adoptCaseProposal(caseId, text(p.entry_id)),
    classify_document: (caseId, p) =>
        classifyCaseDocument(caseId, text(p.case_document_id), {
            visibility: visibility(p.visibility),
            document_type_id: text(p.document_type_id),
        }),
    resolve_flag: (caseId, p) =>
        resolveCaseFlag(caseId, {
            visibility: visibility(p.visibility),
            flag_key: text(p.flag_key),
            state: p.state === "not_applicable" ? "not_applicable" : "resolved",
            reason: text(p.reason),
        }),
    withdraw_entry: (caseId, p) => withdrawCaseEntry(caseId, text(p.entry_id)),
};

/** The view holding the form for an action the rail does not fill in. */
const FORM_VIEW: Record<string, CaseViewId> = {
    record_order: "case.orders",
    record_requirement: "case.orders",
    add_stage_claim: "case.orders",
    record_order_status: "case.documents",
    record_request: "case.requests",
    record_receipt: "case.requests",
    record_track_entry: "case.tracks",
};

export function proposalExecutor(actionId: string): Executor | null {
    return EXECUTORS[actionId] ?? null;
}

export function proposalFormView(actionId: string): CaseViewId | null {
    return FORM_VIEW[actionId] ?? null;
}

export type ProposalLine = { label: string; value: string };

/** The proposal in plain words for its card: one line per parameter, labelled from the registry. */
export function describeProposal(
    actionId: string,
    params: Record<string, unknown>,
    documentTitle: (caseDocumentId: string) => string | null,
): { title: string; lines: ProposalLine[]; audience: string | null } {
    const action = caseActionById(actionId);
    const lines: ProposalLine[] = [];
    for (const param of action?.params ?? []) {
        const value = params[param.name];
        if (value === undefined || value === null || value === "" || param.name === "visibility") continue;
        const shown =
            param.name === "case_document_id" ? (documentTitle(String(value)) ?? "A case document") : String(value);
        lines.push({ label: param.description.replace(/\.$/, ""), value: shown });
    }
    const audience =
        params.visibility === "shared"
            ? "Visible to every side on this case."
            : params.visibility === "side"
              ? "Only your side will see it."
              : null;
    return { title: action?.title ?? "Proposed change", lines, audience };
}
