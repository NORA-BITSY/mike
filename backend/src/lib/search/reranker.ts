// An optional second pass over case search results (docs/nora-case-search.md,
// "Reranking"). A small cross-encoder reads the query beside each candidate
// passage and scores how well the passage answers it; the candidates are then
// put in that order.
//
// Off unless NORA_SEARCH_RERANK=local. Like the embedding model, it runs in
// this process with ONNX Runtime, reads its weights from
// NORA_EMBEDDING_MODEL_DIR and never sends case text anywhere. It only ever
// sees passages the database already returned for the caller, so it cannot
// widen what a reader may see; it only reorders. When it is off, fails to
// load or throws, search keeps the fused order.

export const DEFAULT_RERANK_MODEL = "Xenova/ms-marco-MiniLM-L-6-v2";
/** Pairs scored per model call. */
const BATCH = 16;
/** Longest input the model is given, in tokens (query + passage). */
const MAX_TOKENS = 512;

export type Reranker = {
  model: string;
  /** One score per passage, higher is better, in the passages' order. */
  score(query: string, passages: readonly string[]): Promise<number[]>;
};

export type RerankConfig = {
  enabled: boolean;
  model: string;
  modelDir: string;
  allowDownload: boolean;
};

export function rerankConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RerankConfig {
  return {
    enabled: (env.NORA_SEARCH_RERANK ?? "off").trim().toLowerCase() === "local",
    model: env.NORA_RERANK_MODEL?.trim() || DEFAULT_RERANK_MODEL,
    modelDir: env.NORA_EMBEDDING_MODEL_DIR?.trim() || "/app/models",
    allowDownload: (env.NORA_EMBEDDING_ALLOW_DOWNLOAD ?? "off").trim().toLowerCase() === "on",
  };
}

type Tokenizer = (
  text: string[],
  opts: { text_pair: string[]; padding: true; truncation: true; max_length: number },
) => unknown;
type Classifier = (inputs: unknown) => Promise<{ logits: { dims: number[]; data: Float32Array } }>;

/** Wraps a tokenizer and a sequence-classification model as a Reranker. */
export function rerankerFrom(model: string, tokenize: Tokenizer, classify: Classifier): Reranker {
  return {
    model,
    async score(query, passages) {
      const out: number[] = [];
      for (let i = 0; i < passages.length; i += BATCH) {
        const batch = passages.slice(i, i + BATCH);
        const inputs = tokenize(
          batch.map(() => query),
          { text_pair: [...batch], padding: true, truncation: true, max_length: MAX_TOKENS },
        );
        const { logits } = await classify(inputs);
        const width = logits.dims[1] ?? 1;
        // One logit per pair: the relevance score. (A two-label head would
        // put "relevant" last.)
        for (let j = 0; j < batch.length; j++) out.push(logits.data[j * width + (width - 1)]);
      }
      return out;
    },
  };
}

/**
 * The candidates in the reranker's order. Ties keep their fused order, so
 * the result is stable. Returns the input unchanged when scores are missing
 * or the wrong length.
 */
export function orderByScores<T>(items: readonly T[], scores: readonly number[]): T[] {
  if (scores.length !== items.length || scores.some((s) => !Number.isFinite(s))) return [...items];
  return items
    .map((item, i) => ({ item, i, s: scores[i] }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.item);
}

let loading: Promise<Reranker | null> | null = null;
let failedAt = 0;
const RETRY_AFTER_MS = 5 * 60_000;
let override: (() => Promise<Reranker | null>) | null = null;

async function load(config: RerankConfig): Promise<Reranker | null> {
  try {
    const transformers = await import("@huggingface/transformers");
    transformers.env.localModelPath = config.modelDir.endsWith("/") ? config.modelDir : `${config.modelDir}/`;
    transformers.env.allowLocalModels = true;
    transformers.env.allowRemoteModels = config.allowDownload;
    const tokenizer = await transformers.AutoTokenizer.from_pretrained(config.model);
    const model = await transformers.AutoModelForSequenceClassification.from_pretrained(config.model, {
      dtype: "q8",
    });
    return rerankerFrom(
      config.model,
      tokenizer as unknown as Tokenizer,
      model as unknown as Classifier,
    );
  } catch (error) {
    console.error("[case-search] the rerank model could not load; results keep their fused order", {
      kind: (error as { code?: string }).code ?? "rerank_model.unavailable",
    });
    return null;
  }
}

/** The loaded reranker, or null when it is switched off or unavailable. */
export function getReranker(config: RerankConfig = rerankConfigFromEnv()): Promise<Reranker | null> {
  if (override) return override();
  if (!config.enabled) return Promise.resolve(null);
  if (!loading && Date.now() - failedAt < RETRY_AFTER_MS) return Promise.resolve(null);
  loading ??= load(config).then((reranker) => {
    if (!reranker) {
      loading = null;
      failedAt = Date.now();
    }
    return reranker;
  });
  return loading;
}

/** Tests: replace the model (or null to clear the replacement). */
export function setRerankerForTests(factory: (() => Promise<Reranker | null>) | null): void {
  override = factory;
  loading = null;
  failedAt = 0;
}
