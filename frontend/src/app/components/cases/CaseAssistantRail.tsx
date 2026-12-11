"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { FileText, MessageSquare, Send, X } from "lucide-react";
import { PillButtonUI } from "@mike/ui";
import {
    getCaseBoard,
    getCaseRequestGaps,
    getCaseTimeline,
    listCaseDocuments,
    searchCaseDocuments,
    type CaseDocument,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";
import { parseCaseCommand } from "@/app/lib/caseAssistant/commands";
import {
    HELP_REPLY,
    runCaseCommand,
    type CaseAssistantApi,
    type RailCitation,
    type RailReply,
} from "@/app/lib/caseAssistant/runCommand";
import { caseViewTarget } from "@/app/lib/caseAssistant/views";
import { openCaseDocumentAtPage } from "./CaseSearch";

const API: CaseAssistantApi = {
    listCaseDocuments,
    searchCaseDocuments,
    getCaseTimeline,
    getCaseBoard,
    getCaseRequestGaps,
};

const MAX_INPUT = 500;
const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-1";

type RailMessageBody = { role: "person"; text: string } | { role: "assistant"; reply: RailReply; error?: boolean };
type RailMessage = RailMessageBody & { id: number };

/**
 * The case assistant, in a rail beside the workbench. Phase 1: it moves
 * around and reads, through the same calls the workbench makes as the
 * signed-in person, so it sees exactly what they see. Nothing typed here is
 * stored or sent to a model. See docs/nora-case-assistant.md.
 */
export function CaseAssistantRail({ caseId, onClose }: { caseId: string; onClose?: () => void }) {
    const router = useRouter();
    const [messages, setMessages] = useState<RailMessage[]>([{ id: 0, role: "assistant", reply: HELP_REPLY }]);
    const [input, setInput] = useState("");
    const [busy, setBusy] = useState(false);
    const [openError, setOpenError] = useState<string | null>(null);
    const lastListed = useRef<CaseDocument[]>([]);
    const nextId = useRef(1);
    const endRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        endRef.current?.scrollIntoView?.({ block: "end" });
    }, [messages]);

    function moveTo(view: NonNullable<RailReply["navigate"]>) {
        const target = caseViewTarget(view, caseId);
        if (target.kind === "route") {
            router.push(target.href);
            return;
        }
        const heading = document.getElementById(target.elementId);
        if (!heading) {
            push({ role: "assistant", reply: { text: "That part of the case isn't shown to you here." } });
            return;
        }
        heading.scrollIntoView({ behavior: "smooth", block: "start" });
        if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
        heading.focus({ preventScroll: true });
    }

    function push(message: RailMessageBody) {
        const id = nextId.current++;
        setMessages((current) => [...current, { ...message, id }]);
    }

    async function run(text: string) {
        const trimmed = text.trim().slice(0, MAX_INPUT);
        if (!trimmed || busy) return;
        push({ role: "person", text: trimmed });
        setInput("");
        setBusy(true);
        try {
            const reply = await runCaseCommand(parseCaseCommand(trimmed), {
                caseId,
                api: API,
                lastListed: lastListed.current,
            });
            if (reply.listed) lastListed.current = reply.listed;
            push({ role: "assistant", reply });
            if (reply.navigate) moveTo(reply.navigate);
        } catch (error) {
            push({
                role: "assistant",
                reply: { text: userFacingApiError(error, "I couldn't load that. Try again in a moment.") },
                error: true,
            });
        } finally {
            setBusy(false);
        }
    }

    async function openCitation(cite: RailCitation) {
        setOpenError(null);
        try {
            await openCaseDocumentAtPage(caseId, cite.caseDocumentId, cite.page);
        } catch (error) {
            setOpenError(userFacingApiError(error, "Could not open that document."));
        }
    }

    function submit(event: FormEvent) {
        event.preventDefault();
        void run(input);
    }

    return (
        <section aria-labelledby="case-assistant-heading" className="flex h-full min-h-0 flex-col bg-white">
            <header className="flex items-center gap-2 border-b border-gray-200 px-4 py-3">
                <MessageSquare className="h-4 w-4 text-gray-500" aria-hidden />
                <h2 id="case-assistant-heading" className="min-w-0 flex-1 text-sm font-medium text-gray-900">
                    Case assistant
                </h2>
                {onClose ? (
                    <button
                        type="button"
                        aria-label="Close the case assistant"
                        onClick={onClose}
                        className={cn("rounded p-1 text-gray-500 hover:bg-gray-100", FOCUS_RING)}
                    >
                        <X className="h-4 w-4" aria-hidden />
                    </button>
                ) : null}
            </header>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3" aria-live="polite">
                {messages.map((message) =>
                    message.role === "person" ? (
                        <p key={message.id} className="ml-6 break-words rounded-lg bg-gray-100 px-3 py-2 text-sm text-gray-900">
                            {message.text}
                        </p>
                    ) : (
                        <div key={message.id} className="space-y-2 text-sm text-gray-800">
                            <p className={cn("break-words", message.error && "text-red-700")} role={message.error ? "alert" : undefined}>
                                {message.reply.text}
                            </p>
                            {message.reply.items?.length ? (
                                <ul className="space-y-1.5">
                                    {message.reply.items.map((item, index) => (
                                        <li key={index} className="break-words">
                                            <span className="text-gray-900">{item.text}</span>
                                            {item.detail ? <span className="block text-xs text-gray-500">{item.detail}</span> : null}
                                            {item.cite ? (
                                                <button
                                                    type="button"
                                                    onClick={() => void openCitation(item.cite!)}
                                                    className={cn(
                                                        "mt-0.5 inline-flex items-center gap-1 rounded text-xs font-medium text-blue-700 hover:underline",
                                                        FOCUS_RING,
                                                    )}
                                                >
                                                    <FileText className="h-3 w-3" aria-hidden />
                                                    {item.cite.title}, page {item.cite.page}
                                                    <span className="sr-only"> (opens the document in a new tab)</span>
                                                </button>
                                            ) : null}
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                            {message.reply.more ? (
                                <p className="text-xs text-gray-500">
                                    And {message.reply.more} more. Narrow the request, or go to that part of the case to see them all.
                                </p>
                            ) : null}
                            {message.reply.suggestion ? (
                                <PillButtonUI tone="white" size="xs" disabled={busy} onClick={() => void run(message.reply.suggestion!.command)}>
                                    {message.reply.suggestion.label}
                                </PillButtonUI>
                            ) : null}
                        </div>
                    ),
                )}
                {busy ? <p className="text-xs text-gray-500">Working…</p> : null}
                {openError ? (
                    <p className="text-xs text-red-700" role="alert">
                        {openError}
                    </p>
                ) : null}
                <div ref={endRef} />
            </div>

            <form onSubmit={submit} className="space-y-2 border-t border-gray-200 px-4 py-3">
                <label htmlFor="case-assistant-input" className="sr-only">
                    Ask the case assistant
                </label>
                <div className="flex items-center gap-2">
                    <input
                        id="case-assistant-input"
                        value={input}
                        maxLength={MAX_INPUT}
                        onChange={(event) => setInput(event.target.value)}
                        placeholder="Try: search for visit schedule"
                        autoComplete="off"
                        className={cn(
                            "min-w-0 flex-1 rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-900 placeholder:text-gray-400",
                            FOCUS_RING,
                        )}
                    />
                    <button
                        type="submit"
                        aria-label="Send"
                        disabled={busy || !input.trim()}
                        className={cn("rounded-md p-2 text-gray-700 hover:bg-gray-100 disabled:opacity-40", FOCUS_RING)}
                    >
                        <Send className="h-4 w-4" aria-hidden />
                    </button>
                </div>
                <p className="text-xs text-gray-500">
                    Shows only what you can already open. Not legal advice. Nothing here is saved.
                </p>
            </form>
        </section>
    );
}
