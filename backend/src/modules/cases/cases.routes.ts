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

import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { asyncRoute, routerErrorHandler } from "../../middleware/asyncRoute";
import { createServerSupabase } from "../../lib/supabase";
import { sendServiceFailure } from "../../lib/serviceResult";
import {
  acceptCaseInvitation,
  addCaseEntry,
  cancelCaseInvitation,
  createCase,
  declineCaseInvitation,
  getCase,
  inviteToCase,
  listCaseEntries,
  listCases,
  listMyCaseInvitations,
  removeCaseMember,
  respondToCaseEntry,
  withdrawCaseEntry,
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

casesRouter.use(routerErrorHandler("[cases]"));
