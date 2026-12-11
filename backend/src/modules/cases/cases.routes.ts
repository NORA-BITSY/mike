// HTTP layer for the cases module (docs/cases.md).
//
// Handlers read the caller off res.locals, hand the raw payload to the
// cases.service functions, and map their `ServiceResult`s onto status codes
// and JSON. Nothing here queries the database or decides who may see what.
//
//   GET    /cases                                      cases the caller is on
//   POST   /cases                                      open a case
//   GET    /cases/invitations                          invitations addressed to the caller
//   POST   /cases/invitations/:invitationId/accept
//   POST   /cases/invitations/:invitationId/decline
//   GET    /cases/:caseId                              sides, members, own-side invitations
//   POST   /cases/:caseId/invitations                  invite to own, empty or new side
//   DELETE /cases/:caseId/invitations/:invitationId
//   DELETE /cases/:caseId/members/:memberId            remove from own side, or leave
//   GET    /cases/:caseId/entries                      the record, as the caller's side sees it
//   POST   /cases/:caseId/entries                      add an entry under the caller's side
//   POST   /cases/:caseId/entries/:entryId/withdraw
//   POST   /cases/:caseId/entries/:entryId/responses   confirm, dispute or comment
//   GET    /cases/:caseId/documents                    documents, as the caller's side sees them
//   POST   /cases/:caseId/documents                    file one of the caller's uploads
//   GET    /cases/:caseId/documents/:caseDocumentId/file   ?rendition=searchable for the OCR copy
//   POST   /cases/:caseId/documents/:caseDocumentId/withdraw
//   POST   /cases/:caseId/documents/dropbox-import     queue Dropbox files for import
//   GET    /cases/:caseId/imports                      the caller's imports into the case
//   POST   /cases/:caseId/imports/dropbox/dry-run      what an import would do (file_ids or folder); changes nothing
//   GET    /cases/:caseId/duplicates                   possible copies among the documents the caller may see
//   GET    /cases/:caseId/orders                       orders, versions, clauses, standing
//   POST   /cases/:caseId/orders                       record an order with its first version
//   POST   /cases/:caseId/orders/:orderId/versions     record a revision
//   GET    /cases/:caseId/board                        requirements and the state of each stage
//   POST   /cases/:caseId/requirements                 record a requirement
//   POST   /cases/:caseId/requirements/:requirementId/terms    revise the terms (own side only)
//   POST   /cases/:caseId/requirements/:requirementId/claims   claim a stage
//   GET    /cases/:caseId/manifest                     documents due, clocks and flags (?as_of=YYYY-MM-DD)
//   POST   /cases/:caseId/facts                        state a fact the jurisdiction pack reads
//   POST   /cases/:caseId/documents/:caseDocumentId/type   say which document type a filing is
//   POST   /cases/:caseId/flag-resolutions             say why a flag does not apply, or is resolved
//   POST   /cases/:caseId/requests                     record a request made to another side (with expected items)
//   GET    /cases/:caseId/request-gaps                 the caller's side's requests: expected against received
//   POST   /cases/:caseId/requests/:entryId/receipts   record what came back for a request
//   GET    /cases/:caseId/tracks                       visitation, permanency, barriers, assistance, communications (?as_of=)
//   POST   /cases/:caseId/tracks/:track                record a visit, visitation change, permanency goal,
//                                                     barrier, offer of assistance, its outcome, or a communication
//   GET    /cases/:caseId/documents/:caseDocumentId/analysis   split, type and facts the loader would propose (computed)
//   POST   /cases/:caseId/docket/load                  queue the docket load for the caller's side's PDFs
//   GET    /cases/:caseId/docket/loads                 the caller's docket loads on the case
//   GET    /cases/:caseId/proposals                    the caller's side's open proposals
//   GET    /cases/:caseId/search?q=&limit=             page-cited search over the documents the caller may see
//   GET    /cases/:caseId/enrichment?kind=&document=   quote-checked findings on the documents the caller may see
//   GET    /cases/:caseId/export/collection?include_private=true  sealed JSONL of shared documents (+ own side's private, opt-in), passages and findings
//   POST   /cases/:caseId/proposals/:entryId/adopt     make a proposal the side's shared statement
//   GET    /cases/:caseId/scores                       the pack's scores over the shared record (?as_of=)
//   GET    /cases/:caseId/report                       the sealed shared-record report and its sign-offs (?as_of=)
//   POST   /cases/:caseId/report/signoffs              sign the report as of a date, by its digest
//   GET    /cases/:caseId/export                       download the report (?format=csv) or the sealed record (json)
//   GET    /cases/:caseId/timeline                     dated statements, filings and orders, with the reader's drafts
//   POST   /cases/:caseId/safety-check                 safety flags for a draft; nothing stored

import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { asyncRoute, routerErrorHandler } from "../../middleware/asyncRoute";
import { createServerSupabase } from "../../lib/supabase";
import { sendServiceFailure } from "../../lib/serviceResult";
import { sendInternalError } from "../../lib/httpError";
import { pipeToResponse } from "../../lib/pipeToResponse";
import { buildContentDisposition, createFileReadStream, headFile } from "../../lib/storage";
import { contentTypeForDocumentType } from "../../lib/documentTypes";
import { exportCaseRecord, getCaseReport, getCaseScores, signCaseReport } from "./cases.report";
import { checkCaseSafety, getCaseTimeline } from "./cases.proof";
import {
  acceptCaseInvitation,
  adoptCaseProposal,
  analyzeCaseDocument,
  listCaseDocketLoads,
  listCaseProposals,
  searchCase,
  getCaseEnrichment,
  exportCaseCollection,
  startCaseDocketLoad,
  addCaseEntry,
  addCaseStageClaim,
  classifyCaseDocument,
  addCaseRecordEvent,
  getCaseRecordStatus,
  getCaseBoard,
  getCaseManifest,
  getCaseTracks,
  recordCaseTrackEntry,
  recordCaseFact,
  recordCaseRequest,
  recordCaseRequestReceipt,
  getCaseRequestGaps,
  resolveCaseFlag,
  listCaseOrders,
  recordCaseOrder,
  recordCaseRequirement,
  reviseCaseOrder,
  reviseCaseRequirementTerms,
  cancelCaseInvitation,
  createCase,
  declineCaseInvitation,
  fileCaseDocument,
  getCase,
  getCaseDocumentFile,
  inviteToCase,
  listCaseDocuments,
  listCaseEntries,
  listCaseImports,
  dryRunCaseDropboxImport,
  getCaseDuplicates,
  listCases,
  listMyCaseInvitations,
  removeCaseMember,
  respondToCaseEntry,
  startCaseDropboxImport,
  withdrawCaseDocument,
  withdrawCaseEntry,
  addCaseParty,
  getCaseVocabulary,
  listCaseParties,
  removeCaseParty,
  setCaseSideRole,
} from "./cases.service";

export const casesRouter = Router();

casesRouter.get(
  "/",
  requireAuth,
  asyncRoute(async (_req, res) => {
    const result = await listCases(createServerSupabase(), {
      userId: res.locals.userId as string,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await createCase(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

// Registered before "/:caseId" so "invitations" is never read as a case id.
casesRouter.get(
  "/invitations",
  requireAuth,
  asyncRoute(async (_req, res) => {
    const result = await listMyCaseInvitations(createServerSupabase(), {
      userEmail: res.locals.userEmail as string | undefined,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/invitations/:invitationId/accept",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await acceptCaseInvitation(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      invitationId: req.params.invitationId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/invitations/:invitationId/decline",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await declineCaseInvitation(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      invitationId: req.params.invitationId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(204).send();
  }),
);

casesRouter.get(
  "/:caseId",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCase(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/invitations",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await inviteToCase(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

casesRouter.delete(
  "/:caseId/invitations/:invitationId",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await cancelCaseInvitation(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      invitationId: req.params.invitationId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(204).send();
  }),
);

casesRouter.delete(
  "/:caseId/members/:memberId",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await removeCaseMember(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      memberId: req.params.memberId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(204).send();
  }),
);

casesRouter.get(
  "/:caseId/vocabulary",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCaseVocabulary(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.get(
  "/:caseId/parties",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await listCaseParties(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/parties",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await addCaseParty(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

casesRouter.delete(
  "/:caseId/parties/:partyId",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await removeCaseParty(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      partyId: req.params.partyId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(204).send();
  }),
);

casesRouter.put(
  "/:caseId/sides/:sideId/role",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await setCaseSideRole(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      sideId: req.params.sideId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.get(
  "/:caseId/entries",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await listCaseEntries(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/entries",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await addCaseEntry(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/entries/:entryId/withdraw",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await withdrawCaseEntry(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      entryId: req.params.entryId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(204).send();
  }),
);

casesRouter.post(
  "/:caseId/entries/:entryId/responses",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await respondToCaseEntry(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      entryId: req.params.entryId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

casesRouter.get(
  "/:caseId/documents",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await listCaseDocuments(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/documents",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await fileCaseDocument(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

// Registered before "/:caseId/documents/:caseDocumentId/..." for clarity;
// the extra path segment already keeps the two apart.
casesRouter.post(
  "/:caseId/documents/dropbox-import",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await startCaseDropboxImport(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(202).json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/imports/dropbox/dry-run",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await dryRunCaseDropboxImport(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.get(
  "/:caseId/duplicates",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCaseDuplicates(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.get(
  "/:caseId/imports",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await listCaseImports(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/documents/:caseDocumentId/withdraw",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await withdrawCaseDocument(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      caseDocumentId: req.params.caseDocumentId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(204).send();
  }),
);

// Streams the file through the API, like /single-documents/:id/file: no
// signed URL leaves the server, so access is checked on every read.
casesRouter.get(
  "/:caseId/documents/:caseDocumentId/file",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCaseDocumentFile(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
      caseDocumentId: req.params.caseDocumentId,
      rendition: req.query.rendition === "searchable" ? "searchable" : "original",
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    const metadata = await headFile(result.data.storagePath);
    if (!metadata) return void res.status(404).json({ detail: "Document bytes not available" });
    res.setHeader("Content-Type", contentTypeForDocumentType(result.data.fileType));
    res.setHeader("Content-Length", metadata.size);
    res.setHeader("Content-Disposition", buildContentDisposition("inline", result.data.filename));
    res.setHeader("Cache-Control", "private, no-store");
    const source = createFileReadStream(result.data.storagePath);
    try {
      await pipeToResponse(source, res);
    } catch (error) {
      source.destroy();
      if (!res.headersSent && !res.destroyed) return void sendInternalError(res, error);
    }
  }),
);

// --- Phase 2: orders, requirements and stages (docs/phase2-requirements.md) --

casesRouter.get(
  "/:caseId/orders",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await listCaseOrders(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/orders",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await recordCaseOrder(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/orders/:orderId/versions",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await reviseCaseOrder(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      orderId: req.params.orderId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

casesRouter.get(
  "/:caseId/board",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCaseBoard(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/requirements",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await recordCaseRequirement(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/requirements/:requirementId/terms",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await reviseCaseRequirementTerms(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      requirementId: req.params.requirementId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/requirements/:requirementId/claims",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await addCaseStageClaim(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      requirementId: req.params.requirementId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

// --- Court record status (docs/nora-record-status.md) ----------------------

casesRouter.get(
  "/:caseId/record-status",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCaseRecordStatus(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
      asOf: typeof req.query.as_of === "string" ? req.query.as_of : undefined,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.get(
  "/:caseId/documents/:caseDocumentId/record-status",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCaseRecordStatus(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
      caseDocumentId: req.params.caseDocumentId,
      asOf: typeof req.query.as_of === "string" ? req.query.as_of : undefined,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/documents/:caseDocumentId/record-events",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await addCaseRecordEvent(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      caseDocumentId: req.params.caseDocumentId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

// --- Phase 3: manifest and flags (docs/phase3-manifest-flags.md) -----------

casesRouter.get(
  "/:caseId/manifest",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCaseManifest(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
      asOf: typeof req.query.as_of === "string" ? req.query.as_of : undefined,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/facts",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await recordCaseFact(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/documents/:caseDocumentId/type",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await classifyCaseDocument(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      caseDocumentId: req.params.caseDocumentId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/flag-resolutions",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await resolveCaseFlag(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/requests",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await recordCaseRequest(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

// --- Records requests: expected against received (docs/nora-request-gaps.md) -

casesRouter.get(
  "/:caseId/request-gaps",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCaseRequestGaps(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/requests/:entryId/receipts",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await recordCaseRequestReceipt(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      requestEntryId: req.params.entryId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

// --- Phase 4: tracks (docs/phase4-tracks.md) --------------------------------

casesRouter.get(
  "/:caseId/tracks",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCaseTracks(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
      asOf: typeof req.query.as_of === "string" ? req.query.as_of : undefined,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/tracks/:track",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await recordCaseTrackEntry(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      track: req.params.track,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

// --- Phase 5: docket loading (docs/phase5-docket-loading.md) ---------------

casesRouter.get(
  "/:caseId/documents/:caseDocumentId/analysis",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await analyzeCaseDocument(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
      caseDocumentId: req.params.caseDocumentId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/docket/load",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await startCaseDocketLoad(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(202).json(result.data);
  }),
);

casesRouter.get(
  "/:caseId/docket/loads",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await listCaseDocketLoads(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.get(
  "/:caseId/search",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await searchCase(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
      query: req.query.q,
      limit: req.query.limit,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.get(
  "/:caseId/enrichment",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCaseEnrichment(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
      kind: req.query.kind,
      documentId: req.query.document,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.get(
  "/:caseId/export/collection",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await exportCaseCollection(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      includeOwnPrivate: req.query.include_private,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.setHeader("Content-Type", result.data.contentType);
    res.setHeader("Content-Disposition", buildContentDisposition("attachment", result.data.filename));
    res.setHeader("Cache-Control", "no-store");
    res.send(result.data.body);
  }),
);

casesRouter.get(
  "/:caseId/proposals",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await listCaseProposals(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/proposals/:entryId/adopt",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await adoptCaseProposal(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      entryId: req.params.entryId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

// --- Phase 6: reports, exports, scores (docs/phase6-reports-scoring.md) ----

const asOfOf = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

casesRouter.get(
  "/:caseId/scores",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCaseScores(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
      asOf: asOfOf(req.query.as_of),
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.get(
  "/:caseId/report",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCaseReport(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
      asOf: asOfOf(req.query.as_of),
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/report/signoffs",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await signCaseReport(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

casesRouter.get(
  "/:caseId/export",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await exportCaseRecord(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      asOf: asOfOf(req.query.as_of),
      format: req.query.format,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.setHeader("Content-Type", result.data.contentType);
    res.setHeader("Content-Disposition", buildContentDisposition("attachment", result.data.filename));
    res.setHeader("Cache-Control", "no-store");
    res.send(result.data.body);
  }),
);

// --- Phase D: timeline and safety flags (docs/nora-case-timeline-proof.md) ---

casesRouter.get(
  "/:caseId/timeline",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getCaseTimeline(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.post(
  "/:caseId/safety-check",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await checkCaseSafety(createServerSupabase(), {
      userId: res.locals.userId as string,
      caseId: req.params.caseId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

casesRouter.use(routerErrorHandler("[cases]"));
