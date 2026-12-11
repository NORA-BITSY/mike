import { afterEach, describe, expect, it, vi } from "vitest";
import { EMBEDDING_DIMENSIONS, embedderFrom, embeddingConfigFromEnv, getEmbedder, setEmbedderForTests } from "./embeddings";

function fakeExtract() {
  return vi.fn(async (texts: string[]) => {
    const data = new Float32Array(texts.length * EMBEDDING_DIMENSIONS);
    texts.forEach((t, i) => (data[i * EMBEDDING_DIMENSIONS] = t.length));
    return { dims: [texts.length, EMBEDDING_DIMENSIONS], data };
  });
}

afterEach(() => setEmbedderForTests(null));

describe("embedding config", () => {
  it("is off unless switched to local", () => {
    expect(embeddingConfigFromEnv({}).enabled).toBe(false);
    expect(embeddingConfigFromEnv({ NORA_SEARCH_EMBEDDINGS: "on" }).enabled).toBe(false);
    const on = embeddingConfigFromEnv({ NORA_SEARCH_EMBEDDINGS: "local", NORA_EMBEDDING_MODEL_DIR: "/m" });
    expect(on).toMatchObject({ enabled: true, model: "Xenova/bge-small-en-v1.5", modelDir: "/m", allowDownload: false });
  });

  it("returns no model when switched off, so search uses keywords", async () => {
    expect(await getEmbedder({ enabled: false, model: "x", modelDir: "/none", allowDownload: false })).toBeNull();
  });
});

describe("embedderFrom", () => {
  it("embeds passages in batches of eight, one row per text", async () => {
    const extract = fakeExtract();
    const e = embedderFrom("m", extract);
    const out = await e.embedPassages(Array.from({ length: 19 }, (_, i) => "x".repeat(i + 1)));
    expect(out).toHaveLength(19);
    expect(out[18]).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(out[18][0]).toBe(19);
    expect(extract).toHaveBeenCalledTimes(3);
  });

  it("puts the bge query instruction in front of a query", async () => {
    const extract = fakeExtract();
    await embedderFrom("m", extract).embedQuery("visits");
    expect(extract.mock.calls[0][0][0]).toBe("Represent this sentence for searching relevant passages: visits");
  });

  it("refuses a model of the wrong size", async () => {
    const e = embedderFrom("m", async () => ({ dims: [1, 3], data: new Float32Array(3) }));
    await expect(e.embedQuery("x")).rejects.toThrow(/dimensions/);
  });
});
