#!/usr/bin/env node
// Download the case-search embedding model's weights once, so the server
// never fetches anything at run time (docs/nora-case-search.md).
//
//   node scripts/fetch-embedding-model.mjs [dir] [model]
//
// dir defaults to NORA_EMBEDDING_MODEL_DIR or ./models; model to
// NORA_EMBEDDING_MODEL or Xenova/bge-small-en-v1.5 (MIT). Only weights and
// tokenizer files come in; nothing is sent out. About 35 MB.

import { mkdir, writeFile, stat } from "node:fs/promises";
import path from "node:path";

const dir = process.argv[2] || process.env.NORA_EMBEDDING_MODEL_DIR || "models";
const model = process.argv[3] || process.env.NORA_EMBEDDING_MODEL || "Xenova/bge-small-en-v1.5";
const files = ["config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "onnx/model_quantized.onnx"];

for (const file of files) {
  const out = path.join(dir, model, file);
  try {
    if ((await stat(out)).size > 0) continue;
  } catch {}
  const res = await fetch(`https://huggingface.co/${model}/resolve/main/${file}`, { redirect: "follow" });
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, Buffer.from(await res.arrayBuffer()));
  console.log(`fetched ${model}/${file}`);
}
console.log(`Model files are in ${path.resolve(dir, model)}`);
