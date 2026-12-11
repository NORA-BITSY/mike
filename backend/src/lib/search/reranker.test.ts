import { describe, expect, it, vi } from "vitest";

import { getReranker, orderByScores, rerankConfigFromEnv, rerankerFrom } from "./reranker";

describe("reranker", () => {
  it("is off unless NORA_SEARCH_RERANK=local, with the small default model", async () => {
    expect(rerankConfigFromEnv({})).toMatchObject({ enabled: false, model: "Xenova/ms-marco-MiniLM-L-6-v2" });
    expect(rerankConfigFromEnv({ NORA_SEARCH_RERANK: " LOCAL " }).enabled).toBe(true);
    expect(await getReranker(rerankConfigFromEnv({}))).toBeNull();
  });

  it("orders by score, keeps ties in their first order, and ignores bad scores", () => {
    expect(orderByScores(["a", "b", "c"], [0.1, 0.9, 0.1])).toEqual(["b", "a", "c"]);
    expect(orderByScores(["a", "b"], [1])).toEqual(["a", "b"]);
    expect(orderByScores(["a", "b"], [Number.NaN, 1])).toEqual(["a", "b"]);
  });

  it("pairs the query with each passage in batches and reads one logit per pair", async () => {
    const tokenize = vi.fn((q: string[], o: { text_pair: string[] }) => ({ q, p: o.text_pair }));
    const classify = vi.fn(async (inputs: unknown) => {
      const n = (inputs as { p: string[] }).p.length;
      return { logits: { dims: [n, 1], data: Float32Array.from({ length: n }, (_, i) => i) } };
    });
    const r = rerankerFrom("m", tokenize, classify);
    const passages = Array.from({ length: 20 }, (_, i) => `p${i}`);
    const scores = await r.score("q", passages);
    expect(scores).toHaveLength(20);
    expect(classify).toHaveBeenCalledTimes(2);
    expect(tokenize.mock.calls[0][0]).toEqual(new Array(16).fill("q"));
    expect(scores.slice(15, 17)).toEqual([15, 0]);
  });
});
