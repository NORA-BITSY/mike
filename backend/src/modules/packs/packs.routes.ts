// HTTP layer for the jurisdiction-pack editor (docs/jurisdiction-pack-editor.md).
//
//   GET    /jurisdiction-packs                               bundled packs and versions
//   GET    /jurisdiction-packs/drafts                        the caller's open drafts
//   POST   /jurisdiction-packs/drafts                        start a draft of the next version
//   GET    /jurisdiction-packs/drafts/:draftId               edits, derived files and problems
//   POST   /jurisdiction-packs/drafts/:draftId/edits         set or remove a value, with a reason
//   POST   /jurisdiction-packs/drafts/:draftId/edits/:editId/revert
//   POST   /jurisdiction-packs/drafts/:draftId/discard
//   POST   /jurisdiction-packs/drafts/:draftId/preview       what the draft changes for one of the caller's cases
//   GET    /jurisdiction-packs/drafts/:draftId/export        the version directory's files
//   GET    /jurisdiction-packs/:packId/:version              a bundled version's files

import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { asyncRoute, routerErrorHandler } from "../../middleware/asyncRoute";
import { createServerSupabase } from "../../lib/supabase";
import { sendServiceFailure } from "../../lib/serviceResult";
import {
  addPackDraftEdit,
  createPackDraft,
  discardPackDraft,
  exportPackDraft,
  getJurisdictionPackFiles,
  getPackDraft,
  listJurisdictionPacks,
  listPackDrafts,
  previewPackDraft,
  revertPackDraftEdit,
} from "./packs.service";

export const packsRouter = Router();

const userOf = (res: { locals: Record<string, unknown> }) => res.locals.userId as string;

packsRouter.get(
  "/",
  requireAuth,
  asyncRoute(async (_req, res) => {
    res.json({ packs: listJurisdictionPacks() });
  }),
);

packsRouter.get(
  "/drafts",
  requireAuth,
  asyncRoute(async (_req, res) => {
    const result = await listPackDrafts(createServerSupabase(), { userId: userOf(res) });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json({ drafts: result.data });
  }),
);

packsRouter.post(
  "/drafts",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await createPackDraft(createServerSupabase(), { userId: userOf(res), body: req.body });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

packsRouter.get(
  "/drafts/:draftId",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await getPackDraft(createServerSupabase(), { userId: userOf(res), draftId: req.params.draftId });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

packsRouter.post(
  "/drafts/:draftId/edits",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await addPackDraftEdit(createServerSupabase(), {
      userId: userOf(res),
      draftId: req.params.draftId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

packsRouter.post(
  "/drafts/:draftId/edits/:editId/revert",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await revertPackDraftEdit(createServerSupabase(), {
      userId: userOf(res),
      draftId: req.params.draftId,
      editId: req.params.editId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

packsRouter.post(
  "/drafts/:draftId/discard",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await discardPackDraft(createServerSupabase(), { userId: userOf(res), draftId: req.params.draftId });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

packsRouter.post(
  "/drafts/:draftId/preview",
  requireAuth,
  asyncRoute(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await previewPackDraft(createServerSupabase(), {
      userId: userOf(res),
      draftId: req.params.draftId,
      caseId: body.case_id,
      asOf: body.as_of,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

packsRouter.get(
  "/drafts/:draftId/export",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await exportPackDraft(createServerSupabase(), { userId: userOf(res), draftId: req.params.draftId });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.setHeader("Cache-Control", "no-store");
    res.json(result.data);
  }),
);

packsRouter.get(
  "/:packId/:version",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = getJurisdictionPackFiles(req.params.packId, req.params.version);
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

packsRouter.use(routerErrorHandler("[jurisdiction-packs]"));
