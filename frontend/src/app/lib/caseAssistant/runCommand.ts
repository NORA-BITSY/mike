import { CASE_VIEWS, caseActionById, caseActionsThroughPhase, type CaseViewId } from "@mike/client";
import type {
    CaseBoard,
    CaseDocument,
    CaseRequestGapReport,
    CaseSearchView,
    CaseTimeline,
} from "@/app/lib/mikeApi";
import type { CaseCommand } from "./commands";
import { resolveDocumentRef } from "./commands";

/** A pointer to the page of a case document a line rests on. */
export type RailCitation = { caseDocumentId: string; title: string; page: number };

export type RailItem = { text: string; detail?: string; cite?: RailCitation };

export type RailReply = {
    text: string;
    items?: RailItem[];
    /** Further lines exist beyond those shown. */
    more?: number;
    /** A command the person can run with one click. */
    suggestion?: { label: string; command: string };
    /** Screen movement for the rail to perform after showing the reply. */
    navigate?: CaseViewId;
    /** The documents a later "open 3" refers to. */
    listed?: CaseDocument[];
};

/** Reads the rail may make: the same calls the workbench makes. */
export type CaseAssistantApi = {
    listCaseDocuments(caseId: string): Promise<CaseDocument[]>;
    searchCaseDocuments(caseId: string, query: string, limit?: number): Promise<CaseSearchView>;
    getCaseTimeline(caseId: string): Promise<{ timeline: CaseTimeline }>;
    getCaseBoard(caseId: string): Promise<CaseBoard>;
    getCaseRequestGaps(caseId: string): Promise<CaseRequestGapReport>;
};

const SHOWN = 8;

const GAP_STATUS: Record<CaseRequestGapReport["requests"][number]["status"], string> = {
    no_expected_items: "no expected items listed",
    nothing_recorded: "nothing received recorded",
    gaps: "items still missing",
    all_expected_seen: "every expected item recorded as received",
};

function stripMarks(snippet: string): string {
    return snippet.replace(/<<|>>/g, "");
}

function capped(items: RailItem[]): Pick<RailReply, "items" | "more"> {
    return items.length > SHOWN ? { items: items.slice(0, SHOWN), more: items.length - SHOWN } : { items };
}

export const HELP_REPLY: RailReply = {
    text:
        "I can move around the workbench and read what you can already open. NORA models are not connected yet, so I understand short requests like these:",
    items: [
        { text: "go to documents (or requests, tracks, scores, report, packs…)" },
        { text: "search for visit schedule" },
        { text: "list documents, then open 3 page 2" },
        { text: "show the timeline" },
        { text: "requirements" },
        { text: "what's missing" },
    ],
};

export const ADVICE_REPLY: RailReply = {
    text:
        "I can't give legal advice or predict outcomes. I can show you what the record says, with the page it comes from. For advice, a legal aid office or a lawyer can help.",
    suggestion: { label: "Show the timeline", command: "show the timeline" },
};

function unknownReply(text: string): RailReply {
    const words = text.slice(0, 120);
    return {
        text: "I didn't follow that. Type help to see what I can do while NORA models are not connected.",
        ...(words ? { suggestion: { label: `Search the documents for "${words}"`, command: `search for ${words}` } } : {}),
    };
}

/** Commands this phase may run; a guard against the parser outgrowing the registry. */
const ALLOWED = new Set(caseActionsThroughPhase(1).map((action) => action.id));

export async function runCaseCommand(
    command: CaseCommand,
    ctx: { caseId: string; api: CaseAssistantApi; lastListed: readonly CaseDocument[] },
): Promise<RailReply> {
    if (command.kind === "help") return HELP_REPLY;
    if (command.kind === "advice") return ADVICE_REPLY;
    if (command.kind === "unknown") return unknownReply(command.text);
    if (!ALLOWED.has(command.actionId)) {
        return { text: `${caseActionById(command.actionId)?.title ?? "That"} is not something I can do yet.` };
    }
    const { caseId, api } = ctx;

    switch (command.actionId) {
        case "navigate": {
            const title = CASE_VIEWS.find((view) => view.id === command.params.view)?.title ?? "that view";
            return { text: `Going to ${title}.`, navigate: command.params.view };
        }
        case "search_documents": {
            const view = await api.searchCaseDocuments(caseId, command.params.query, 20);
            if (view.results.length === 0) {
                return { text: `Nothing in the documents you can open matches "${command.params.query}".` };
            }
            return {
                text: `Found in ${view.results.length} place${view.results.length === 1 ? "" : "s"}. Each opens at its page.`,
                ...capped(
                    view.results.map((r) => ({
                        text: r.title,
                        detail: stripMarks(r.snippet),
                        cite: { caseDocumentId: r.case_document_id, title: r.title, page: r.page },
                    })),
                ),
            };
        }
        case "list_documents": {
            const docs = (await api.listCaseDocuments(caseId))
                .filter((doc) => !doc.withdrawn_at)
                .sort((a, b) => (b.filed_on ?? "").localeCompare(a.filed_on ?? ""));
            if (docs.length === 0) return { text: "There are no documents you can open on this case yet." };
            return {
                text: `${docs.length} document${docs.length === 1 ? "" : "s"} you can open. Say "open 2 page 3" to open one.`,
                ...capped(
                    docs.map((doc, index) => ({
                        text: `${index + 1}. ${doc.title}`,
                        detail: [doc.filed_on ? `Filed ${doc.filed_on}` : null, doc.visibility === "side" ? "your side only" : "shared"]
                            .filter(Boolean)
                            .join(" · "),
                        cite: { caseDocumentId: doc.id, title: doc.title, page: 1 },
                    })),
                ),
                listed: docs,
            };
        }
        case "open_document": {
            const all = ctx.lastListed.length > 0 ? ctx.lastListed : await api.listCaseDocuments(caseId);
            const doc = resolveDocumentRef(command.params.ref, ctx.lastListed, all);
            if (!doc) {
                return {
                    text: `I couldn't tell which document "${command.params.ref}" is. List the documents and pick one by number.`,
                    suggestion: { label: "List documents", command: "list documents" },
                };
            }
            const page = Math.max(1, Math.min(command.params.page ?? 1, doc.page_count ?? Number.MAX_SAFE_INTEGER));
            return {
                text: "Ready to open:",
                items: [{ text: doc.title, cite: { caseDocumentId: doc.id, title: doc.title, page } }],
            };
        }
        case "show_timeline": {
            const { timeline } = await api.getCaseTimeline(caseId);
            if (timeline.events.length === 0) return { text: "No dated events are recorded yet." };
            return {
                text: `${timeline.events.length} dated event${timeline.events.length === 1 ? "" : "s"}, from records you can see.`,
                ...capped(
                    timeline.events.map((event) => {
                        const cite = event.citations.find((c) => c.usable && c.page !== null);
                        return {
                            text: `${event.on} · ${event.title}`,
                            detail: [event.visibility === "side" ? "your side only" : null, event.standing]
                                .filter(Boolean)
                                .join(" · ") || undefined,
                            ...(cite
                                ? { cite: { caseDocumentId: cite.case_document_id, title: cite.title ?? "Document", page: cite.page ?? 1 } }
                                : {}),
                        };
                    }),
                ),
                suggestion: { label: "Go to the report", command: "go to report" },
            };
        }
        case "show_requirements": {
            const board = await api.getCaseBoard(caseId);
            if (board.requirements.length === 0 && board.orders.length === 0) {
                return { text: "No orders or requirements are recorded yet.", navigate: "case.orders" };
            }
            return {
                text: `${board.orders.length} order${board.orders.length === 1 ? "" : "s"} and ${board.requirements.length} requirement${board.requirements.length === 1 ? "" : "s"} recorded.`,
                ...capped(
                    board.requirements.map((req) => ({
                        text: req.terms.body.action,
                        detail: [req.reached ? `reached: ${req.reached}` : "no stage recorded", req.gaps.length ? `${req.gaps.length} stage${req.gaps.length === 1 ? "" : "s"} without a record` : null]
                            .filter(Boolean)
                            .join(" · "),
                    })),
                ),
                suggestion: { label: "Go to orders and requirements", command: "go to orders" },
            };
        }
        case "show_request_gaps": {
            const report = await api.getCaseRequestGaps(caseId);
            if (report.requests.length === 0) return { text: "Your side has no records requests recorded." };
            return {
                text: `${report.requests.length} records request${report.requests.length === 1 ? "" : "s"} on your side.`,
                ...capped(
                    report.requests.map((request) => ({
                        text: request.title,
                        detail: [
                            request.sent_on ? `sent ${request.sent_on}` : null,
                            GAP_STATUS[request.status],
                            request.missing.length ? `${request.missing.length} missing` : null,
                        ]
                            .filter(Boolean)
                            .join(" · "),
                    })),
                ),
                suggestion: { label: "Go to records requests", command: "go to requests" },
            };
        }
    }
}
