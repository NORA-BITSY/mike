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
            {RESEARCH_WORKBENCH_NOTICE}
        </p>
    );
}
