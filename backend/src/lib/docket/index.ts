// Public surface of the docket splitter, classifier and extractors
// (docs/phase5-docket-loading.md). Import from here.
//
// analyzeDocket reads a stack of page texts and says, without writing
// anything, where each document starts, which pack document type it is and
// which facts it states. The case module turns that into proposals.

import type { JurisdictionPack } from "../jurisdictionPacks";
import { classifyDocument, type Classification } from "./classifier";
import { extractFacts, itemKeyOf, type ProposedFact } from "./extractors";
import { splitPages, type BoundaryModel, type Segment } from "./splitter";

export { boundaryModelFromEnv, claudeBoundaryModel, isAllowedBoundaryModel, parseBoundaryAnswer } from "./boundaryModel";
export { classifyDocument, genreOf, headingLines, signedByCourt } from "./classifier";
export type { Classification, Genre } from "./classifier";
export { extractFacts, hasExtractor } from "./extractors";
export type { ProposedFact } from "./extractors";
export { pageSignals, stripStamps } from "./pageSignals";
export type { PageSignals } from "./pageSignals";
export { decidePair, splitPages } from "./splitter";
export type { BoundaryAnswer, BoundaryModel, BoundaryQuestion, PairDecision, Segment, SplitResult } from "./splitter";

export type AnalyzedSegment = Segment & {
  classification: Classification;
  facts: ProposedFact[];
  /** Date of the first e-filing stamp in the segment. */
  filedOn: string | null;
  /** The item a per-item document is about, when its facts name one. */
  itemKey: string | null;
};

export type DocketAnalysis = {
  pageCount: number;
  segments: AnalyzedSegment[];
  undecided: number;
  modelDecided: number;
  modelId: string | null;
};

export async function analyzeDocket(
  pack: JurisdictionPack,
  texts: string[],
  options: { model?: BoundaryModel | null } = {},
): Promise<DocketAnalysis> {
  const split = await splitPages(texts, { model: options.model ?? null });
  const segments = split.segments.map((seg): AnalyzedSegment => {
    const segTexts = texts.slice(seg.firstPage, seg.lastPage + 1);
    const segPages = split.pages.slice(seg.firstPage, seg.lastPage + 1);
    const classification = classifyDocument(pack.documents, segTexts, segPages);
    // An unsigned court order states nothing the court decided.
    const facts =
      classification.documentTypeId && !(classification.courtOrder && !classification.signed)
        ? extractFacts({ documentTypeId: classification.documentTypeId, texts: segTexts, pages: segPages })
        : [];
    return {
      ...seg,
      classification,
      facts,
      filedOn: segPages.find((p) => p.stampDate)?.stampDate ?? null,
      itemKey: itemKeyOf(facts),
    };
  });
  return {
    pageCount: texts.length,
    segments,
    undecided: split.undecided,
    modelDecided: split.modelDecided,
    modelId: split.modelId,
  };
}
