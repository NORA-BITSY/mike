/**
 * The case assistant rail is off unless the build sets
 * NEXT_PUBLIC_NORA_CASE_ASSISTANT=true (docs/nora-case-assistant.md).
 */
export function caseAssistantEnabled(): boolean {
    return process.env.NEXT_PUBLIC_NORA_CASE_ASSISTANT === "true";
}
