import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Db } from "../../lib/supabase";
import {
  addCaseParty,
  createCase,
  getCase,
  getCaseVocabulary,
  inviteToCase,
  acceptCaseInvitation,
  listCaseParties,
  removeCaseParty,
  setCaseSideRole,
} from "../../modules/cases/cases.service";

// Gated: runs only against a real (local) Supabase stack, like the other
// *.supabase.test.ts files. The SQL proof (nora-case-parties.isolation.sql)
// covers the rules on their own; this drives the service through PostgREST
// the way the API does. All names are made up.
const url = process.env.SUPABASE_TEST_URL;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;

const maybeDescribe = url && serviceKey ? describe : describe.skip;

maybeDescribe("case parties against a real stack", () => {
  it("names parties with and without accounts and keeps each side's role its own", async () => {
    const admin = createClient(url!, serviceKey!, { auth: { persistSession: false } });
    const db = admin as unknown as Db;
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenantEmail = `tenant-${suffix}@example.com`;
    const counselEmail = `counsel-${suffix}@example.com`;
    const userIds: string[] = [];
    let caseId = "";

    try {
      for (const email of [tenantEmail, counselEmail]) {
        const created = await admin.auth.admin.createUser({ email, password: "StackTest1!", email_confirm: true });
        if (created.error || !created.data.user) throw created.error ?? new Error("Could not create user");
        userIds.push(created.data.user.id);
      }
      const [tenantId, counselId] = userIds;

      const opened = await createCase(db, {
        userId: tenantId,
        userEmail: tenantEmail,
        body: {
          title: `Sample Holdings v. Doe ${suffix}`,
          jurisdiction: "us-wi",
          case_type: "housing_eviction",
          side_kind: "parent",
          side_label: "Tenant",
          role: "party",
          party_role: "tenant",
        },
      });
      expect(opened.ok).toBe(true);
      if (!opened.ok) return;
      caseId = opened.data.case_id;

      // An opponent who is not on NORA: a side with no members, named by the tenant.
      const invited = await inviteToCase(db, {
        userId: tenantId,
        userEmail: tenantEmail,
        caseId,
        body: { email: counselEmail, role: "counsel", new_side: { kind: "agency", label: "Landlord" } },
      });
      expect(invited.ok).toBe(true);
      if (!invited.ok) return;

      // The case offers housing vocabulary from the draft eviction pack.
      const vocabulary = await getCaseVocabulary(db, { userId: tenantId, caseId });
      expect(vocabulary.ok && vocabulary.data.source).toBe("us-wi-eviction@0.1.0");
      expect(vocabulary.ok && vocabulary.data.order_kinds).toContain("judgment");
      const outsiderVocabulary = await getCaseVocabulary(db, { userId: counselId, caseId });
      expect(outsiderVocabulary.ok).toBe(false);

      const detail = await getCase(db, { userId: tenantId, caseId });
      expect(detail.ok).toBe(true);
      if (!detail.ok) return;
      const mine = detail.data.sides.find((side) => side.id === opened.data.side_id);
      const landlord = detail.data.sides.find((side) => side.label === "Landlord");
      expect(mine?.party_role).toBe("tenant");
      expect(landlord?.party_role).toBeNull();

      const setLandlord = await setCaseSideRole(db, {
        userId: tenantId, caseId, sideId: landlord!.id, body: { party_role: "landlord" },
      });
      expect(setLandlord.ok).toBe(true);
      const named = await addCaseParty(db, {
        userId: tenantId, caseId, body: { side_id: landlord!.id, name: "Sample Holdings LLC", entity: "organization" },
      });
      expect(named.ok).toBe(true);
      const me = await addCaseParty(db, {
        userId: tenantId, caseId, body: { name: "Jane Q. Sample", entity: "person" },
      });
      expect(me.ok).toBe(true);

      const listed = await listCaseParties(db, { userId: tenantId, caseId });
      expect(listed.ok && listed.data.practice_area).toBe("housing");
      expect(listed.ok && listed.data.parties.map((p) => p.name)).toEqual(["Sample Holdings LLC", "Jane Q. Sample"]);

      // Once the landlord's lawyer joins, the landlord side speaks for itself.
      const joined = await acceptCaseInvitation(db, { userId: counselId, userEmail: counselEmail, invitationId: invited.data.id });
      expect(joined.ok).toBe(true);
      const late = await addCaseParty(db, {
        userId: tenantId, caseId, body: { side_id: landlord!.id, name: "Another LLC", entity: "organization" },
      });
      expect(late.ok).toBe(false);
      if (!late.ok) expect(late.kind).toBe("forbidden");
      const roleTaken = await setCaseSideRole(db, {
        userId: tenantId, caseId, sideId: landlord!.id, body: { party_role: "tenant" },
      });
      expect(roleTaken.ok).toBe(false);

      // The landlord's side may remove what the tenant named on it; the tenant may remove what they added.
      if (!named.ok || !me.ok) return;
      expect((await removeCaseParty(db, { userId: counselId, caseId, partyId: named.data.id })).ok).toBe(true);
      expect((await removeCaseParty(db, { userId: counselId, caseId, partyId: me.data.id })).ok).toBe(false);
      const after = await listCaseParties(db, { userId: counselId, caseId });
      expect(after.ok && after.data.parties.map((p) => p.name)).toEqual(["Jane Q. Sample"]);

      const outsider = await listCaseParties(db, { userId: "00000000-0000-4000-8000-000000000999", caseId });
      expect(outsider.ok).toBe(false);
    } finally {
      if (caseId) await admin.from("nora_cases").delete().eq("id", caseId);
      if (userIds.length) await admin.from("audit_events").delete().in("user_id", userIds);
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
    }
  });
});
