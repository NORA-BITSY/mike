/**
 * Managed routing mode: when enabled, the deployment provides preconfigured
 * models via server-side task routing (Vertex AI). Standard users should not
 * see provider setup screens, BYOK forms, manual model pickers, or
 * missing-model popups.
 */
export function isManagedRoutingEnabled(): boolean {
    return process.env.NEXT_PUBLIC_MANAGED_ROUTING === "true";
}