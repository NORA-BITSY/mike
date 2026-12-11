// Split a stack of pages into documents (docs/phase5-docket-loading.md).
//
// Stage 1 is rules over each neighbouring page pair, strongest signal first.
// On a court e-filing every page carries the clerk's stamp with its docket
// document number, and that number alone decides. Copies that never went
// through e-filing (agency packets, mailed or scanned paper) have no stamp;
// there the weaker signals decide where they can, and the rest are left
// open. Stage 2, when a boundary model is configured, decides the open
// pairs; without one an open pair continues the document it follows. A pair
// the stamps decide never goes to the model: an exhibit filed as its own
// docket entry is its own document, and one attached inside a filing is not,
// and only the stamp can tell those apart.
//
// Measured on the hard test set built from the 2024JC000051 docket
// (/mnt/project-files/splitter-test-set): see the doc for the numbers.

import { pageSignals, type PageSignals } from "./pageSignals";

export type BoundaryReason =
  | "first_page"
  | "stamp_docno"
  | "stamp_presence"
  | "page_one_of"
  | "caption"
  | "form_changed"
  | "previous_complete"
  | "model";

export type ContinueReason =
  | "stamp_docno"
  | "page_sequence"
  | "same_form"
  | "blank"
  | "model"
  | "undecided";

export type PairDecision = {
  /** 0-based index of the later page of the pair. */
  page: number;
  boundary: boolean;
  reason: BoundaryReason | ContinueReason;
  decidedBy: "rules" | "model" | "default";
  confidence: number;
};

export type Segment = {
  /** 0-based, inclusive. */
  firstPage: number;
  lastPage: number;
  /** Why the segment starts where it does. */
  reason: BoundaryReason;
  decidedBy: PairDecision["decidedBy"];
  /** Confidence in the segment's start, and the weakest "continue" inside it. */
  confidence: number;
  /** E-filing document numbers seen on its pages. */
  stampDocNos: number[];
};

export type BoundaryQuestion = {
  page: number;
  /** End of the earlier page's text. */
  before: string;
  /** Start of the later page's text. */
  after: string;
};

export type BoundaryAnswer = { newDocument: boolean; confidence: number };

/**
 * Decides the page pairs the rules leave open. Implementations call a model
 * (boundaryModel.ts); tests pass a stub. Null means no answer: the pair
 * then continues the document, as with no model at all.
 */
export interface BoundaryModel {
  readonly id: string;
  decide(question: BoundaryQuestion): Promise<BoundaryAnswer | null>;
}

export type SplitOptions = {
  model?: BoundaryModel | null;
  /** A model "new document" answer below this is not taken. Default 0.5. */
  minConfidence?: number;
  /** Characters of each page the model sees. Default 1500. */
  contextChars?: number;
  /** Most open pairs sent to the model for one stack. Default 400. */
  maxModelPairs?: number;
};

export type SplitResult = {
  pages: PageSignals[];
  decisions: PairDecision[];
  segments: Segment[];
  /** Pairs the rules left open, and how many of those the model decided. */
  undecided: number;
  modelDecided: number;
  modelId: string | null;
};

function intersects<T>(a: T[], b: T[]): boolean {
  return a.some((x) => b.includes(x));
}

/** Rules for one pair. Null leaves the pair open. */
export function decidePair(prev: PageSignals, cur: PageSignals): PairDecision | null {
  const page = cur.index;
  const rule = (boundary: boolean, reason: PairDecision["reason"], confidence: number): PairDecision => ({
    page,
    boundary,
    reason,
    decidedBy: "rules",
    confidence,
  });
  // 1. The clerk's stamp: any shared document number means the same filing
  // (a filing can attach an earlier one, whose pages carry both numbers).
  if (prev.stampDocNos.length && cur.stampDocNos.length) {
    return intersects(prev.stampDocNos, cur.stampDocNos)
      ? rule(false, "stamp_docno", 0.99)
      : rule(true, "stamp_docno", 0.99);
  }
  // 1b. One page carries the clerk's stamp and the next does not (or the
  // reverse). E-filing stamps every page of a filing, so the stack moved
  // between a court filing and an item that was never e-filed. A blank page
  // has no text to carry a stamp, so it is left to the rules below.
  if (!prev.blank && !cur.blank && (prev.stampDocNos.length > 0) !== (cur.stampDocNos.length > 0)) {
    return rule(true, "stamp_presence", 0.9);
  }
  // 2. "Page k of n" right after "Page k-1 of n".
  const continues = cur.pageOf.some(
    (c) => c.page > 1 && prev.pageOf.some((p) => p.of === c.of && p.page === c.page - 1),
  );
  if (continues) return rule(false, "page_sequence", 0.95);
  // 3. A first page says so, or opens with a court caption.
  if (cur.pageOf.some((c) => c.page === 1)) return rule(true, "page_one_of", 0.9);
  if (cur.caption) return rule(true, "caption", 0.85);
  // 4. The printed form changes.
  if (prev.footerForms.length && cur.footerForms.length) {
    if (!intersects(prev.footerForms, cur.footerForms)) {
      return rule(true, "form_changed", 0.85);
    }
    return rule(false, "same_form", 0.8);
  }
  // 5. The page before was the last of a counted document.
  const prevComplete = prev.pageOf.length > 0 && prev.pageOf.every((p) => p.page === p.of && p.of > 1);
  if (prevComplete && !cur.pageOf.length) return rule(true, "previous_complete", 0.7);
  // 6. A blank page belongs with what it follows.
  if (cur.blank) return rule(false, "blank", 0.6);
  return null;
}

export async function splitPages(texts: string[], options: SplitOptions = {}): Promise<SplitResult> {
  const pages = texts.map((text, i) => pageSignals(text, i));
  const minConfidence = options.minConfidence ?? 0.5;
  const chars = options.contextChars ?? 1500;
  const maxModelPairs = options.maxModelPairs ?? 400;
  const model = options.model ?? null;

  const decisions: PairDecision[] = [];
  let undecided = 0;
  let modelDecided = 0;
  for (let i = 1; i < pages.length; i++) {
    const ruled = decidePair(pages[i - 1], pages[i]);
    if (ruled) {
      decisions.push(ruled);
      continue;
    }
    undecided++;
    let answer: BoundaryAnswer | null = null;
    if (model && modelDecided < maxModelPairs) {
      answer = await model.decide({
        page: i,
        before: texts[i - 1].slice(-chars),
        after: texts[i].slice(0, chars),
      });
    }
    if (answer) {
      modelDecided++;
      const boundary = answer.newDocument && answer.confidence >= minConfidence;
      decisions.push({ page: i, boundary, reason: "model", decidedBy: "model", confidence: answer.confidence });
    } else {
      decisions.push({ page: i, boundary: false, reason: "undecided", decidedBy: "default", confidence: 0.5 });
    }
  }

  const segments: Segment[] = [];
  if (pages.length) {
    let current: Segment = {
      firstPage: 0,
      lastPage: 0,
      reason: "first_page",
      decidedBy: "rules",
      confidence: 1,
      stampDocNos: [...pages[0].stampDocNos],
    };
    for (const d of decisions) {
      if (d.boundary) {
        segments.push(current);
        current = {
          firstPage: d.page,
          lastPage: d.page,
          reason: d.reason as BoundaryReason,
          decidedBy: d.decidedBy,
          confidence: d.confidence,
          stampDocNos: [...pages[d.page].stampDocNos],
        };
      } else {
        current.lastPage = d.page;
        current.confidence = Math.min(current.confidence, d.confidence);
        for (const n of pages[d.page].stampDocNos) {
          if (!current.stampDocNos.includes(n)) current.stampDocNos.push(n);
        }
      }
    }
    segments.push(current);
  }
  return { pages, decisions, segments, undecided, modelDecided, modelId: model?.id ?? null };
}
