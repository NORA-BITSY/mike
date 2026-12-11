// NORA One case actions: the one list of everything a person can do in a
// case workbench, shared by the UI and the case assistant.
//
// The UI reads labels and view ids from here; the assistant reads the same
// entries as its tools. An action the assistant may take is an action the UI
// already offers, through the same API call, under the same signed-in
// person, so the assistant can never see or change more than that person
// can. See docs/nora-case-assistant.md.
//
// `effect` decides what the assistant may do on its own:
//   navigate  moves the screen; never changes a record.
//   read      fetches what the person can already open; never changes one.
//   change    writes a case record. The assistant only proposes it; the
//             person confirms on a card before the UI's own call runs.
//   send      shares, signs, exports or reaches outside the case. Proposed
//             like `change`; the person confirms by typing the action's
//             `confirmWord`, with the audience on the card.
//
// `phase` is the build phase that lets the assistant use the action. The UI
// does not depend on it. Phase 1 is navigation and reading only.
//
// The backend keeps a generated copy for the model's tool list (phase 2);
// a drift test compares the two. Edit this file, not the copy.

export type CaseActionEffect = "navigate" | "read" | "change" | "send";

/** Where an action lives in the litigation lifecycle. */
export type CaseActionArea =
    | "case"
    | "documents"
    | "orders"
    | "requests"
    | "tracking"
    | "proof"
    | "reports"
    | "settings";

export type CaseActionParam = {
    name: string;
    type: "string" | "integer" | "boolean";
    required?: boolean;
    description: string;
    /** Allowed values, when the parameter is one of a fixed set. */
    values?: readonly string[];
};

export type CaseAction = {
    id: string;
    area: CaseActionArea;
    effect: CaseActionEffect;
    title: string;
    /** One sentence, written for the person and the model alike. */
    summary: string;
    params: readonly CaseActionParam[];
    /** The page or API call the UI uses for this action. */
    via: string;
    phase: 1 | 2 | 3 | 4;
    /**
     * For `send` actions: the word the person types to confirm, so nothing
     * leaves the case on one stray click.
     */
    confirmWord?: string;
};

/**
 * Places in the workbench a person can be taken to. The navigation layout
 * decides where each one is drawn; these ids are the contract between it
 * and the assistant.
 */
export const CASE_VIEWS = [
    { id: "cases", title: "All cases", scope: "app" },
    { id: "case.overview", title: "Case overview", scope: "case" },
    { id: "case.search", title: "Search", scope: "case" },
    { id: "case.documents", title: "Documents", scope: "case" },
    { id: "case.docket", title: "Docket load", scope: "case" },
    { id: "case.orders", title: "Orders and requirements", scope: "case" },
    { id: "case.manifest", title: "Facts and flags", scope: "case" },
    { id: "case.requests", title: "Records requests", scope: "case" },
    { id: "case.tracks", title: "Tracks", scope: "case" },
    { id: "case.scores", title: "Scores", scope: "case" },
    { id: "case.report", title: "Report", scope: "case" },
    { id: "case.people", title: "Sides and invitations", scope: "case" },
    { id: "packs", title: "Jurisdiction packs", scope: "app" },
    { id: "settings", title: "Settings", scope: "app" },
] as const;

export type CaseViewId = (typeof CASE_VIEWS)[number]["id"];

const VIEW_IDS = CASE_VIEWS.map((view) => view.id);

const VISIBILITY = {
    name: "visibility",
    type: "string",
    required: true,
    description: "Who can see it: only your side, or every side on the case.",
    values: ["side", "shared"],
} as const satisfies CaseActionParam;

const DOC = {
    name: "case_document_id",
    type: "string",
    required: true,
    description: "The case document, as listed or searched.",
} as const satisfies CaseActionParam;

export const CASE_ACTIONS: readonly CaseAction[] = [
    // Navigation
    {
        id: "navigate",
        area: "case",
        effect: "navigate",
        title: "Go to a part of the workbench",
        summary: "Move the screen to one view of the case or the app.",
        params: [{ name: "view", type: "string", required: true, description: "The view to show.", values: VIEW_IDS }],
        via: "client navigation",
        phase: 1,
    },
    {
        id: "open_document",
        area: "documents",
        effect: "navigate",
        title: "Open a document at a page",
        summary: "Open a case document as filed, at the given page.",
        params: [DOC, { name: "page", type: "integer", description: "1-based page; the first page when left out." }],
        via: "GET /cases/:caseId/documents/:caseDocumentId/file",
        phase: 1,
    },

    // Reading
    {
        id: "search_documents",
        area: "documents",
        effect: "read",
        title: "Search the case documents",
        summary: "Find words or topics in every document you can open, with the page each was found on.",
        params: [{ name: "query", type: "string", required: true, description: "What to look for." }],
        via: "GET /cases/:caseId/search",
        phase: 1,
    },
    {
        id: "list_documents",
        area: "documents",
        effect: "read",
        title: "List the case documents",
        summary: "List the documents you can open on this case, newest filing first.",
        params: [],
        via: "GET /cases/:caseId/documents",
        phase: 1,
    },
    {
        id: "show_timeline",
        area: "proof",
        effect: "read",
        title: "Show the case timeline",
        summary: "List dated events from records you can see, each with the documents it cites.",
        params: [],
        via: "GET /cases/:caseId/timeline",
        phase: 1,
    },
    {
        id: "show_requirements",
        area: "orders",
        effect: "read",
        title: "Show orders and requirements",
        summary: "List recorded orders and the requirements read from them, with how far each has got.",
        params: [],
        via: "GET /cases/:caseId/board",
        phase: 1,
    },
    {
        id: "show_request_gaps",
        area: "requests",
        effect: "read",
        title: "Show records request gaps",
        summary: "List your side's records requests and what is still missing from each.",
        params: [],
        via: "GET /cases/:caseId/request-gaps",
        phase: 1,
    },
    {
        id: "show_manifest",
        area: "proof",
        effect: "read",
        title: "Show facts and flags",
        summary: "List recorded case facts and open flags.",
        params: [],
        via: "GET /cases/:caseId/manifest",
        phase: 2,
    },
    {
        id: "show_tracks",
        area: "tracking",
        effect: "read",
        title: "Show tracks",
        summary: "Summarize visitation, permanency, barriers, assistance and communications tracks.",
        params: [],
        via: "GET /cases/:caseId/tracks",
        phase: 2,
    },
    {
        id: "show_record_status",
        area: "orders",
        effect: "read",
        title: "Show filing and order status",
        summary: "Show whether each filing or order is operative, and the record it rests on.",
        params: [],
        via: "GET /cases/:caseId/record-status",
        phase: 2,
    },
    {
        id: "show_proposals",
        area: "documents",
        effect: "read",
        title: "Show docket proposals",
        summary: "List the private proposals the docket load made for your side to review.",
        params: [],
        via: "GET /cases/:caseId/proposals",
        phase: 2,
    },
    {
        id: "show_scores",
        area: "reports",
        effect: "read",
        title: "Show scores",
        summary: "Show the jurisdiction pack's scoring items for this case.",
        params: [],
        via: "GET /cases/:caseId/scores",
        phase: 2,
    },
    {
        id: "show_report",
        area: "reports",
        effect: "read",
        title: "Show the shared report",
        summary: "Show the shared report and who has signed off on it.",
        params: [],
        via: "GET /cases/:caseId/report",
        phase: 2,
    },
    {
        id: "safety_check",
        area: "proof",
        effect: "read",
        title: "Check wording before filing",
        summary: "Check a draft for wording that could hurt you, such as threats or legal conclusions. Nothing is saved.",
        params: [{ name: "text", type: "string", required: true, description: "The draft text." }],
        via: "POST /cases/:caseId/safety-check",
        phase: 2,
    },

    // Changes: proposed by the assistant, confirmed by the person.
    {
        id: "record_fact",
        area: "proof",
        effect: "change",
        title: "Record a case fact",
        summary: "Record one fact the jurisdiction pack names (such as a hearing date), with where it comes from.",
        params: [
            VISIBILITY,
            { name: "fact", type: "string", required: true, description: "The fact's name in the jurisdiction pack." },
            { name: "value", type: "string", required: true, description: "The fact's value as the record states it." },
            { name: "detail", type: "string", description: "Where it comes from: document title and page." },
        ],
        via: "POST /cases/:caseId/facts",
        phase: 3,
    },
    {
        id: "respond_to_entry",
        area: "proof",
        effect: "change",
        title: "Confirm, dispute or comment on an entry",
        summary: "Answer another record on the case.",
        params: [{ name: "entry_id", type: "string", required: true, description: "The record answered." }, { name: "response", type: "string", required: true, description: "The kind of answer.", values: ["confirm", "dispute", "comment"] }, { name: "text", type: "string", description: "What you say." }],
        via: "POST /cases/:caseId/entries/:entryId/responses",
        phase: 3,
    },
    {
        id: "adopt_proposal",
        area: "documents",
        effect: "change",
        title: "Adopt a docket proposal",
        summary: "Turn one private docket proposal into a record of your side.",
        params: [{ name: "entry_id", type: "string", required: true, description: "The proposal." }],
        via: "POST /cases/:caseId/proposals/:entryId/adopt",
        phase: 3,
    },
    {
        id: "classify_document",
        area: "documents",
        effect: "change",
        title: "Set a document's type",
        summary: "Record what kind of filing a document is.",
        params: [DOC, VISIBILITY, { name: "document_type_id", type: "string", required: true, description: "A document type id from the jurisdiction pack." }],
        via: "POST /cases/:caseId/documents/:caseDocumentId/type",
        phase: 3,
    },
    {
        id: "record_order_status",
        area: "orders",
        effect: "change",
        title: "Record a filing or order status event",
        summary: "Record that a filing or order was signed, entered, stayed, vacated or superseded, citing the record.",
        params: [DOC, { name: "event", type: "string", required: true, description: "What happened." }, { name: "occurred_on", type: "string", description: "Date, YYYY-MM-DD." }],
        via: "POST /cases/:caseId/documents/:caseDocumentId/record-events",
        phase: 3,
    },
    {
        id: "record_order",
        area: "orders",
        effect: "change",
        title: "Record an order",
        summary: "Record a court order and its clauses. The person checks the filled-in form and saves it.",
        params: [
            VISIBILITY,
            { name: "title", type: "string", required: true, description: "Order title." },
            {
                name: "order_kind",
                type: "string",
                description: "The kind of order.",
                values: ["temporary_custody", "dispositional", "permanency", "revision", "change_of_placement", "visitation", "other"],
            },
            { name: "signed_on", type: "string", description: "Date signed, YYYY-MM-DD." },
            { name: "clauses", type: "string", description: "The order's clauses, one per line, each starting with its number as written." },
            { ...DOC, required: false },
        ],
        via: "POST /cases/:caseId/orders",
        phase: 3,
    },
    {
        id: "record_requirement",
        area: "orders",
        effect: "change",
        title: "Record a requirement",
        summary: "Record what an order or plan requires, of whom and by when. The person checks the filled-in form and saves it.",
        params: [
            VISIBILITY,
            { name: "action", type: "string", required: true, description: "What must be done." },
            { name: "obligor_kind", type: "string", description: "Which side must do it.", values: ["parent", "agency", "child", "court"] },
            { name: "basis", type: "string", description: "Where it comes from, when not an order clause.", values: ["case_plan", "statute", "agreement", "other"] },
            {
                name: "category",
                type: "string",
                description: "What kind of requirement it is.",
                values: ["condition_for_return", "service", "visitation", "testing", "assessment", "communication", "court_action", "other"],
            },
            { name: "due_on", type: "string", description: "Due date, YYYY-MM-DD." },
            { name: "standard", type: "string", description: "How completion is judged, as written." },
        ],
        via: "POST /cases/:caseId/requirements",
        phase: 3,
    },
    {
        id: "add_stage_claim",
        area: "orders",
        effect: "change",
        title: "Claim a requirement stage",
        summary: "Record that a requirement reached a stage. The person checks the filled-in form and saves it.",
        params: [
            VISIBILITY,
            { name: "requirement_id", type: "string", required: true, description: "The requirement." },
            {
                name: "stage",
                type: "string",
                required: true,
                description: "The stage reached.",
                values: ["communicated", "enabled", "attempted", "completed", "verified"],
            },
            { name: "claim", type: "string", description: "How far it was met.", values: ["met", "partly_met", "not_met", "not_applicable"] },
            { name: "as_of", type: "string", description: "Date, YYYY-MM-DD." },
            { name: "detail", type: "string", description: "What happened, in a sentence." },
        ],
        via: "POST /cases/:caseId/requirements/:requirementId/claims",
        phase: 3,
    },
    {
        id: "record_request",
        area: "requests",
        effect: "change",
        title: "Record a records request",
        summary: "Record a request your side sent and the items you expect. The person checks the filled-in form and saves it.",
        params: [
            { name: "title", type: "string", required: true, description: "What was asked for." },
            { name: "sent_on", type: "string", description: "Date sent, YYYY-MM-DD." },
            { name: "expected", type: "string", description: "The items expected back, one per line." },
        ],
        via: "POST /cases/:caseId/requests",
        phase: 3,
    },
    {
        id: "record_receipt",
        area: "requests",
        effect: "change",
        title: "Record what a request returned",
        summary: "Record the items received in answer to a records request.",
        params: [VISIBILITY, { name: "request_entry_id", type: "string", required: true, description: "The request." }, { name: "received_on", type: "string", required: true, description: "Date received, YYYY-MM-DD." }],
        via: "POST /cases/:caseId/requests/:entryId/receipts",
        phase: 3,
    },
    {
        id: "resolve_flag",
        area: "proof",
        effect: "change",
        title: "Resolve a flag",
        summary: "Record how a flag was dealt with.",
        params: [
            VISIBILITY,
            { name: "flag_key", type: "string", required: true, description: "The flag, as the manifest lists it." },
            { name: "state", type: "string", required: true, description: "How it ends.", values: ["resolved", "not_applicable"] },
            { name: "reason", type: "string", required: true, description: "Why, in a sentence." },
        ],
        via: "POST /cases/:caseId/flag-resolutions",
        phase: 3,
    },
    {
        id: "record_track_entry",
        area: "tracking",
        effect: "change",
        title: "Add a track entry",
        summary: "Record a visit, barrier, assistance request or communication.",
        params: [VISIBILITY, { name: "track", type: "string", required: true, description: "The track.", values: ["visitation", "permanency", "barriers", "assistance", "communications"] }, { name: "text", type: "string", required: true, description: "What happened." }],
        via: "POST /cases/:caseId/tracks/:track",
        phase: 3,
    },
    {
        id: "withdraw_entry",
        area: "proof",
        effect: "change",
        title: "Withdraw your own entry",
        summary: "Withdraw a record your side made. It stays in the history as withdrawn.",
        params: [{ name: "entry_id", type: "string", required: true, description: "The record." }],
        via: "POST /cases/:caseId/entries/:entryId/withdraw",
        phase: 3,
    },

    // Sending, sharing, signing, exporting: proposed and confirmed, audience shown.
    {
        id: "upload_document",
        area: "documents",
        effect: "send",
        title: "File a document to the case",
        summary: "Add a file to the case, for your side or every side.",
        params: [VISIBILITY],
        via: "POST /cases/:caseId/documents",
        phase: 4,
        confirmWord: "file",
    },
    {
        id: "import_dropbox",
        area: "documents",
        effect: "send",
        title: "Import from Dropbox",
        summary: "Bring files from your Dropbox folder into the case.",
        params: [VISIBILITY, { name: "folder", type: "string", required: true, description: "Dropbox folder path." }],
        via: "POST /cases/:caseId/documents/dropbox-import",
        phase: 4,
        confirmWord: "import",
    },
    {
        id: "load_docket",
        area: "documents",
        effect: "send",
        title: "Load a docket",
        summary: "Split and read a docket file into private proposals.",
        params: [DOC],
        via: "POST /cases/:caseId/docket/load",
        phase: 4,
        confirmWord: "load",
    },
    {
        id: "sign_report",
        area: "reports",
        effect: "send",
        title: "Sign off on the shared report",
        summary: "Sign the shared report as it stands, for every side to see.",
        params: [
            { name: "as_of", type: "string", required: true, description: "The report date signed, YYYY-MM-DD." },
            { name: "statement", type: "string", description: "A short statement shown with the sign-off." },
        ],
        via: "POST /cases/:caseId/report/signoffs",
        phase: 4,
        confirmWord: "sign",
    },
    {
        id: "export_record",
        area: "reports",
        effect: "send",
        title: "Export the case record",
        summary: "Download the case record as JSON or CSV.",
        params: [
            { name: "format", type: "string", required: true, description: "File format.", values: ["json", "csv"] },
            { name: "as_of", type: "string", description: "The record as of this date, YYYY-MM-DD; today when left out." },
        ],
        via: "GET /cases/:caseId/export",
        phase: 4,
        confirmWord: "export",
    },
    {
        id: "export_collection",
        area: "reports",
        effect: "send",
        title: "Export a document collection",
        summary: "Download chosen documents as one collection.",
        params: [],
        via: "GET /cases/:caseId/export/collection",
        phase: 4,
        confirmWord: "export",
    },
    {
        id: "invite_member",
        area: "case",
        effect: "send",
        title: "Invite someone to the case",
        summary: "Send an invitation by email to join your side of the case.",
        params: [
            { name: "email", type: "string", required: true, description: "Their email address." },
            {
                name: "role",
                type: "string",
                required: true,
                description: "Their role on the case.",
                values: ["party", "counsel", "staff", "supervisor", "advocate", "judicial_officer", "clerk"],
            },
        ],
        via: "POST /cases/:caseId/invitations",
        phase: 4,
        confirmWord: "invite",
    },
];

export function caseActionById(id: string): CaseAction | null {
    return CASE_ACTIONS.find((action) => action.id === id) ?? null;
}

/** The person must confirm before the action runs. */
export function caseActionNeedsConfirmation(action: Pick<CaseAction, "effect">): boolean {
    return action.effect === "change" || action.effect === "send";
}

/**
 * True when what the person typed confirms the action. Only `send` actions
 * ask for a typed word; any other action is confirmed by its button alone.
 */
export function caseActionConfirmed(action: Pick<CaseAction, "effect" | "confirmWord">, typed: string | null | undefined): boolean {
    if (action.effect !== "send") return true;
    if (!action.confirmWord) return false;
    return (typed ?? "").trim().toLowerCase() === action.confirmWord;
}

/** Actions the assistant may use once `phase` is built. */
export function caseActionsThroughPhase(phase: number): CaseAction[] {
    return CASE_ACTIONS.filter((action) => action.phase <= phase);
}

export function isCaseViewId(value: string): value is CaseViewId {
    return (VIEW_IDS as readonly string[]).includes(value);
}
