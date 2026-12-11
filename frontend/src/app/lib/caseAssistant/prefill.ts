import { useEffect, useRef } from "react";
import { decideCaseAssistantProposal } from "@/app/lib/mikeApi";

/**
 * Filling a workbench form from chat (docs/nora-case-assistant.md). When the
 * person picks "Fill in the form" on a proposal card, the rail hands the
 * proposal's values to the form that owns the action. The person checks
 * them and saves with the form's own button: nothing is written until then.
 * Only a save marks the proposal confirmed.
 *
 * The rail and the forms are siblings on the case page, so they meet here:
 * one pending prefill per case, plus an event for a form already on screen.
 */
export type CasePrefill = {
    caseId: string;
    proposalId: string;
    actionId: string;
    params: Record<string, unknown>;
    seq: number;
};

const EVENT = "nora:case-prefill";
export const PREFILL_SAVED_EVENT = "nora:case-prefill-saved";
const pending = new Map<string, CasePrefill>();
let seq = 0;

export function offerCasePrefill(
    caseId: string,
    proposalId: string,
    actionId: string,
    params: Record<string, unknown>,
): void {
    seq += 1;
    const prefill = { caseId, proposalId, actionId, params, seq };
    pending.set(caseId, prefill);
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(EVENT, { detail: prefill }));
}

/** Take the case's pending prefill when it is for one of `actionIds`. */
export function takeCasePrefill(caseId: string, actionIds: readonly string[]): CasePrefill | null {
    const prefill = pending.get(caseId);
    if (!prefill || !actionIds.includes(prefill.actionId)) return null;
    pending.delete(caseId);
    return prefill;
}

/**
 * Calls `apply` with each prefill offered for one of `actionIds` on this
 * case, including one offered before the form mounted.
 */
export function useCasePrefill(
    caseId: string,
    actionIds: readonly string[],
    apply: (prefill: CasePrefill) => void,
): void {
    const applyRef = useRef(apply);
    useEffect(() => {
        applyRef.current = apply;
    });
    const key = actionIds.join(",");
    useEffect(() => {
        const ids = key.split(",");
        const early = takeCasePrefill(caseId, ids);
        if (early) applyRef.current(early);
        const listener = () => {
            const prefill = takeCasePrefill(caseId, ids);
            if (prefill) applyRef.current(prefill);
        };
        window.addEventListener(EVENT, listener);
        return () => window.removeEventListener(EVENT, listener);
    }, [caseId, key]);
}

/** A string param, or "" when it is missing or not a string. */
export function prefillText(params: Record<string, unknown>, name: string): string {
    const value = params[name];
    return typeof value === "string" ? value : "";
}

/** A YYYY-MM-DD param, or "" when it is missing or not a date. */
export function prefillDate(params: Record<string, unknown>, name: string): string {
    const value = prefillText(params, name);
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

/** A param that must be one of `values`, or `fallback`. */
export function prefillChoice<T extends string>(
    params: Record<string, unknown>,
    name: string,
    values: readonly T[],
    fallback: T,
): T {
    const value = params[name];
    return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : fallback;
}

/**
 * The person saved a form the assistant filled in: note the proposal as
 * confirmed and tell the rail. The save itself already happened through the
 * form's ordinary call, so a failure here only leaves the card unanswered.
 */
export async function notePrefillSaved(prefill: Pick<CasePrefill, "caseId" | "proposalId">): Promise<void> {
    try {
        await decideCaseAssistantProposal(prefill.caseId, prefill.proposalId, "confirmed");
    } catch {
        return;
    }
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(PREFILL_SAVED_EVENT, { detail: { proposalId: prefill.proposalId } }));
    }
}
