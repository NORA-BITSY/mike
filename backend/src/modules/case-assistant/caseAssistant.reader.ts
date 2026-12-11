// The case assistant's reads, made through the cases facade as the caller:
// the same functions the case routes call, so the same seat, side and
// visibility checks apply. There is no other way for the assistant to reach
// case data.

import type { Db } from "../../lib/supabase";
import {
  checkCaseSafety,
  getCaseBoard,
  getCaseManifest,
  getCaseRecordStatus,
  getCaseReport,
  getCaseRequestGaps,
  getCaseScores,
  getCaseTimeline,
  getCaseTracks,
  listCaseDocuments,
  listCaseProposals,
  searchCase,
} from "../cases/cases.service";
import type { CaseReader } from "./caseAssistant.tools";

export function caseReaderFor(db: Db, userId: string, caseId: string): CaseReader {
  const seat = { userId, caseId };
  return async (action, params) => {
    switch (action) {
      case "search_documents":
        return searchCase(db, { ...seat, query: params.query, limit: 20 });
      case "list_documents":
        return listCaseDocuments(db, seat);
      case "show_timeline":
        return getCaseTimeline(db, seat);
      case "show_requirements":
        return getCaseBoard(db, seat);
      case "show_request_gaps":
        return getCaseRequestGaps(db, seat);
      case "show_manifest":
        return getCaseManifest(db, seat);
      case "show_tracks":
        return getCaseTracks(db, seat);
      case "show_record_status":
        return getCaseRecordStatus(db, seat);
      case "show_proposals":
        return listCaseProposals(db, seat);
      case "show_scores":
        return getCaseScores(db, seat);
      case "show_report":
        return getCaseReport(db, seat);
      case "safety_check":
        return checkCaseSafety(db, { ...seat, body: { text: params.text } });
    }
  };
}
