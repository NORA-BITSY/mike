"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { cn } from "@/app/lib/utils";
import {
    ALPHA_BANNER_DISMISS_KEY,
    ALPHA_BANNER_TEXT,
    ALPHA_FEEDBACK_MAILTO,
} from "./alphaNotice";

const LINK_CLASS =
    "font-medium underline underline-offset-2 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-ring rounded-sm";

function readDismissed(): boolean {
    try {
        return window.sessionStorage.getItem(ALPHA_BANNER_DISMISS_KEY) === "1";
    } catch {
        return false;
    }
}

/**
 * A thin notice that NORA One is an alpha and not legal advice. Dismissing it
 * hides it for this browser session only, so it comes back on the next visit.
 */
export function AlphaBanner({ className }: { className?: string }) {
    // Rendered on the first paint (and on the server) so the notice is never
    // missing; a dismissal from earlier in the session hides it after mount.
    const [dismissed, setDismissed] = useState(false);
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- reads sessionStorage once after hydration
        setDismissed(readDismissed());
    }, []);

    if (dismissed) return null;

    function dismiss() {
        try {
            window.sessionStorage.setItem(ALPHA_BANNER_DISMISS_KEY, "1");
        } catch {
            // Storage unavailable: hide for this page only.
        }
        setDismissed(true);
    }

    return (
        <div
            role="region"
            aria-label="Alpha notice"
            className={cn(
                "flex w-full shrink-0 items-start gap-3 bg-blue-50 px-4 py-2 text-xs leading-5 text-gray-700 print:hidden",
                className,
            )}
        >
            <p className="min-w-0 flex-1 text-center">
                {ALPHA_BANNER_TEXT}{" "}
                <a href={ALPHA_FEEDBACK_MAILTO} className={LINK_CLASS}>
                    Send feedback
                </a>
                {" · "}
                <Link href="/privacy" className={LINK_CLASS}>
                    Privacy policy (draft)
                </Link>
            </p>
            <button
                type="button"
                onClick={dismiss}
                aria-label="Hide alpha notice for this session"
                className="shrink-0 rounded-sm p-0.5 text-gray-500 transition-colors hover:text-gray-900 focus-visible:outline-2 focus-visible:outline-ring"
            >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
        </div>
    );
}
