// The local embedding model for case search (docs/nora-case-search.md).
//
// Off unless NORA_SEARCH_EMBEDDINGS=local. The model runs inside this
// process with ONNX Runtime (@huggingface/transformers), so no case text is
// sent anywhere. Weights are read from NORA_EMBEDDING_MODEL_DIR; fetching
// them from Hugging Face at first use is off unless
// NORA_EMBEDDING_ALLOW_DOWNLOAD=on (scripts/fetch-embedding-model.sh puts
// them in place instead). When the switch is off or the model cannot load,
// getEmbedder() returns null and search runs on keywords alone.

export const DEFAULT_EMBEDDING_MODEL = "Xenova/bge-small-en-v1.5";
export const EMBEDDING_DIMENSIONS = 384;
/** bge v1.5 recommends this instruction in front of short queries. */
const QUERY_INSTRUCTION = "Represent this sentence for searching relevant passages: ";
const BATCH = 8;

export type Embedder = {
  model: string;
  embedPassages(texts: readonly string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
};

type Extractor = (
  texts: string[],
  opts: { pooling: "cls"; normalize: true },
) => Promise<{ dims: number[]; data: Float32Array }>;

export type EmbeddingConfig = {
  enabled: boolean;
  model: string;
  modelDir: string;
  allowDownload: boolean;
};

export function embeddingConfigFromEnv(env: NodeJS.ProcessEnv = process.env): EmbeddingConfig {
  return {
    enabled: (env.NORA_SEARCH_EMBEDDINGS ?? "off").trim().toLowerCase() === "local",
    model: env.NORA_EMBEDDING_MODEL?.trim() || DEFAULT_EMBEDDING_MODEL,
    modelDir: env.NORA_EMBEDDING_MODEL_DIR?.trim() || "/app/models",
    allowDownload: (env.NORA_EMBEDDING_ALLOW_DOWNLOAD ?? "off").trim().toLowerCase() === "on",
  };
}

function rows(out: { dims: number[]; data: Float32Array }): number[][] {
  const [n, d] = out.dims;
  if (d !== EMBEDDING_DIMENSIONS) throw new Error("embedding model has the wrong dimensions");
  const result: number[][] = [];
  for (let i = 0; i < n; i++) result.push(Array.from(out.data.subarray(i * d, (i + 1) * d)));
  return result;
}

export function embedderFrom(model: string, extract: Extractor): Embedder {
  return {
    model,
    async embedPassages(texts) {
      const all: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        all.push(...rows(await extract(texts.slice(i, i + BATCH), { pooling: "cls", normalize: true })));
      }
      return all;
    },
    async embedQuery(text) {
      return rows(await extract([QUERY_INSTRUCTION + text], { pooling: "cls", normalize: true }))[0];
    },
  };
}

let loading: Promise<Embedder | null> | null = null;
let failedAt = 0;
/** A failed load is tried again after this long, not on every search. */
const RETRY_AFTER_MS = 5 * 60_000;
let override: (() => Promise<Embedder | null>) | null = null;

async function load(config: EmbeddingConfig): Promise<Embedder | null> {
  try {
    const transformers = await import("@huggingface/transformers");
    transformers.env.localModelPath = config.modelDir.endsWith("/") ? config.modelDir : `${config.modelDir}/`;
    transformers.env.allowLocalModels = true;
    transformers.env.allowRemoteModels = config.allowDownload;
    const pipe = await transformers.pipeline("feature-extraction", config.model, { dtype: "q8" });
    return embedderFrom(config.model, pipe as unknown as Extractor);
  } catch (error) {
    console.error("[case-search] the embedding model could not load; search uses keywords only", {
      kind: (error as { code?: string }).code ?? "embedding_model.unavailable",
    });
    return null;
  }
}

/** The loaded model, or null when it is switched off or unavailable. */
export function getEmbedder(config: EmbeddingConfig = embeddingConfigFromEnv()): Promise<Embedder | null> {
  if (override) return override();
  if (!config.enabled) return Promise.resolve(null);
  if (!loading && Date.now() - failedAt < RETRY_AFTER_MS) return Promise.resolve(null);
  loading ??= load(config).then((embedder) => {
    if (!embedder) {
      loading = null;
      failedAt = Date.now();
    }
    return embedder;
  });
  return loading;
}

/** Tests: replace the model (or null to clear the replacement). */
export function setEmbedderForTests(factory: (() => Promise<Embedder | null>) | null): void {
  override = factory;
  loading = null;
  failedAt = 0;
}
