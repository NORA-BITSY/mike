import { caseActionById, type CaseViewId } from "@mike/client";
import { downloadBlob } from "@/app/lib/downloadDocument";
import {
    adoptCaseProposal,
    classifyCaseDocument,
    exportCaseCollection,
    exportCaseRecord,
    getCaseReport,
    inviteToCase,
    recordCaseFact,
    resolveCaseFlag,
    respondToCaseEntry,
    signCaseReport,
    startCaseDocketLoad,
    withdrawCaseEntry,
    type CaseRole,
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
 *
 * Sends (loading a docket, signing the report, exporting, inviting) run the
 * same way, once the person has typed the action's confirm word. Filing a
 * file or importing from Dropbox needs the person to pick the files, so the
 * card opens that form.
 */
type Executor = (caseId: string, params: Record<string, unknown>) => Promise<unknown>;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const visibility = (value: unknown): CaseVisibility => (value === "shared" ? "shared" : "side");
const today = () => new Date().toISOString().slice(0, 10);
const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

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

    load_docket: (caseId, p) => startCaseDocketLoad(caseId, { case_document_ids: [text(p.case_document_id)] }),
    sign_report: async (caseId, p) => {
        // Sign the report exactly as the server builds it for that date.
        const asOf = isDate(p.as_of) ? p.as_of : today();
        const view = await getCaseReport(caseId, asOf);
        return signCaseReport(caseId, {
            as_of: view.report.as_of,
            report_digest: view.report.digest.value,
            ...(p.statement ? { statement: text(p.statement) } : {}),
        });
    },
    export_record: async (caseId, p) => {
        const asOf = isDate(p.as_of) ? p.as_of : today();
        const format = p.format === "csv" ? "csv" : "json";
        const file = await exportCaseRecord(caseId, { asOf, format });
        downloadBlob(file.blob, file.filename || `case-record-${asOf}.${format}`);
    },
    export_collection: async (caseId) => {
        const file = await exportCaseCollection(caseId);
        downloadBlob(file.blob, file.filename || "case-collection.jsonl");
    },
    invite_member: (caseId, p) => inviteToCase(caseId, { email: text(p.email).trim(), role: text(p.role) as CaseRole }),
};

/**
 * Actions whose form the rail fills in from the proposal (prefill.ts). The
 * person checks it and saves with the form's own button.
 */
const FILL_VIEW: Record<string, CaseViewId> = {
    record_order: "case.orders",
    record_requirement: "case.orders",
    add_stage_claim: "case.orders",
    record_request: "case.requests",
};

/** The view holding the form for an action the rail neither runs nor fills in. */
const FORM_VIEW: Record<string, CaseViewId> = {
    record_order_status: "case.documents",
    record_receipt: "case.requests",
    record_track_entry: "case.tracks",
    upload_document: "case.documents",
    import_dropbox: "case.documents",
};

export function proposalExecutor(actionId: string): Executor | null {
    return EXECUTORS[actionId] ?? null;
}

export function proposalFormView(actionId: string): CaseViewId | null {
    return FORM_VIEW[actionId] ?? null;
}

export function proposalFillView(actionId: string): CaseViewId | null {
    return FILL_VIEW[actionId] ?? null;
}

export type ProposalLine = { label: string; value: string };

/** Who an action reaches, in plain words, when its params do not say. */
const ACTION_AUDIENCE: Record<string, (params: Record<string, unknown>) => string | null> = {
    record_request: () => "Every side on this case will see the request.",
    load_docket: () => "Only your side sees the proposals the load makes.",
    sign_report: () => "Every side on this case will see your sign-off.",
    export_record: () => "Downloads a file to this device. Anyone you give it to can read it.",
    export_collection: () =>
        "Downloads the shared documents to this device. Anyone you give it to can read them.",
    invite_member: (params) =>
        `An email goes to ${text(params.email)}. Once they accept, they see everything your side sees.`,
};

/** The proposal in plain words for its card: one line per parameter, labelled from the registry. */
export function describeProposal(
    actionId: string,
    params: Record<string, unknown>,
    documentTitle: (caseDocumentId: string) => string | null,
): { title: string; lines: ProposalLine[]; audience: string | null; confirmWord: string | null } {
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
        ACTION_AUDIENCE[actionId]?.(params) ??
        (params.visibility === "shared"
            ? "Visible to every side on this case."
            : params.visibility === "side"
              ? "Only your side will see it."
              : null);
    return {
        title: action?.title ?? "Proposed change",
        lines,
        audience,
        confirmWord: action?.effect === "send" ? (action.confirmWord ?? null) : null,
    };
}
