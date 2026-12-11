import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    managedModelSummaries,
    managedModels,
    primaryMember,
    resetManagedModelsCache,
} from "./managed";
import { providerForModel, resolveModel } from "./models";
import { completeWithProvider } from "./providers";
import { hasApiKeyForModel, titleModelForChat } from "../modelSelection";

const PROVIDER_ENV = [
    "ANTHROPIC_API_KEY",
    "CLAUDE_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "MISTRAL_API_KEY",
    "AWS_BEARER_TOKEN_BEDROCK",
    "BEDROCK_AWS_REGION",
    "AWS_REGION",
    "GOOGLE_VERTEX_CREDENTIALS_JSON",
    "GOOGLE_VERTEX_PROJECT",
    "GOOGLE_CLOUD_PROJECT",
];

beforeEach(() => {
    resetManagedModelsCache();
    for (const name of PROVIDER_ENV) vi.stubEnv(name, "");
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetManagedModelsCache();
});

describe("NORA managed models", () => {
    it("are off unless NORA_MANAGED_MODELS is set", () => {
        vi.stubEnv("ANTHROPIC_API_KEY", "server-key");
        expect(managedModels()).toEqual([]);
        expect(resolveModel("nora-drafting", "")).toBe("");
        expect(() => providerForModel("nora-drafting")).toThrow();
    });

    it("list functional names without exposing the vendors behind them", () => {
        vi.stubEnv("NORA_MANAGED_MODELS", "on");
        vi.stubEnv("ANTHROPIC_API_KEY", "server-key");
        const summaries = managedModelSummaries();
        expect(summaries.map((model) => model.id)).toEqual([
            "nora-drafting",
            "nora-quick",
            "nora-docket",
        ]);
        expect(summaries.every((model) => model.available)).toBe(true);
        expect(JSON.stringify(summaries)).not.toMatch(/claude|bedrock|anthropic/i);
    });

    it("skip chain members whose provider has no server key", () => {
        vi.stubEnv("NORA_MANAGED_MODELS", "on");
        expect(managedModelSummaries().every((model) => !model.available)).toBe(true);

        vi.stubEnv("AWS_BEARER_TOKEN_BEDROCK", "server-bedrock");
        vi.stubEnv("BEDROCK_AWS_REGION", "us-east-2");
        expect(primaryMember("nora-drafting")).toBe(
            "bedrock/us.anthropic.claude-sonnet-4-6",
        );
        expect(providerForModel("nora-drafting")).toBe("bedrock");

        vi.stubEnv("ANTHROPIC_API_KEY", "server-key");
        expect(primaryMember("nora-drafting")).toBe("claude-sonnet-5-5");
        expect(providerForModel("nora-drafting")).toBe("claude");
    });

    it("are the only models a person can run, whatever keys they saved", () => {
        vi.stubEnv("NORA_MANAGED_MODELS", "on");
        vi.stubEnv("ANTHROPIC_API_KEY", "server-key");
        const apiKeys = { claude: "server-key", openai: "personal-key" };
        expect(resolveModel("nora-drafting", "")).toBe("nora-drafting");
        expect(hasApiKeyForModel("nora-drafting", apiKeys)).toBe(true);
        expect(hasApiKeyForModel("claude-opus-5-5", apiKeys)).toBe(false);
        expect(hasApiKeyForModel("gpt-6-astra", apiKeys)).toBe(false);
        expect(titleModelForChat("nora-drafting")).toBe("nora-quick");
    });

    it("accept a catalog from NORA_MANAGED_MODELS_JSON and drop bad entries", () => {
        vi.stubEnv("NORA_MANAGED_MODELS", "on");
        vi.stubEnv(
            "NORA_MANAGED_MODELS_JSON",
            JSON.stringify({
                models: [
                    { id: "nora-research", label: "NORA Research", members: ["gpt-6-astra"] },
                    { id: "claude-sneaky", members: ["claude-haiku-4-5"] },
                    { id: "nora-empty", members: [] },
                ],
            }),
        );
        expect(managedModels().map((model) => model.id)).toEqual(["nora-research"]);
    });

    it("fall back to the next member when a provider refuses the call", async () => {
        vi.stubEnv("NORA_MANAGED_MODELS", "on");
        vi.stubEnv("ANTHROPIC_API_KEY", "server-key");
        vi.stubEnv("AWS_BEARER_TOKEN_BEDROCK", "server-bedrock");
        vi.stubEnv("BEDROCK_AWS_REGION", "us-east-2");
        const urls: string[] = [];
        const sentKeys: (string | null)[] = [];
        vi.stubGlobal(
            "fetch",
            vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = String(input instanceof Request ? input.url : input);
                urls.push(url);
                sentKeys.push(new Headers(init?.headers).get("x-api-key"));
                if (url.includes("anthropic.com")) {
                    return new Response(
                        JSON.stringify({
                            type: "error",
                            error: { type: "authentication_error", message: "invalid x-api-key" },
                        }),
                        { status: 401, headers: { "content-type": "application/json" } },
                    );
                }
                return new Response(
                    JSON.stringify({
                        output: {
                            message: { role: "assistant", content: [{ text: "from bedrock" }] },
                        },
                        stopReason: "end_turn",
                        usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
                    }),
                    { status: 200, headers: { "content-type": "application/json" } },
                );
            }),
        );

        // A personal key in apiKeys must never be sent: members run on env keys.
        const text = await completeWithProvider({
            model: "nora-drafting",
            user: "Hello",
            apiKeys: { claude: "personal-key" },
        });
        expect(text).toBe("from bedrock");
        expect(urls[0]).toContain("anthropic.com");
        expect(sentKeys[0]).toBe("server-key");
        expect(urls.at(-1)).toContain("bedrock-runtime.us-east-2.amazonaws.com");
    });
});
