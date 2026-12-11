import { describe, expect, it, vi } from "vitest";
import type { CaseDocument } from "@/app/lib/mikeApi";
import { parseCaseCommand } from "./commands";
import { ADVICE_REPLY, runCaseCommand, type CaseAssistantApi } from "./runCommand";

function doc(id: string, title: string, extra: Partial<CaseDocument> = {}): CaseDocument {
    return { id, title, filed_on: null, withdrawn_at: null, visibility: "shared", page_count: 4, ...extra } as CaseDocument;
}

function fakeApi(overrides: Partial<CaseAssistantApi> = {}): CaseAssistantApi {
    return {
        listCaseDocuments: vi.fn(async () => [
            doc("d1", "Sample Order", { filed_on: "2026-01-02" }),
            doc("d2", "Sample Notice", { filed_on: "2026-03-04", visibility: "side" }),
            doc("d3", "Withdrawn Paper", { withdrawn_at: "2026-04-01" }),
        ]),
        searchCaseDocuments: vi.fn(async (_caseId: string, query: string) => ({
            query,
            mode: "keyword" as const,
            results: [
                {
                    case_document_id: "d1",
                    title: "Sample Order",
                    filed_on: null,
                    page: 3,
                    page_end: 3,
                    snippet: "the <<visit>> schedule",
                    matched: ["words" as const],
                    score: 1,
                },
            ],
            coverage: { visible: 2, indexed: 2, embedded: 0, no_text: 0, failed: 0 },
        })),
        getCaseTimeline: vi.fn(),
        getCaseBoard: vi.fn(),
        getCaseRequestGaps: vi.fn(),
        ...overrides,
    } as CaseAssistantApi;
}

const run = (text: string, api = fakeApi(), lastListed: CaseDocument[] = []) =>
    runCaseCommand(parseCaseCommand(text), { caseId: "case-1", api, lastListed });

describe("runCaseCommand", () => {
    it("cites the page every search result came from", async () => {
        const reply = await run("search for visit");
        expect(reply.items).toEqual([
            {
                text: "Sample Order",
                detail: "the visit schedule",
                cite: { caseDocumentId: "d1", title: "Sample Order", page: 3 },
            },
        ]);
    });

    it("lists open documents newest first and remembers them for 'open N'", async () => {
        const api = fakeApi();
        const listed = await run("list documents", api);
        expect(listed.items?.map((item) => item.text)).toEqual(["1. Sample Notice", "2. Sample Order"]);
        expect(listed.items?.[0].detail).toContain("your side only");

        const opened = await run("open 2 page 9", api, listed.listed);
        // Page is kept inside the document's length.
        expect(opened.items?.[0].cite).toEqual({ caseDocumentId: "d1", title: "Sample Order", page: 4 });
    });

    it("asks instead of guessing an unclear document", async () => {
        const reply = await run("open doc sample");
        expect(reply.items).toBeUndefined();
        expect(reply.suggestion?.command).toBe("list documents");
    });

    it("navigates without calling the API", async () => {
        const api = fakeApi();
        const reply = await run("go to scores", api);
        expect(reply.navigate).toBe("case.scores");
        expect(api.listCaseDocuments).not.toHaveBeenCalled();
    });

    it("answers advice questions with the fixed no-advice reply", async () => {
        expect(await run("should I appeal?")).toBe(ADVICE_REPLY);
    });

    it("cites the first usable page on a timeline event", async () => {
        const api = fakeApi({
            getCaseTimeline: vi.fn(async () => ({
                timeline: {
                    events: [
                        {
                            key: "k",
                            on: "2026-02-01",
                            source: "entry" as const,
                            kind: "case_fact",
                            title: "Hearing held",
                            side_id: "s",
                            visibility: "side" as const,
                            standing: null,
                            date_from: "occurred_on",
                            entry_id: "e",
                            case_document_id: null,
                            order_id: null,
                            citations: [
                                { case_document_id: "x", title: "Gone", page: 1, note: null, usable: false },
                                { case_document_id: "d1", title: "Sample Order", page: 2, note: null, usable: true },
                            ],
                        },
                    ],
                    undated: [],
                    limit: "",
                },
            })),
        });
        const reply = await run("timeline", api);
        expect(reply.items?.[0]).toMatchObject({
            text: "2026-02-01 · Hearing held",
            detail: "your side only",
            cite: { caseDocumentId: "d1", page: 2 },
        });
    });
});
