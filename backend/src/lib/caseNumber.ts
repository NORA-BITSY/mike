// Finding a case's own number in a document's OCR text.
//
// The OCR bake-off on a private CHIPS test docket (docs/cases.md, "OCR") found
// that Tesseract reads plain text well but slips on case numbers in scans:
// "2099JC000451" came out as "20993C000451". Those slips are a short list
// of look-alike characters, so a number that differs from the case's own
// only by look-alikes is the case number misread, not another case.
//
// checkCaseNumber answers one question about a text: does the case's number
// appear in it as printed, only as a look-alike misreading, or not at all.
// It never rewrites the text; the caller records the answer.

export type CaseNumberCheck =
  | { status: "matched" }
  | { status: "corrected"; found: string }
  | { status: "not_found" };

/** Shorter numbers match too much by accident to be worth checking. */
const MIN_CHECKED_LENGTH = 6;
/** More look-alikes than this in one number is a different number. */
const MAX_LOOKALIKES = 3;

// Each group is characters OCR confuses with one another, letters and digits
// both. Pairs taken from Tesseract's slips on the docket sample and the usual
// OCR confusion tables.
const LOOKALIKE_GROUPS = ["0ODQ", "1IL|", "2Z", "3J", "5S", "6G", "8B", "7T"];

const LOOKALIKE = new Map<string, string>();
for (const group of LOOKALIKE_GROUPS) {
  for (const char of group) LOOKALIKE.set(char, group);
}

function areLookalikes(a: string, b: string): boolean {
  const group = LOOKALIKE.get(a);
  return !!group && group.includes(b);
}

/**
 * Case numbers are printed with spaces, dashes or dots in them, or none
 * ("2099JC000451", "2099 JC 000451", "99-JC-451" is a different form and is
 * not matched). Compare both sides with those taken out.
 */
export function compactCaseNumber(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9|]/g, "");
}

/**
 * Look for `caseNumber` in `text`. Returns null when the case has no number
 * long enough to check.
 */
export function checkCaseNumber(text: string, caseNumber: string | null): CaseNumberCheck | null {
  const expected = caseNumber ? compactCaseNumber(caseNumber) : "";
  if (expected.length < MIN_CHECKED_LENGTH) return null;
  const haystack = compactCaseNumber(text);
  if (haystack.includes(expected)) return { status: "matched" };

  const width = expected.length;
  for (let start = 0; start + width <= haystack.length; start += 1) {
    let lookalikes = 0;
    let fits = true;
    for (let i = 0; i < width; i += 1) {
      const seen = haystack[start + i];
      const wanted = expected[i];
      if (seen === wanted) continue;
      if (!areLookalikes(seen, wanted) || ++lookalikes > MAX_LOOKALIKES) {
        fits = false;
        break;
      }
    }
    if (fits) return { status: "corrected", found: haystack.slice(start, start + width) };
  }
  return { status: "not_found" };
}
