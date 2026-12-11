// HTTP layer for in-app notices a user acknowledges once.
//
//   GET  /notices/:noticeKey               whether the caller acknowledged it
//   POST /notices/:noticeKey/acknowledge   record that the caller did

import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { asyncRoute, routerErrorHandler } from "../../middleware/asyncRoute";
import { createServerSupabase } from "../../lib/supabase";
import { sendServiceFailure } from "../../lib/serviceResult";
import { acknowledgeNotice, getNoticeAcknowledgement } from "./notices.service";

export const noticesRouter = Router();

const userOf = (res: { locals: Record<string, unknown> }) => res.locals.userId as string;

noticesRouter.get(
  "/:noticeKey",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getNoticeAcknowledgement(createServerSupabase(), {
      userId: userOf(res),
      noticeKey: req.params.noticeKey,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

noticesRouter.post(
  "/:noticeKey/acknowledge",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await acknowledgeNotice(createServerSupabase(), {
      userId: userOf(res),
      noticeKey: req.params.noticeKey,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

noticesRouter.use(routerErrorHandler("[notices]"));
