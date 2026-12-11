import "../instrument";
import { createServerSupabase } from "../lib/supabase";
import { backfillCaseSearch, queueCaseSearchIndex } from "../modules/cases/cases.service";
import { safeError } from "../lib/safeError";

// Queue the search index for case documents filed before search existed, or
// whose index failed. One bounded batch per run (--limit=N, default 2000);
// --all queues every live document and lets the job skip current ones.
const limitArg = process.argv.find((a) => a.startsWith("--limit="));
const limit = limitArg ? Math.max(1, Number(limitArg.slice("--limit=".length)) || 2000) : 2000;
const db = createServerSupabase();
void backfillCaseSearch(db, {
  limit,
  all: process.argv.includes("--all"),
  enqueue: (input) => queueCaseSearchIndex(db, input),
}).then((queued) => console.log(`Queued ${queued} case documents for the search index.`))
  .catch((error) => { console.error("Case search backfill failed", safeError(error)); process.exitCode = 1; });
