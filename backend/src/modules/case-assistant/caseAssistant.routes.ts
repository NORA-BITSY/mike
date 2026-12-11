// HTTP layer for the case assistant. Mounted under /cases beside the cases
// router; every handler passes the caller's id to the service, which checks
// their seat on the case before anything else.

import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { asyncRoute, routerErrorHandler } from "../../middleware/asyncRoute";
import { createServerSupabase } from "../../lib/supabase";
import { sendServiceFailure } from "../../lib/serviceResult";
import {
  caseAssistantLimits,
  caseReaderFor,
  clearAssistantThread,
  decideAssistantProposal,
  getAssistantState,
  managedCaseAssistantModel,
  runAssistantTurn,
  type CaseAssistantDeps,
} from "./caseAssistant.service";

export const caseAssistantRouter = Router();

function deps(userId: string, caseId: string): CaseAssistantDeps {
  const db = createServerSupabase();
  return {
    model: managedCaseAssistantModel(),
    reader: () => caseReaderFor(db, userId, caseId),
    limits: caseAssistantLimits(),
  };
}

caseAssistantRouter.get(
  "/:caseId/assistant",
  requireAuth,
  asyncRoute(async (req, res) => {
    const userId = res.locals.userId as string;
    const result = await getAssistantState(
      createServerSupabase(),
      { userId, caseId: req.params.caseId },
      deps(userId, req.params.caseId),
    );
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

caseAssistantRouter.post(
  "/:caseId/assistant/turns",
  requireAuth,
  asyncRoute(async (req, res) => {
    const userId = res.locals.userId as string;
    const result = await runAssistantTurn(
      createServerSupabase(),
      {
        userId,
        userEmail: res.locals.userEmail as string | undefined,
        caseId: req.params.caseId,
        text: req.body?.text,
      },
      deps(userId, req.params.caseId),
    );
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

caseAssistantRouter.post(
  "/:caseId/assistant/proposals/:proposalId",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await decideAssistantProposal(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
      proposalId: req.params.proposalId,
      decision: req.body?.decision,
      typed: req.body?.typed,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

caseAssistantRouter.delete(
  "/:caseId/assistant",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await clearAssistantThread(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      caseId: req.params.caseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

caseAssistantRouter.use(routerErrorHandler("[case-assistant]"));
