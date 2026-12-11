"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { FileText, MessageSquare, Send, Trash2, X } from "lucide-react";
import { PillButtonUI } from "@mike/ui";
import { isCaseViewId, type CaseViewId } from "@mike/client";
import {
    clearCaseAssistant,
    decideCaseAssistantProposal,
    getCaseAssistant,
    getCaseBoard,
    getCaseRequestGaps,
    getCaseTimeline,
    listCaseDocuments,
    searchCaseDocuments,
    sendCaseAssistantTurn,
    type CaseAssistantCommandReason,
    type CaseAssistantMessage,
    type CaseAssistantProposal,
    type CaseDocument,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";
import { parseCaseCommand } from "@/app/lib/caseAssistant/commands";
import { offerCasePrefill, PREFILL_SAVED_EVENT } from "@/app/lib/caseAssistant/prefill";
import {
    describeProposal,
    proposalExecutor,
    proposalFillView,
    proposalFormView,
} from "@/app/lib/caseAssistant/proposals";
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
const MUTED = "text-xs text-gray-500";

/** Why the rail answered in command mode, said once. */
const REASON_TEXT: Record<CaseAssistantCommandReason, string> = {
    no_model: "NORA models are not connected yet, so I understand short requests only.",
    daily_limit: "You've used today's assistant turns. Short requests still work until tomorrow.",
    spend_cap: "The assistant has reached today's limit for everyone. Short requests still work until tomorrow.",
    model_failed: "The NORA model didn't answer just now, so I answered as a short request.",
};

type RailMessageBody =
    | { role: "person"; text: string }
    | { role: "assistant"; reply: RailReply; error?: boolean }
    | { role: "model"; message: CaseAssistantMessage };
type RailMessage = RailMessageBody & { id: string };

/**
 * The case assistant, in a rail beside the workbench. With a NORA model it
 * answers in words, citing document pages, and proposes changes on cards
 * the person confirms; without one it understands short requests (command
 * mode). Either way it reads and changes only through the calls the
 * workbench makes as the signed-in person. See docs/nora-case-assistant.md.
 */
export function CaseAssistantRail({ caseId, onClose }: { caseId: string; onClose?: () => void }) {
    const router = useRouter();
    const [messages, setMessages] = useState<RailMessage[]>([{ id: "help", role: "assistant", reply: HELP_REPLY }]);
    const [modelMode, setModelMode] = useState(false);
    const [turnsLeft, setTurnsLeft] = useState<number | null>(null);
    const [input, setInput] = useState("");
    const [busy, setBusy] = useState(false);
    // Proposals being confirmed or declined, so a second click never sends twice.
    const deciding = useRef(new Set<string>());
    // Proposals whose change already ran; a retry only records the decision.
    const executed = useRef(new Set<string>());
    // Proposals whose form the rail filled in, waiting for the person to save it.
    const [filled, setFilled] = useState<Set<string>>(new Set());
    const [notice, setNotice] = useState<string | null>(null);
    const [titles, setTitles] = useState<Record<string, string>>({});
    const lastListed = useRef<CaseDocument[]>([]);
    const toldReason = useRef<CaseAssistantCommandReason | null>(null);
    const nextId = useRef(1);
    const endRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        endRef.current?.scrollIntoView?.({ block: "end" });
    }, [messages]);

    const loadTitles = useCallback(async () => {
        try {
            const docs = await listCaseDocuments(caseId);
            setTitles(Object.fromEntries(docs.map((doc) => [doc.id, doc.title])));
        } catch {
            // Citations then show "Document" until the next answer; nothing else depends on titles.
        }
    }, [caseId]);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            try {
                const state = await getCaseAssistant(caseId);
                if (cancelled) return;
                setTurnsLeft(state.turns_left);
                if (state.mode === "model") {
                    setModelMode(true);
                    if (state.messages.length > 0) {
                        setMessages(
                            state.messages.map((message) =>
                                message.role === "person"
                                    ? { id: message.id, role: "person", text: message.text ?? "" }
                                    : { id: message.id, role: "model", message },
                            ),
                        );
                        void loadTitles();
                    } else {
                        setMessages([
                            {
                                id: "hello",
                                role: "assistant",
                                reply: {
                                    text: "Ask about this case, or ask me to take you somewhere. I show only what you can already open, with the page it comes from.",
                                },
                            },
                        ]);
                    }
                }
            } catch {
                // No assistant on this server yet: command mode, as the first message says.
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [caseId, loadTitles]);

    function push(message: RailMessageBody) {
        const id = `local-${nextId.current++}`;
        setMessages((current) => [...current, { ...message, id }]);
    }

    function moveTo(view: CaseViewId) {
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

    async function runCommand(text: string) {
        const reply = await runCaseCommand(parseCaseCommand(text), {
            caseId,
            api: API,
            lastListed: lastListed.current,
        });
        if (reply.listed) lastListed.current = reply.listed;
        push({ role: "assistant", reply });
        if (reply.navigate) moveTo(reply.navigate);
    }

    async function run(text: string) {
        const trimmed = text.trim().slice(0, MAX_INPUT);
        if (!trimmed || busy) return;
        setInput("");
        setBusy(true);
        try {
            if (modelMode) {
                const turn = await sendCaseAssistantTurn(caseId, trimmed);
                if (turn.mode === "model") {
                    setTurnsLeft(turn.turns_left);
                    setMessages((current) => [
                        ...current,
                        { id: turn.person.id, role: "person", text: trimmed },
                        { id: turn.assistant.id, role: "model", message: turn.assistant },
                    ]);
                    void loadTitles();
                    for (const effect of turn.assistant.effects ?? []) {
                        if (effect.kind === "navigate" && isCaseViewId(effect.view)) moveTo(effect.view);
                    }
                    return;
                }
                push({ role: "person", text: trimmed });
                if (toldReason.current !== turn.reason) {
                    toldReason.current = turn.reason;
                    push({ role: "assistant", reply: { text: REASON_TEXT[turn.reason] } });
                }
                await runCommand(trimmed);
                return;
            }
            push({ role: "person", text: trimmed });
            await runCommand(trimmed);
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
        setNotice(null);
        try {
            await openCaseDocumentAtPage(caseId, cite.caseDocumentId, cite.page);
        } catch (error) {
            setNotice(userFacingApiError(error, "Could not open that document."));
        }
    }

    // A form the rail filled in was saved: show its card as done.
    useEffect(() => {
        const saved = (event: Event) => {
            const proposalId = (event as CustomEvent<{ proposalId: string }>).detail?.proposalId;
            if (!proposalId) return;
            setMessages((current) =>
                current.map((entry) =>
                    entry.role === "model" && entry.message.proposals?.some((proposal) => proposal.id === proposalId)
                        ? {
                              ...entry,
                              message: {
                                  ...entry.message,
                                  proposals: entry.message.proposals.map((proposal) =>
                                      proposal.id === proposalId ? { ...proposal, status: "confirmed" as const } : proposal,
                                  ),
                              },
                          }
                        : entry,
                ),
            );
        };
        window.addEventListener(PREFILL_SAVED_EVENT, saved);
        return () => window.removeEventListener(PREFILL_SAVED_EVENT, saved);
    }, []);

    function updateProposal(messageId: string, proposalId: string, status: CaseAssistantProposal["status"]) {
        setMessages((current) =>
            current.map((entry) =>
                entry.id === messageId && entry.role === "model"
                    ? {
                          ...entry,
                          message: {
                              ...entry.message,
                              proposals: entry.message.proposals?.map((proposal) =>
                                  proposal.id === proposalId ? { ...proposal, status } : proposal,
                              ),
                          },
                      }
                    : entry,
            ),
        );
    }

    async function decide(messageId: string, proposal: CaseAssistantProposal, confirmed: boolean, typed?: string) {
        if (deciding.current.has(proposal.id)) return;
        deciding.current.add(proposal.id);
        setNotice(null);
        try {
            if (confirmed) {
                const execute = proposalExecutor(proposal.action_id);
                if (!execute) return;
                // The ordinary case route makes the change and records it;
                // only then is the proposal marked confirmed.
                if (!executed.current.has(proposal.id)) {
                    await execute(caseId, proposal.params);
                    executed.current.add(proposal.id);
                }
                await (typed === undefined
                    ? decideCaseAssistantProposal(caseId, proposal.id, "confirmed")
                    : decideCaseAssistantProposal(caseId, proposal.id, "confirmed", typed));
                updateProposal(messageId, proposal.id, "confirmed");
            } else {
                await decideCaseAssistantProposal(caseId, proposal.id, "declined");
                updateProposal(messageId, proposal.id, "declined");
            }
        } catch (error) {
            const fallback = !confirmed
                ? "Could not dismiss that."
                : executed.current.has(proposal.id)
                  ? "It was done, but the conversation could not note it. Try Confirm again to note it."
                  : "That was not done.";
            setNotice(userFacingApiError(error, fallback));
        } finally {
            deciding.current.delete(proposal.id);
        }
    }

    async function clear() {
        setNotice(null);
        try {
            await clearCaseAssistant(caseId);
            setMessages([{ id: "cleared", role: "assistant", reply: { text: "Conversation cleared." } }]);
        } catch (error) {
            setNotice(userFacingApiError(error, "Could not clear the conversation."));
        }
    }

    function submit(event: FormEvent) {
        event.preventDefault();
        void run(input);
    }

    const citeButton = (cite: RailCitation) => (
        <button
            type="button"
            onClick={() => void openCitation(cite)}
            className={cn(
                "mt-0.5 inline-flex items-center gap-1 rounded text-xs font-medium text-blue-700 hover:underline",
                FOCUS_RING,
            )}
        >
            <FileText className="h-3 w-3" aria-hidden />
            {cite.title}, page {cite.page}
            <span className="sr-only"> (opens the document in a new tab)</span>
        </button>
    );

    function renderModel(entry: RailMessage & { role: "model" }) {
        const message = entry.message;
        return (
            <div className="space-y-2 text-sm text-gray-800">
                {(message.blocks ?? []).map((block, index) => (
                    <div key={index} className="break-words">
                        <p className={cn(block.kind === "note" && "text-gray-600", block.unsupported && "text-gray-500")}>
                            {block.text}
                        </p>
                        {block.unsupported ? <p className={MUTED}>No source in the record for this.</p> : null}
                        {block.caution ? <p className="text-xs text-amber-800">{block.caution}</p> : null}
                        {block.cites.map((cite) => (
                            <div key={`${cite.case_document_id}:${cite.page}`}>
                                {citeButton({
                                    caseDocumentId: cite.case_document_id,
                                    title: titles[cite.case_document_id] ?? "Document",
                                    page: cite.page,
                                })}
                            </div>
                        ))}
                    </div>
                ))}
                {(message.effects ?? []).map((effect, index) =>
                    effect.kind === "open_document" ? (
                        <div key={`effect-${index}`}>
                            {citeButton({
                                caseDocumentId: effect.case_document_id,
                                title: titles[effect.case_document_id] ?? "Document",
                                page: effect.page,
                            })}
                        </div>
                    ) : null,
                )}
                {(message.proposals ?? []).map((proposal) => (
                    <ProposalCard
                        key={proposal.id}
                        proposal={proposal}
                        titles={titles}
                        busy={busy}
                        onConfirm={(typed) => void decide(entry.id, proposal, true, typed)}
                        onDecline={() => void decide(entry.id, proposal, false)}
                        onOpenForm={(view) => moveTo(view)}
                        onFillForm={(view) => {
                            offerCasePrefill(caseId, proposal.id, proposal.action_id, proposal.params);
                            setFilled((current) => new Set(current).add(proposal.id));
                            moveTo(view);
                        }}
                        filled={filled.has(proposal.id)}
                    />
                ))}
            </div>
        );
    }

    return (
        <section aria-labelledby="case-assistant-heading" className="flex h-full min-h-0 flex-col bg-white">
            <header className="flex items-center gap-2 border-b border-gray-200 px-4 py-3">
                <MessageSquare className="h-4 w-4 text-gray-500" aria-hidden />
                <h2 id="case-assistant-heading" className="min-w-0 flex-1 text-sm font-medium text-gray-900">
                    Case assistant
                </h2>
                {modelMode ? (
                    <button
                        type="button"
                        aria-label="Clear this conversation"
                        onClick={() => void clear()}
                        className={cn("rounded p-1 text-gray-500 hover:bg-gray-100", FOCUS_RING)}
                    >
                        <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                ) : null}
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
                    ) : message.role === "model" ? (
                        <div key={message.id}>{renderModel(message)}</div>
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
                                            {item.detail ? <span className={cn("block", MUTED)}>{item.detail}</span> : null}
                                            {item.cite ? citeButton(item.cite) : null}
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                            {message.reply.more ? (
                                <p className={MUTED}>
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
                {busy ? <p className={MUTED}>Working…</p> : null}
                {notice ? (
                    <p className="text-xs text-red-700" role="alert">
                        {notice}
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
                        placeholder={modelMode ? "Ask about this case" : "Try: search for visit schedule"}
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
                <p className={MUTED}>
                    Shows only what you can already open. Not legal advice.{" "}
                    {modelMode
                        ? `Only you see this conversation.${turnsLeft !== null ? ` ${turnsLeft} turns left today.` : ""}`
                        : "Nothing here is saved."}
                </p>
            </form>
        </section>
    );
}

/** A change the assistant proposed. Nothing happens until the person confirms. */
function ProposalCard({
    proposal,
    titles,
    busy,
    onConfirm,
    onDecline,
    onOpenForm,
    onFillForm,
    filled,
}: {
    proposal: CaseAssistantProposal;
    titles: Record<string, string>;
    busy: boolean;
    onConfirm: (typed?: string) => void;
    onDecline: () => void;
    onOpenForm: (view: CaseViewId) => void;
    onFillForm: (view: CaseViewId) => void;
    filled: boolean;
}) {
    const { title, lines, audience, confirmWord } = describeProposal(
        proposal.action_id,
        proposal.params,
        (id) => titles[id] ?? null,
    );
    const canRun = proposalExecutor(proposal.action_id) !== null;
    const formView = proposalFormView(proposal.action_id);
    const fillView = proposalFillView(proposal.action_id);
    const [typed, setTyped] = useState("");
    const typedOk = !confirmWord || typed.trim().toLowerCase() === confirmWord;
    const inputId = `confirm-${proposal.id}`;
    return (
        <div className="space-y-2 rounded-lg border border-gray-200 px-3 py-2" role="group" aria-label={`Proposed: ${title}`}>
            <p className="text-sm font-medium text-gray-900">Proposed: {title}</p>
            {lines.length ? (
                <dl className="space-y-1 text-xs">
                    {lines.map((line) => (
                        <div key={line.label}>
                            <dt className="text-gray-500">{line.label}</dt>
                            <dd className="break-words text-gray-900">{line.value}</dd>
                        </div>
                    ))}
                </dl>
            ) : null}
            {audience ? <p className="text-xs font-medium text-gray-700">{audience}</p> : null}
            {proposal.status === "proposed" && canRun && confirmWord ? (
                <div className="space-y-1">
                    <label htmlFor={inputId} className="block text-xs text-gray-700">
                        Type <span className="font-semibold">{confirmWord}</span> to confirm.
                    </label>
                    <input
                        id={inputId}
                        value={typed}
                        onChange={(event) => setTyped(event.target.value)}
                        autoComplete="off"
                        spellCheck={false}
                        className={cn(
                            "w-full rounded-md border border-gray-300 px-2 py-1 text-sm text-gray-900",
                            FOCUS_RING,
                        )}
                    />
                </div>
            ) : null}
            {proposal.status === "proposed" ? (
                <div className="flex flex-wrap gap-2">
                    {canRun ? (
                        <PillButtonUI
                            tone="black"
                            size="xs"
                            disabled={busy || !typedOk}
                            onClick={() => onConfirm(confirmWord ? typed : undefined)}
                        >
                            {confirmWord ? "Confirm and send" : "Confirm"}
                        </PillButtonUI>
                    ) : fillView ? (
                        <PillButtonUI tone="black" size="xs" disabled={busy} onClick={() => onFillForm(fillView)}>
                            {filled ? "Fill in the form again" : "Fill in the form"}
                        </PillButtonUI>
                    ) : formView ? (
                        <PillButtonUI tone="black" size="xs" disabled={busy} onClick={() => onOpenForm(formView)}>
                            Open the form
                        </PillButtonUI>
                    ) : null}
                    <PillButtonUI tone="white" size="xs" disabled={busy} onClick={onDecline}>
                        {canRun ? "Decline" : "Dismiss"}
                    </PillButtonUI>
                    {filled ? (
                        <p className={cn("basis-full", MUTED)}>Filled in. Check the form and save it there.</p>
                    ) : null}
                </div>
            ) : (
                <p className={MUTED}>
                    {proposal.status === "confirmed"
                        ? confirmWord
                            ? "Done."
                            : "Done. Recorded on the case."
                        : "Declined."}
                </p>
            )}
        </div>
    );
}
