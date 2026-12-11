"use client";

import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { acknowledgeNotice, getNoticeAcknowledgement } from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { ALPHA_FEEDBACK_MAILTO, ALPHA_NOTICE_KEY } from "./alphaNotice";

type GateState = "checking" | "needed" | "acknowledged";

/**
 * Before a user's first case workspace: asks them to confirm, once per
 * account, that NORA One is an alpha and not legal advice. The answer is kept
 * on the server, so it is asked once per user rather than once per browser.
 * If the check fails the notice is shown again; acknowledging twice is
 * harmless.
 */
export function AlphaAcknowledgementGate({ children }: { children: ReactNode }) {
    const [state, setState] = useState<GateState>("checking");
    const [checked, setChecked] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const checkboxId = useId();

    useEffect(() => {
        let cancelled = false;
        getNoticeAcknowledgement(ALPHA_NOTICE_KEY)
            .then((result) => {
                if (!cancelled) setState(result.acknowledged_at ? "acknowledged" : "needed");
            })
            .catch(() => {
                if (!cancelled) setState("needed");
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const confirm = useCallback(async () => {
        setSaving(true);
        setError(null);
        try {
            await acknowledgeNotice(ALPHA_NOTICE_KEY);
            setState("acknowledged");
        } catch (failure) {
            setError(userFacingApiError(failure, "Could not save your answer. Please try again."));
        } finally {
            setSaving(false);
        }
    }, []);

    if (state === "acknowledged") return <>{children}</>;

    if (state === "checking") {
        return (
            <div className="mx-auto w-full max-w-xl px-4 py-10" aria-busy="true">
                <GlassCardUI>
                    <div className="space-y-3 animate-pulse">
                        <div className="h-4 w-1/2 rounded bg-gray-200" />
                        <div className="h-3 w-full rounded bg-gray-100" />
                        <div className="h-3 w-5/6 rounded bg-gray-100" />
                    </div>
                </GlassCardUI>
            </div>
        );
    }

    return (
        <div className="mx-auto w-full max-w-xl overflow-y-auto px-4 py-10">
            <GlassCardUI>
                <section aria-labelledby={`${checkboxId}-title`} className="space-y-4 text-sm text-gray-700">
                    <h1 id={`${checkboxId}-title`} className="text-base font-medium text-gray-900">
                        Before you open a case
                    </h1>
                    <p>NORA One is an early alpha. Please keep in mind that:</p>
                    <ul className="list-disc space-y-1 pl-5">
                        <li>it may contain errors, gaps or out-of-date rules, so check anything you rely on against the court record and the law;</li>
                        <li>it is an educational and self-help research tool, not legal advice;</li>
                        <li>it does not replace a lawyer, and using it does not create a lawyer-client relationship.</li>
                    </ul>
                    <p>
                        <a
                            href={ALPHA_FEEDBACK_MAILTO}
                            className="font-medium underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
                        >
                            Send us feedback
                        </a>{" "}
                        when something looks wrong. How we handle your information is described in our{" "}
                        <Link
                            href="/privacy"
                            className="font-medium underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
                        >
                            privacy policy (draft)
                        </Link>
                        .
                    </p>
                    <label htmlFor={checkboxId} className="flex items-start gap-2 text-gray-900">
                        <input
                            id={checkboxId}
                            type="checkbox"
                            checked={checked}
                            onChange={(event) => setChecked(event.target.checked)}
                            className="mt-1 h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-gray-300 accent-black focus-visible:outline-2 focus-visible:outline-ring"
                        />
                        <span>I understand that NORA One is an alpha, is not legal advice and does not replace a lawyer.</span>
                    </label>
                    {error && (
                        <p role="alert" className="text-sm text-red-600">
                            {error}
                        </p>
                    )}
                    <div className="flex justify-end">
                        <PillButtonUI
                            tone="blue"
                            size="sm"
                            disabled={!checked}
                            loading={saving}
                            onClick={() => void confirm()}
                        >
                            Continue
                        </PillButtonUI>
                    </div>
                </section>
            </GlassCardUI>
        </div>
    );
}
