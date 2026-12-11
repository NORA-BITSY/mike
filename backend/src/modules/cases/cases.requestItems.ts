// The items of a records request and of what came back for it
// (docs/nora-request-gaps.md): shapes, limits and validation. A leaf module,
// so both the request writer (cases.manifest.ts) and the gap report
// (cases.requestGaps.ts) can use it.

import { optionalText, requiredText, type Check } from "./cases.requirements";
import { isRecord } from "./cases.shared";

export const MAX_EXPECTED = 100;
export const MAX_RECEIVED = 200;
export const MAX_LABEL = 300;
export const MAX_DESCRIPTION = 2000;
const CATEGORY = /^[a-z0-9_]{1,80}$/;

/** Said with every gap report, on screen and in exports. */
export const INFERENCE_LIMIT =
  "A missing category means only that nothing recorded as that category has come back for this request. " +
  "It does not show that the record does not exist, that it was withheld, or that it had to be produced.";

export type ExpectedItem = { category: string; label: string; basis?: string };
export type ReceivedItem = { category: string; case_document_id?: string; description?: string };

/** A label as a category key: "Visit logs (2026)" -> "visit_logs_2026". */
export function categoryKey(label: string): string {
  return label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80)
    .replace(/_+$/, "");
}

export function categoryOf(value: unknown, fallbackLabel: string | null, name: string): Check<string> {
  if (value === undefined || value === null || value === "") {
    const key = fallbackLabel ? categoryKey(fallbackLabel) : "";
    return key ? { ok: true, value: key } : { ok: false, message: `${name} needs a category or a label.` };
  }
  if (typeof value !== "string") return { ok: false, message: `${name}.category must be text.` };
  const key = categoryKey(value);
  if (!CATEGORY.test(key)) return { ok: false, message: `${name}.category must contain a letter or digit.` };
  return { ok: true, value: key };
}

/** The `expected` list of a request body. Absent means none listed. */
export function expectedItemsOf(value: unknown): Check<ExpectedItem[]> {
  if (value === undefined || value === null) return { ok: true, value: [] };
  if (!Array.isArray(value) || value.length > MAX_EXPECTED) {
    return { ok: false, message: `expected must be a list of at most ${MAX_EXPECTED} items.` };
  }
  const out: ExpectedItem[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of value.entries()) {
    const name = `expected[${index}]`;
    if (!isRecord(raw)) return { ok: false, message: `${name} must be an object with a label.` };
    const label = requiredText(raw.label, `${name}.label`, MAX_LABEL);
    if (!label.ok) return label;
    const category = categoryOf(raw.category, label.value, name);
    if (!category.ok) return category;
    if (seen.has(category.value)) {
      return { ok: false, message: `${name}: the category "${category.value}" is already listed.` };
    }
    seen.add(category.value);
    const basis = optionalText(raw.basis, `${name}.basis`, MAX_DESCRIPTION);
    if (!basis.ok) return basis;
    const item: ExpectedItem = { category: category.value, label: label.value };
    if (basis.value) item.basis = basis.value;
    out.push(item);
  }
  return { ok: true, value: out };
}
