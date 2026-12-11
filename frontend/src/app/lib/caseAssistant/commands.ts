import { CASE_VIEWS, type CaseViewId } from "@mike/client";

/**
 * Command mode for the case assistant: what it understands while no NORA
 * model is connected (and always, as a fallback). It maps short typed
 * requests onto registry actions; anything it cannot place is answered
 * honestly instead of guessed at.
 */
export type CaseCommand =
    | { kind: "action"; actionId: "navigate"; params: { view: CaseViewId } }
    | { kind: "action"; actionId: "search_documents"; params: { query: string } }
    | { kind: "action"; actionId: "open_document"; params: { ref: string; page: number | null } }
    | {
          kind: "action";
          actionId: "list_documents" | "show_timeline" | "show_requirements" | "show_request_gaps";
          params: Record<string, never>;
      }
    | { kind: "help" }
    | { kind: "advice" }
    | { kind: "unknown"; text: string };

/** Extra words people use for each view, beyond its title. */
const VIEW_ALIASES: Record<CaseViewId, readonly string[]> = {
    cases: ["cases", "all cases", "case list", "home"],
    "case.overview": ["summary", "case overview", "top", "what needs me next"],
    "case.docket": ["docket", "docket load", "load docket", "load a court docket", "add", "upload"],
    "case.documents": ["documents", "docs", "files", "filings", "papers"],
    "case.requests": ["requests", "request gaps", "gaps"],
    "case.timeline": ["what happened", "events", "dates", "messages", "communications"],
    "case.orders": ["orders", "court order", "orders and requirements", "board"],
    "case.todos": ["to-dos", "todos", "to do", "deadlines", "requirements", "tasks"],
    "case.tracks": ["tracks", "visits", "visitation", "family time", "permanency", "plan", "barriers", "assistance"],
    "case.manifest": ["missing", "facts", "flags", "manifest", "facts and flags", "problems"],
    "case.proof": ["supported", "not yet proven", "evidence", "safety check"],
    "case.search": ["search box"],
    "case.write": ["draft", "drafting", "write a filing"],
    "case.scores": ["scores", "scoring", "export", "download"],
    "case.report": ["shared report", "sign off", "sign-off", "signoffs"],
    "case.people": ["sides", "people", "members", "invitations", "invite", "case settings"],
    packs: ["packs", "jurisdiction packs", "pack editor", "rule packs"],
    settings: ["preferences", "account"],
};

const ADVICE = /\b(should (i|we)|will (i|we) win|can (i|we) win|what should|is (it|this) legal|legal advice|my rights|sue|appeal (it|this)|what are my chances)\b/;
const HELP = /^(help|\?|what can you do\??|commands)$/;
const NAVIGATE = /^(?:go to|goto|take me to|navigate to|jump to|switch to|open the|open|show me the|show the)\s+(.+?)(?:\s+(?:tab|page|section|view))?$/;
const SEARCH = /^(?:search(?: for)?|find|look for|look up)\s+(.+)$/;
const OPEN_DOC = /^(?:open|show|view)\s+(?:document|doc|file|#)?\s*(.+?)\s+(?:at\s+)?(?:page|p\.?)\s*(\d{1,5})$/;
const OPEN_DOC_NO_PAGE = /^(?:open|view)\s+(?:document|doc|file)\s+(.+)$/;

function normalise(text: string): string {
    return text.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!]+$/, "");
}

/** The view a phrase names, if exactly one does. */
export function viewFromPhrase(phrase: string): CaseViewId | null {
    const wanted = normalise(phrase).replace(/^the /, "");
    for (const view of CASE_VIEWS) {
        if (view.title.toLowerCase() === wanted || view.id === wanted) return view.id;
    }
    for (const view of CASE_VIEWS) {
        if (VIEW_ALIASES[view.id].includes(wanted)) return view.id;
    }
    return null;
}

export function parseCaseCommand(input: string): CaseCommand {
    const text = normalise(input);
    if (!text) return { kind: "unknown", text: "" };
    if (HELP.test(text)) return { kind: "help" };
    if (ADVICE.test(text)) return { kind: "advice" };

    const search = SEARCH.exec(text);
    if (search) {
        // Keep the person's own casing and quotes out of the query.
        const query = input
            .trim()
            .replace(/^(?:search(?: for)?|find|look for|look up)\s+/i, "")
            .replace(/^["'“”]+|["'“”]+$/g, "")
            .trim();
        if (query) return { kind: "action", actionId: "search_documents", params: { query } };
    }

    const openDoc = OPEN_DOC.exec(text);
    if (openDoc) {
        return { kind: "action", actionId: "open_document", params: { ref: openDoc[1], page: Number(openDoc[2]) } };
    }
    const openDocNoPage = OPEN_DOC_NO_PAGE.exec(text);
    if (openDocNoPage) {
        return { kind: "action", actionId: "open_document", params: { ref: openDocNoPage[1], page: null } };
    }

    // Asking to see a list reads it into the rail; naming a place moves there.
    if (/^(list |show |what are |which )?(the )?(documents|docs|files)( are there)?\??$/.test(text)) {
        return { kind: "action", actionId: "list_documents", params: {} };
    }
    if (/^(show |what's on |what is on )?(the )?(case )?timeline\??$/.test(text)) {
        return { kind: "action", actionId: "show_timeline", params: {} };
    }
    if (/^(show |list |what are )?(the )?(orders|requirements|orders and requirements)\??$/.test(text)) {
        return { kind: "action", actionId: "show_requirements", params: {} };
    }
    if (/^(show |list |what's )?(the )?((records )?request(s)?( gaps)?|gaps|what('s| is) missing)\??$/.test(text)) {
        return { kind: "action", actionId: "show_request_gaps", params: {} };
    }

    const navigate = NAVIGATE.exec(text);
    if (navigate) {
        const view = viewFromPhrase(navigate[1]);
        if (view) return { kind: "action", actionId: "navigate", params: { view } };
    }
    const bareView = viewFromPhrase(text);
    if (bareView) return { kind: "action", actionId: "navigate", params: { view: bareView } };

    return { kind: "unknown", text: input.trim() };
}

/**
 * Pick the document a reference names: a number from the last list shown
 * ("3"), or words of its title. Returns null when none or several match, so
 * the rail asks instead of opening the wrong filing.
 */
export function resolveDocumentRef<T extends { id: string; title: string }>(
    ref: string,
    lastListed: readonly T[],
    all: readonly T[],
): T | null {
    const trimmed = ref.trim().replace(/^#/, "");
    if (/^\d+$/.test(trimmed)) {
        const index = Number(trimmed) - 1;
        return lastListed[index] ?? null;
    }
    const words = normalise(trimmed).split(" ").filter(Boolean);
    if (words.length === 0) return null;
    const matches = all.filter((doc) => {
        const title = doc.title.toLowerCase();
        return words.every((word) => title.includes(word));
    });
    return matches.length === 1 ? matches[0] : null;
}
