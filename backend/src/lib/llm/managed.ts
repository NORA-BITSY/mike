import {
    envBedrockCredentials,
    envVertexCredentials,
} from "./cloudProviders";

// NORA managed models.
//
// When NORA_MANAGED_MODELS is on, people do not bring their own provider
// keys. They choose among a few models named for what they do in NORA
// ("NORA Drafting", "NORA Quick", ...). Each one is a fallback chain of
// concrete provider models; a request runs on the first member whose
// credentials the deployment has in its environment, and moves to the next
// member when a provider refuses the call before any output streamed.
// Provider keys come only from the server's environment, never from a
// person's or an organization's saved keys.
//
// The chain can be replaced without a code change with
// NORA_MANAGED_MODELS_JSON (see docs/nora-managed-models.md).

export type ManagedModelFunction =
    | "drafting"
    | "quick"
    | "docket";

export type ManagedModel = {
    /** The id stored on chats and preferences. Never a vendor model id. */
    id: string;
    label: string;
    function: ManagedModelFunction | string;
    description: string;
    /** Concrete model ids, in fallback order. */
    members: string[];
};

/**
 * Default catalog. Bedrock ids are the ones that answered on NORA's AWS
 * account in the December 2026 splitter test (Claude Sonnet 4.6 and Haiku
 * 4.5 through US cross-region inference profiles, Nova Pro, gpt-oss-120b).
 * Claude 5.x models are not enabled on that account, so they appear only
 * on the direct Anthropic route.
 */
export const DEFAULT_MANAGED_MODELS: readonly ManagedModel[] = [
    {
        id: "nora-drafting",
        label: "NORA Drafting",
        function: "drafting",
        description: "Reasoning, research answers and drafting.",
        members: [
            "claude-sonnet-5-5",
            "bedrock/us.anthropic.claude-sonnet-4-6",
            "bedrock/openai.gpt-oss-120b-1:0",
        ],
    },
    {
        id: "nora-quick",
        label: "NORA Quick",
        function: "quick",
        description: "Fast extraction, short answers, titles.",
        members: [
            "claude-haiku-4-5",
            "bedrock/us.anthropic.claude-haiku-4-5-20251001-v1:0",
            "bedrock/us.amazon.nova-pro-v1:0",
        ],
    },
    {
        id: "nora-docket",
        label: "NORA Docket Reader",
        function: "docket",
        description: "Splitting and classifying court documents.",
        members: [
            "bedrock/us.anthropic.claude-sonnet-4-6",
            "claude-sonnet-5-5",
            "bedrock/us.amazon.nova-pro-v1:0",
        ],
    },
];

/** The managed model used for automatic titles and other light work. */
export const MANAGED_LIGHT_FUNCTION = "quick";

export function managedModelsEnabled(
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    return /^(1|true|on|yes)$/i.test(env.NORA_MANAGED_MODELS?.trim() ?? "");
}

let cached: { raw: string | undefined; models: ManagedModel[] } | undefined;

/** The managed catalog, or an empty list when managed models are off. */
export function managedModels(): ManagedModel[] {
    if (!managedModelsEnabled()) return [];
    const raw = process.env.NORA_MANAGED_MODELS_JSON?.trim() || undefined;
    if (cached && cached.raw === raw) return cached.models;
    cached = { raw, models: raw ? parseCatalog(raw) : [...DEFAULT_MANAGED_MODELS] };
    return cached.models;
}

/** Test seam. */
export function resetManagedModelsCache(): void {
    cached = undefined;
}

export function getManagedModel(id: string | null | undefined): ManagedModel | null {
    if (!id) return null;
    return managedModels().find((model) => model.id === id) ?? null;
}

export function isManagedModel(id: string | null | undefined): boolean {
    return getManagedModel(id) !== null;
}

/**
 * Whether the deployment's environment can run a concrete model id. Only
 * the providers a managed chain may use are listed; anything else is not
 * available, so a typo in the JSON override fails closed.
 */
export function deploymentCanRun(member: string): boolean {
    const env = process.env;
    if (member.startsWith("bedrock/")) return envBedrockCredentials() !== null;
    if (member.startsWith("vertex/")) return envVertexCredentials() !== null;
    if (member.startsWith("claude")) {
        return Boolean(env.ANTHROPIC_API_KEY?.trim() || env.CLAUDE_API_KEY?.trim());
    }
    if (member.startsWith("gpt-")) return Boolean(env.OPENAI_API_KEY?.trim());
    if (member.startsWith("gemini")) return Boolean(env.GEMINI_API_KEY?.trim());
    if (member.startsWith("mistral-")) return Boolean(env.MISTRAL_API_KEY?.trim());
    return false;
}

/** The chain members this deployment can run now, in fallback order. */
export function runnableMembers(model: ManagedModel): string[] {
    return model.members.filter(deploymentCanRun);
}

/**
 * The concrete model a managed id runs on first: its first runnable member,
 * or its first member when none can run (so provider errors still name a
 * real provider and the person sees "not configured" rather than a crash).
 */
export function primaryMember(id: string): string | null {
    const model = getManagedModel(id);
    if (!model) return null;
    return runnableMembers(model)[0] ?? model.members[0] ?? null;
}

export function managedModelAvailable(id: string): boolean {
    const model = getManagedModel(id);
    return model !== null && runnableMembers(model).length > 0;
}

/** The managed model for light work (titles), when one is runnable. */
export function managedLightModel(): string | null {
    const light = managedModels().find(
        (model) => model.function === MANAGED_LIGHT_FUNCTION,
    );
    return light && runnableMembers(light).length > 0 ? light.id : null;
}

export type ManagedModelSummary = {
    id: string;
    label: string;
    function: string;
    description: string;
    available: boolean;
};

/** Secret-free catalog: names and functions only, never the members. */
export function managedModelSummaries(): ManagedModelSummary[] {
    return managedModels().map((model) => ({
        id: model.id,
        label: model.label,
        function: model.function,
        description: model.description,
        available: runnableMembers(model).length > 0,
    }));
}

function parseCatalog(raw: string): ManagedModel[] {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        throw new Error(
            `NORA_MANAGED_MODELS_JSON is not valid JSON: ${
                error instanceof Error ? error.message : String(error)
            }`,
        );
    }
    const list =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>).models
            : parsed;
    if (!Array.isArray(list)) return [];
    return list.flatMap((value): ManagedModel[] => {
        if (!value || typeof value !== "object") return [];
        const record = value as Record<string, unknown>;
        const id = typeof record.id === "string" ? record.id.trim() : "";
        const members = Array.isArray(record.members)
            ? record.members.filter(
                  (member): member is string =>
                      typeof member === "string" && /^[^\s]+$/.test(member),
              )
            : [];
        if (!/^nora-[a-z0-9-]{1,60}$/.test(id) || members.length === 0) {
            return [];
        }
        const text = (field: string, fallback: string) =>
            typeof record[field] === "string" && (record[field] as string).trim()
                ? (record[field] as string).trim()
                : fallback;
        return [
            {
                id,
                label: text("label", id),
                function: text("function", id.replace(/^nora-/, "")),
                description: text("description", ""),
                members,
            },
        ];
    });
}
