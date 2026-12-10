import Link from "next/link";
import { cn } from "@/app/lib/utils";

export const RESEARCH_WORKBENCH_NOTICE =
    "Educational & self-help research workbench — not legal advice.";

export function ResearchWorkbenchNotice({
    className,
}: {
    className?: string;
}) {
    return (
        <p
            className={cn(
                "text-center text-xs leading-5 text-gray-400",
                className,
            )}
        >
            {RESEARCH_WORKBENCH_NOTICE}{" "}
            <Link
                href="/privacy"
                className="underline underline-offset-2 transition-colors hover:text-gray-700 focus-visible:outline-2 focus-visible:outline-ring"
            >
                Privacy
            </Link>
        </p>
    );
}
